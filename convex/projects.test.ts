import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { projectDomain, projectIdentity } from "./lib/projectIdentity";
import { envForTests, setup, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("project identity", () => {
  it("accepts client names and normalizes domains and pasted website URLs", () => {
    expect(projectIdentity("  Acme Studio  ")).toEqual({ name: "Acme Studio" });
    expect(projectIdentity("HTTPS://WWW.Acme.COM/work?ref=1")).toEqual({ name: "acme.com", domain: "www.acme.com" });
    expect(projectIdentity("acme.com")).toEqual({ name: "acme.com", domain: "acme.com" });
    expect(projectDomain("BÜCHER.de")).toBe("xn--bcher-kva.de");
    expect(projectDomain("")).toBeUndefined();
  });

  it.each([
    "http://localhost",
    "127.0.0.1",
    "http://[::1]",
    "https://user:pass@acme.com",
    "ftp://acme.com",
    "acme.com:8080",
    "bad_host.com",
    "acme.internal",
    "not a domain",
  ])("rejects invalid or private website %s", (domain) => {
    expect(() => projectDomain(domain)).toThrow();
  });
});

const people = {
  "admin@straye.dev": "admin",
  "editor@straye.dev": "editor",
  "viewer@straye.dev": "viewer",
} as const;

describe("projects", () => {
  it("bounds the sidebar, keeps the active project visible, and searches and paginates hundreds of projects", async () => {
    const t = setup();
    const { users, teamId } = await team(t, people);
    const editor = users["editor@straye.dev"].as;
    const ids = await t.run(async (ctx) => {
      const ids = [];
      for (let index = 0; index < 350; index++)
        ids.push(
          await ctx.db.insert("folders", {
            teamId,
            createdBy: users["editor@straye.dev"].userId,
            isProject: true,
            name: index === 0 ? "Distant client" : `Client ${String(index).padStart(3, "0")}`,
          }),
        );
      return ids;
    });
    let cursor: string | null = null;
    let updated = 0;
    for (;;) {
      const page: { cursor: string; done: boolean; updated: number } = await t.mutation(
        internal.folders.backfillProjectSearch,
        { cursor },
      );
      updated += page.updated;
      if (page.done) break;
      cursor = page.cursor;
    }
    expect(updated).toBe(350);
    const shortlist = await editor.query(api.folders.projectShortlist, { search: "", activeId: ids[0] });
    expect(shortlist.projects).toHaveLength(8);
    expect(shortlist.hasMore).toBe(true);
    expect(shortlist.projects.some((row) => row._id === ids[0])).toBe(true);
    const search = await editor.query(api.folders.projectShortlist, { search: "Distant" });
    expect(search.projects.map((row) => row.name)).toEqual(["Distant client"]);
    const firstId = ids[0];
    if (!firstId) throw new Error("Missing project fixture");
    await editor.mutation(api.folders.updateProject, { folderId: firstId, name: "New brand", domain: "distant.com" });
    await editor.mutation(api.folders.rename, { folderId: firstId, name: "Renamed brand" });
    expect(
      (await editor.query(api.folders.projectShortlist, { search: "distant.com" })).projects.map((row) => row.name),
    ).toEqual(["Renamed brand"]);
    expect((await editor.query(api.folders.projectShortlist, { search: "Renamed" })).projects).toHaveLength(1);
    const first = await editor.query(api.folders.projects, {
      search: "",
      paginationOpts: { cursor: null, numItems: 30 },
    });
    const second = await editor.query(api.folders.projects, {
      search: "",
      paginationOpts: { cursor: first.continueCursor, numItems: 30 },
    });
    expect(first.page).toHaveLength(30);
    expect(second.page).toHaveLength(30);
    expect(new Set([...first.page, ...second.page].map((row) => row._id)).size).toBe(60);
    expect(first.isDone).toBe(false);
    const outsider = await team(t, { "outside@straye.dev": "editor" });
    expect(
      (
        await outsider.users["outside@straye.dev"].as.query(api.folders.projectShortlist, {
          search: "",
          activeId: ids[0],
        })
      ).projects,
    ).toEqual([]);
  });
  it("persists a domain project, name-only project and existing folders together", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["editor@straye.dev"].as;
    const old = await editor.mutation(api.folders.create, { name: "Existing folder" });
    const client = await editor.mutation(api.folders.createProject, { identity: "https://Acme.com/about" });
    const project = await editor.mutation(api.folders.createProject, {
      identity: "Website redesign",
      parentId: client,
    });
    expect(await t.run((ctx) => ctx.db.get(client))).toMatchObject({
      name: "acme.com",
      domain: "acme.com",
      isProject: true,
    });
    expect(await t.run((ctx) => ctx.db.get(project))).toMatchObject({
      name: "Website redesign",
      parentId: client,
      isProject: true,
    });
    const all = await users["viewer@straye.dev"].as.query(api.folders.all, {});
    expect(all.find((item) => item._id === old)).toMatchObject({ isProject: false, domain: null });
    expect(all.find((item) => item._id === client)).toMatchObject({ domain: "acme.com", isProject: true });
  });

  it("changes and clears a domain without moving files or renaming the client implicitly", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const admin = users["admin@straye.dev"].as;
    const folderId = await admin.mutation(api.folders.createProject, { identity: "Acme" });
    const fileId = await admin.mutation(api.files.create, { folderId, name: "Homepage" });
    await admin.mutation(api.folders.updateProject, {
      folderId,
      name: "Acme Studio",
      domain: "https://New-Acme.com/path",
    });
    expect(await t.run((ctx) => ctx.db.get(folderId))).toMatchObject({ name: "Acme Studio", domain: "new-acme.com" });
    await admin.mutation(api.folders.updateProject, { folderId, name: "Acme Studio", domain: "" });
    expect((await t.run((ctx) => ctx.db.get(folderId)))?.domain).toBeUndefined();
    expect((await t.run((ctx) => ctx.db.get(fileId)))?.folderId).toBe(folderId);
  });

  it("moves multiple files and nested projects, preserving contents and rejecting cycles", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["editor@straye.dev"].as;
    const client = await editor.mutation(api.folders.createProject, { identity: "Client" });
    const project = await editor.mutation(api.folders.createProject, { identity: "Launch" });
    const first = await editor.mutation(api.files.create, { name: "Desktop" });
    const second = await editor.mutation(api.files.create, { name: "Mobile" });
    await editor.mutation(api.files.move, { fileIds: [first, second], folderId: project });
    await editor.mutation(api.folders.move, { folderId: project, parentId: client });
    expect(await t.run(async (ctx) => Promise.all([first, second].map((id) => ctx.db.get(id))))).toEqual([
      expect.objectContaining({ folderId: project }),
      expect.objectContaining({ folderId: project }),
    ]);
    expect((await t.run((ctx) => ctx.db.get(project)))?.parentId).toBe(client);
    expect((await editor.query(api.folders.all, {})).find((item) => item._id === project)?.fileCount).toBe(2);
    await expect(editor.mutation(api.folders.move, { folderId: client, parentId: project })).rejects.toThrow(
      /inside itself/,
    );
    await editor.mutation(api.files.move, { fileIds: [first] });
    expect((await t.run((ctx) => ctx.db.get(first)))?.folderId).toBeUndefined();
    await expect(editor.mutation(api.folders.remove, { folderId: project })).rejects.toThrow(/Move everything/);
  });

  it("rejects invalid metadata atomically and protects other teams and viewer writes", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["editor@straye.dev"].as;
    const viewer = users["viewer@straye.dev"].as;
    const other = await team(t, { "other@straye.dev": "editor" });
    const outsider = other.users["other@straye.dev"].as;
    const folderId = await editor.mutation(api.folders.createProject, { identity: "acme.com" });
    const fileId = await editor.mutation(api.files.create, { name: "Private" });
    await expect(
      editor.mutation(api.folders.updateProject, { folderId, name: "Broken", domain: "http://localhost" }),
    ).rejects.toThrow(/public website/);
    expect((await t.run((ctx) => ctx.db.get(folderId)))?.name).toBe("acme.com");
    await expect(viewer.mutation(api.folders.createProject, { identity: "Nope" })).rejects.toThrow(/not_allowed/);
    await expect(viewer.mutation(api.folders.updateProject, { folderId, name: "Nope", domain: "" })).rejects.toThrow(
      /not_allowed/,
    );
    await expect(viewer.mutation(api.files.move, { fileIds: [fileId], folderId })).rejects.toThrow(/not_allowed/);
    await expect(outsider.mutation(api.folders.updateProject, { folderId, name: "Nope", domain: "" })).rejects.toThrow(
      /no longer exists/,
    );
    await expect(
      outsider.mutation(api.folders.createProject, { identity: "Nope", parentId: folderId }),
    ).rejects.toThrow(/no longer exists/);
    const otherProject = await outsider.mutation(api.folders.createProject, { identity: "Other" });
    await expect(editor.mutation(api.files.move, { fileIds: [fileId], folderId: otherProject })).rejects.toThrow(
      /no longer exists/,
    );
    await expect(t.query(api.folders.all, {})).rejects.toThrow(/forbidden/);
  });
});
