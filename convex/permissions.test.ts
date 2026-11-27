import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { GUARDED } from "./lib/access";
import { envForTests, setup, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = {
  "tamsin@straye.dev": "admin",
  "soren@straye.dev": "editor",
  "maya@fieldnote.app": "viewer",
} as const;

describe("role permissions", () => {
  it("refuses everything to someone signed out or outside the team", async () => {
    const t = setup();
    await team(t, people);
    await expect(t.query(api.files.recents, {})).rejects.toThrow(/forbidden/);
    await expect(t.mutation(api.files.create, {})).rejects.toThrow(/forbidden/);
  });

  it("lets viewers read and favorite, but not create, change or archive", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"].as;
    const viewer = users["maya@fieldnote.app"].as;
    const fileId = await editor.mutation(api.files.create, { name: "Rivo Tools App" });

    await viewer.mutation(api.files.open, { fileId });
    expect((await viewer.query(api.files.recents, {})).map((file) => file.name)).toContain("Rivo Tools App");
    expect(await viewer.mutation(api.favorites.toggle, { fileId })).toBe(true);

    await expect(viewer.mutation(api.files.create, {})).rejects.toThrow(/Viewers can open files/);
    await expect(viewer.mutation(api.files.rename, { fileId, name: "X" })).rejects.toThrow(/not_allowed/);
    await expect(viewer.mutation(api.files.archive, { fileIds: [fileId] })).rejects.toThrow(/not_allowed/);
    await expect(viewer.mutation(api.folders.create, { name: "Clients" })).rejects.toThrow(/not_allowed/);
  });

  it("lets editors work on files but not manage members, invites, keys or the team", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"].as;
    const folderId = await editor.mutation(api.folders.create, { name: "Clients" });
    const fileId = await editor.mutation(api.files.create, { folderId });
    await editor.mutation(api.files.rename, { fileId, name: "Nyto moodboard" });
    await editor.mutation(api.files.archive, { fileIds: [fileId] });
    expect((await editor.query(api.files.archived, {})).map((file) => file.name)).toEqual(["Nyto moodboard"]);

    const viewerId = users["maya@fieldnote.app"].memberId;
    await expect(editor.mutation(api.members.changeRole, { memberId: viewerId, role: "editor" })).rejects.toThrow(
      /Only admins/,
    );
    await expect(editor.mutation(api.members.remove, { memberId: viewerId })).rejects.toThrow(/Only admins/);
    await expect(editor.query(api.invites.list, {})).rejects.toThrow(/Only admins/);
    await expect(editor.action(api.invites.create, { emails: ["a@b.co"], role: "viewer" })).rejects.toThrow(
      /Only admins/,
    );
    // Access keys act as the person who made them, so editors make their own; the key carries the editor role.
    await editor.action(api.accessKeys.create, { name: "CI" });
    expect(await editor.query(api.accessKeys.list, {})).toMatchObject([{ name: "CI", role: "editor", mine: true }]);
    await expect(editor.mutation(api.teams.update, { name: "Mine now" })).rejects.toThrow(/Only admins/);
  });

  it("moves folders with their contents, never inside themselves, and not for viewers", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"].as;
    const viewer = users["maya@fieldnote.app"].as;
    const clients = await editor.mutation(api.folders.create, { name: "Clients" });
    const nyto = await editor.mutation(api.folders.create, { name: "Nyto", parentId: clients });
    const archive = await editor.mutation(api.folders.create, { name: "Old" });
    await expect(editor.mutation(api.folders.move, { folderId: clients, parentId: nyto })).rejects.toThrow(
      /inside itself/,
    );
    await expect(viewer.mutation(api.folders.move, { folderId: clients, parentId: archive })).rejects.toThrow(
      /not_allowed/,
    );
    await editor.mutation(api.folders.move, { folderId: clients, parentId: archive });
    await editor.mutation(api.folders.move, { folderId: nyto });
    const folders = await editor.query(api.folders.all, {});
    expect(folders.find((folder) => folder._id === clients)?.parentId).toBe(archive);
    expect(folders.find((folder) => folder._id === nyto)?.parentId).toBeNull();
  });

  it("lets admins invite, change roles, remove members and create keys shown once", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const admin = users["tamsin@straye.dev"].as;

    const outcomes = await admin.action(api.invites.create, {
      emails: ["dan@linewise.io", "soren@straye.dev", "not-an-email"],
      role: "editor",
    });
    expect(outcomes.map((o) => o.result)).toEqual(["not_sent", "already_member", "invalid"]);
    expect(outcomes[0]?.link).toMatch(/\/join\//);
    expect((await admin.query(api.invites.list, {})).map((i) => i.email)).toEqual(["dan@linewise.io"]);

    await admin.mutation(api.members.changeRole, { memberId: users["maya@fieldnote.app"].memberId, role: "editor" });
    await admin.mutation(api.members.remove, { memberId: users["maya@fieldnote.app"].memberId });
    await expect(users["maya@fieldnote.app"].as.query(api.files.recents, {})).rejects.toThrow(/forbidden/);

    const { secret } = await admin.action(api.accessKeys.create, { name: "CI" });
    expect(secret).toMatch(/^pk_live_/);
    const keys = await admin.query(api.accessKeys.list, {});
    expect(keys).toMatchObject([{ name: "CI", last4: secret.slice(-4) }]);
    // Only the hash is stored.
    const [key] = keys;
    if (!key) throw new Error("expected a key");
    const stored = await t.run((ctx) => ctx.db.get(key._id));
    expect(JSON.stringify(stored)).not.toContain(secret);
  });
});

describe("last admin guard", () => {
  it("refuses to demote or remove the last admin, and admins can't demote themselves", async () => {
    const t = setup();
    const { users } = await team(t, { "tamsin@straye.dev": "admin", "soren@straye.dev": "admin" });
    const tamsin = users["tamsin@straye.dev"];
    const soren = users["soren@straye.dev"];

    await expect(
      tamsin.as.mutation(api.members.changeRole, { memberId: tamsin.memberId, role: "editor" }),
    ).rejects.toThrow(/cannot demote yourself/);
    await expect(tamsin.as.mutation(api.members.remove, { memberId: tamsin.memberId })).rejects.toThrow(
      /can't remove yourself/,
    );

    // Two admins: one can demote the other. Then the remaining admin is the last one.
    await tamsin.as.mutation(api.members.changeRole, { memberId: soren.memberId, role: "editor" });
    await expect(
      tamsin.as.mutation(api.members.changeRole, { memberId: tamsin.memberId, role: "viewer" }),
    ).rejects.toThrow(/cannot demote yourself/);
    // Soren is an editor now and can't touch roles at all.
    await expect(
      soren.as.mutation(api.members.changeRole, { memberId: tamsin.memberId, role: "viewer" }),
    ).rejects.toThrow(/Only admins/);
  });

  it("refuses when the target is the team's only admin", async () => {
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin", "soren@straye.dev": "editor" });
    // A second admin row on another team must not count towards this team's admins.
    const otherTeam = await t.run((ctx) => ctx.db.insert("teams", { name: "Other", defaultFileAccess: "team" }));
    await t.run((ctx) =>
      ctx.db.insert("members", {
        teamId: otherTeam,
        userId: "u-x",
        email: "x@x.co",
        name: "X",
        role: "admin",
        lastSeenAt: 0,
      }),
    );
    // Promote Soren, then have Soren try to demote Tamsin twice over: the second demotion leaves no admin.
    const tamsin = users["tamsin@straye.dev"];
    const soren = users["soren@straye.dev"];
    await tamsin.as.mutation(api.members.changeRole, { memberId: soren.memberId, role: "admin" });
    await soren.as.mutation(api.members.changeRole, { memberId: tamsin.memberId, role: "editor" });
    const admins = await t.run((ctx) =>
      ctx.db
        .query("members")
        .withIndex("by_team_role", (q) => q.eq("teamId", teamId).eq("role", "admin"))
        .collect(),
    );
    expect(admins.map((a) => a.email)).toEqual(["soren@straye.dev"]);
    await expect(soren.as.mutation(api.members.remove, { memberId: soren.memberId })).rejects.toThrow(
      /can't remove yourself/,
    );
  });
});

describe("scratchpad", () => {
  it("is created once per person and can't be renamed, moved, archived or deleted", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const soren = users["soren@straye.dev"].as;
    await soren.mutation(api.members.touch, {});
    await soren.mutation(api.members.touch, {});
    const recents = await soren.query(api.files.recents, {});
    const scratchpads = recents.filter((file) => file.isScratchpad);
    expect(scratchpads).toHaveLength(1);
    const [scratchpad] = scratchpads;
    if (!scratchpad) throw new Error("expected a Scratchpad");
    const fileId = scratchpad._id;
    const folderId = await soren.mutation(api.folders.create, { name: "Clients" });

    await expect(soren.mutation(api.files.rename, { fileId, name: "Mine" })).rejects.toThrow(/can't be renamed/);
    await expect(soren.mutation(api.files.move, { fileIds: [fileId], folderId })).rejects.toThrow(/can't be moved/);
    await expect(soren.mutation(api.files.archive, { fileIds: [fileId] })).rejects.toThrow(/can't be archived/);
    await expect(soren.mutation(api.files.remove, { fileIds: [fileId] })).rejects.toThrow(/can't be deleted/);

    // It's personal: nobody else sees it or can open it.
    const tamsin = users["tamsin@straye.dev"].as;
    expect((await tamsin.query(api.files.recents, {})).some((file) => file._id === fileId)).toBe(false);
    expect(await tamsin.query(api.files.get, { fileId })).toBeNull();
  });
});

describe("guard sweep", () => {
  it("builds every public function from a guarded builder or marks it public on purpose", async () => {
    const modules = import.meta.glob(
      ["./*.ts", "!./*.test.ts", "!./*.setup.ts", "!./schema.ts", "!./http.ts", "!./convex.config.ts"],
      {
        eager: true,
      },
    );
    const unguarded: string[] = [];
    let checked = 0;
    for (const [path, mod] of Object.entries(modules)) {
      for (const [name, value] of Object.entries(mod as Record<string, unknown>)) {
        if (typeof value !== "function") continue;
        const fn = value as unknown as { isPublic?: boolean };
        if (!fn.isPublic) continue;
        if (path === "./auth.ts" && name === "me") continue; // Signed-out callers get null by design.
        checked += 1;
        if (!(GUARDED in fn)) unguarded.push(`${path}:${name}`);
      }
    }
    expect(checked).toBeGreaterThan(20);
    expect(unguarded).toEqual([]);
  });
});
