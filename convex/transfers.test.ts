import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { envForTests, setup, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  vi.stubEnv("ROOM_TOKEN_SECRET", "room-secret-for-tests");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/**
 * Straye with Tamsin (admin, controller) and Soren (editor); Acme, a client with Maya as admin and Soren as a
 * viewer too; Nyto, another client nobody from Straye is on yet.
 */
async function orgs(t: ReturnType<typeof setup>) {
  const studio = await team(t, { "tamsin@straye.dev": "admin", "soren@straye.dev": "editor" });
  const acme = await team(
    t,
    { "maya@acme.com": "admin", "soren@straye.dev": "viewer" },
    { kind: "client", users: studio.users },
  );
  const nyto = await team(t, { "lee@nyto.io": "admin" }, { kind: "client", name: "Nyto" });
  for (const id of [acme.teamId, nyto.teamId]) await t.run((ctx) => ctx.db.patch(id, { managedBy: studio.teamId }));
  return {
    studio,
    acme,
    nyto,
    tamsin: studio.users["tamsin@straye.dev"],
    soren: studio.users["soren@straye.dev"],
    maya: acme.users["maya@acme.com"],
    lee: nyto.users["lee@nyto.io"],
  };
}

describe("moving files between organisations", () => {
  it("hands the file over with its comments and history, and tidies what named the old workspace", async () => {
    const t = setup();
    const { studio, acme, tamsin, soren, maya } = await orgs(t);
    const folderId = await soren.as.mutation(api.folders.create, { name: "Clients" });
    const fileId = await soren.as.mutation(api.files.create, { name: "Acme logo", folderId });
    await soren.as.mutation(api.favorites.toggle, { fileId });
    await tamsin.as.mutation(api.files.open, { fileId });
    await tamsin.as.mutation(api.favorites.toggle, { fileId });
    await soren.as.mutation(api.comments.create, {
      fileId,
      pageId: "p1",
      offset: { x: 0, y: 0 },
      x: 0,
      y: 0,
      body: "Draft one",
      mentions: [],
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("versions", {
        fileId,
        teamId: studio.teamId,
        key: "v1",
        createdAt: 1,
        createdBy: [],
        edits: 1,
      });
      await ctx.db.insert("grants", { teamId: studio.teamId, userId: "a-guest", fileId, grantedBy: tamsin.userId });
    });

    const done = await tamsin.as.mutation(api.transfers.move, { fileIds: [fileId], teamId: acme.teamId });
    expect(done).toEqual({ moved: 1, teamName: "Acme", member: false });

    const file = await t.run((ctx) => ctx.db.get(fileId));
    expect(file).toMatchObject({ teamId: acme.teamId, name: "Acme logo" });
    expect(file?.folderId).toBeUndefined();
    const rows = await t.run(async (ctx) => ({
      versions: await ctx.db
        .query("versions")
        .withIndex("by_file", (q) => q.eq("fileId", fileId))
        .collect(),
      threads: await ctx.db
        .query("commentThreads")
        .withIndex("by_file", (q) => q.eq("fileId", fileId))
        .collect(),
      grants: await ctx.db
        .query("grants")
        .withIndex("by_file", (q) => q.eq("fileId", fileId))
        .collect(),
      opens: await ctx.db
        .query("opens")
        .withIndex("by_file", (q) => q.eq("fileId", fileId))
        .collect(),
      favorites: await ctx.db
        .query("favorites")
        .withIndex("by_file", (q) => q.eq("fileId", fileId))
        .collect(),
    }));
    expect(rows.versions.map((r) => r.teamId)).toEqual([acme.teamId]);
    expect(rows.threads.map((r) => r.teamId)).toEqual([acme.teamId]);
    expect(rows.grants).toEqual([]);
    // Soren is on Acme too, so his Recents and favorite follow; Tamsin isn't, so his go.
    expect(rows.opens.map((r) => [r.userId, r.teamId])).toEqual([[soren.userId, acme.teamId]]);
    expect(rows.favorites.map((r) => r.userId)).toEqual([soren.userId]);

    // Straye can't see it any more; Acme can, with the comment's author still named though he isn't Acme's editor.
    expect(await tamsin.as.query(api.files.get, { fileId })).toBeNull();
    expect(await maya.as.query(api.files.get, { fileId })).toMatchObject({ name: "Acme logo" });
    const threads = await maya.as.query(api.comments.threads, { fileId });
    expect(threads[0]?.author).toMatchObject({ name: "soren" });
    const activity = await tamsin.as.query(api.organisations.activity, { teamId: acme.teamId });
    expect(activity[0]).toMatchObject({ kind: "file.moved", subject: "Acme logo", detail: "Straye team" });
  });

  it("moves back the other way, and between two clients", async () => {
    const t = setup();
    const { studio, acme, nyto, tamsin, maya } = await orgs(t);
    const fileId = await maya.as.mutation(api.files.create, { name: "Shared kit" });
    await tamsin.as.mutation(api.transfers.move, { fileIds: [fileId], teamId: nyto.teamId });
    expect((await t.run((ctx) => ctx.db.get(fileId)))?.teamId).toBe(nyto.teamId);
    await tamsin.as.mutation(api.transfers.move, { fileIds: [fileId], teamId: studio.teamId });
    expect(await tamsin.as.query(api.files.get, { fileId })).toMatchObject({ name: "Shared kit" });
    void acme;
  });

  it("refuses anyone but a controller admin, Scratchpads, the same workspace and a workspace being deleted", async () => {
    const t = setup();
    const { acme, nyto, tamsin, soren, maya } = await orgs(t);
    const fileId = await maya.as.mutation(api.files.create, { name: "Acme site" });
    await expect(maya.as.mutation(api.transfers.move, { fileIds: [fileId], teamId: nyto.teamId })).rejects.toThrow(
      /Only admins of the managing team/,
    );
    await expect(soren.as.mutation(api.transfers.move, { fileIds: [fileId], teamId: nyto.teamId })).rejects.toThrow(
      /Only admins of the managing team/,
    );
    await expect(tamsin.as.mutation(api.transfers.move, { fileIds: [fileId], teamId: acme.teamId })).rejects.toThrow(
      /already in Acme/,
    );
    await maya.as.mutation(api.members.touch, {});
    const pad = (await maya.as.query(api.files.recents, {})).find((file) => file.isScratchpad);
    if (!pad) throw new Error("unreachable");
    await expect(tamsin.as.mutation(api.transfers.move, { fileIds: [pad._id], teamId: nyto.teamId })).rejects.toThrow(
      /no longer exists/,
    );
    await t.run((ctx) => ctx.db.patch(nyto.teamId, { deleteAt: Date.now() + 1000 }));
    await expect(tamsin.as.mutation(api.transfers.move, { fileIds: [fileId], teamId: nyto.teamId })).rejects.toThrow(
      /being deleted/,
    );
  });

  it("lists every workspace Straye manages, saying which the caller is on", async () => {
    const t = setup();
    const { tamsin } = await orgs(t);
    const list = await tamsin.as.query(api.transfers.destinations, {});
    expect(list.map((w) => [w.name, w.kind, w.member])).toEqual([
      ["Straye team", "controller", true],
      ["Acme", "client", false],
      ["Nyto", "client", false],
    ]);
  });
});

describe("copying files between organisations", () => {
  it("makes the copy in the other workspace, placing the controller admin on both without switching them", async () => {
    const t = setup();
    const { studio, acme, nyto, tamsin, maya, lee } = await orgs(t);
    const fileId = await maya.as.mutation(api.files.create, { name: "Acme brand" });
    const done = await tamsin.as.mutation(api.transfers.copy, { fileIds: [fileId], teamId: nyto.teamId });
    expect(done.teamName).toBe("Nyto");
    const copyId = done.copies[0]?.id;
    if (!copyId) throw new Error("unreachable");
    expect(await t.run((ctx) => ctx.db.get(copyId))).toMatchObject({ teamId: nyto.teamId, name: "Acme brand" });
    // The original stays put.
    expect(await maya.as.query(api.files.get, { fileId })).toMatchObject({ name: "Acme brand" });
    expect(await lee.as.query(api.files.get, { fileId: copyId })).toMatchObject({ name: "Acme brand" });

    // Tamsin is now on both as controller staff, still working in Straye.
    const mine = await tamsin.as.query(api.workspaces.mine, {});
    expect(mine.workspaces.map((w) => [w.name, w.pinned, w.current]).sort()).toEqual([
      ["Acme", true, false],
      ["Nyto", true, false],
      ["Straye team", false, true],
    ]);
    // So he gets a room pass for each side, though neither is the workspace he's working in.
    expect(await tamsin.as.action(api.rooms.token, { fileId })).toMatchObject({ role: "admin" });
    expect(await tamsin.as.action(api.rooms.token, { fileId: copyId })).toMatchObject({ role: "admin" });
    void studio;
    void acme;
  });

  it("still refuses a room pass for a file on a workspace the person isn't on", async () => {
    const t = setup();
    const { maya, lee } = await orgs(t);
    const fileId = await maya.as.mutation(api.files.create, { name: "Acme brand" });
    await expect(lee.as.action(api.rooms.token, { fileId })).rejects.toThrow(/no longer exists/);
  });
});

describe("discarding a failed copy", () => {
  it("removes the caller's fresh, unedited copy and nothing else", async () => {
    const t = setup();
    const { nyto, tamsin, maya } = await orgs(t);
    const fileId = await maya.as.mutation(api.files.create, { name: "Acme brand" });
    const { copies } = await tamsin.as.mutation(api.transfers.copy, { fileIds: [fileId], teamId: nyto.teamId });
    const copyId = copies[0]?.id;
    if (!copyId) throw new Error("unreachable");
    // Not someone else's file, nor the original.
    expect(await tamsin.as.mutation(api.transfers.discard, { fileIds: [fileId] })).toBe(0);
    // An edited copy stays: it has work in it.
    await t.run((ctx) => ctx.db.patch(copyId, { lastEditedBy: tamsin.userId }));
    expect(await tamsin.as.mutation(api.transfers.discard, { fileIds: [copyId] })).toBe(0);
    await t.run((ctx) => ctx.db.patch(copyId, { lastEditedBy: undefined }));
    expect(await tamsin.as.mutation(api.transfers.discard, { fileIds: [copyId] })).toBe(1);
    expect(await t.run((ctx) => ctx.db.get(copyId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(fileId))).not.toBeNull();
    await expect(maya.as.mutation(api.transfers.discard, { fileIds: [fileId] })).rejects.toThrow(
      /Only admins of the managing team/,
    );
  });
});
