import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { sha256Hex } from "./lib/crypto";
import { DELETE_GRACE_MS } from "./organisations";
import { envForTests, invite, setup, signUp, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Straye's team with Tamsin as admin and Soren as editor, plus Acme with Maya as admin and Tamsin placed in it. */
async function twoWorkspaces(t: ReturnType<typeof setup>) {
  const studio = await team(t, { "tamsin@straye.dev": "admin", "soren@straye.dev": "editor" });
  const acme = await team(
    t,
    { "maya@acme.com": "admin", "tamsin@straye.dev": "editor" },
    { kind: "client", users: studio.users },
  );
  await t.run((ctx) => ctx.db.patch(acme.teamId, { managedBy: studio.teamId }));
  return { studio, acme, tamsin: studio.users["tamsin@straye.dev"], maya: acme.users["maya@acme.com"] };
}

describe("switching workspaces", () => {
  it("works in the oldest membership until a choice is made, then follows the choice", async () => {
    const t = setup();
    const { studio, acme, tamsin } = await twoWorkspaces(t);
    const me = await tamsin.as.query(api.auth.me, {});
    expect(me?.team).toMatchObject({ id: studio.teamId, kind: "controller", role: "admin", paused: false });
    expect(me?.controller).toBe(true);

    const mine = await tamsin.as.query(api.workspaces.mine, {});
    expect(mine.workspaces.map((w) => [w.name, w.current])).toEqual([
      ["Straye team", true],
      ["Acme", false],
    ]);

    await tamsin.as.mutation(api.workspaces.switchTo, { teamId: acme.teamId });
    const after = await tamsin.as.query(api.auth.me, {});
    expect(after?.team).toMatchObject({ id: acme.teamId, kind: "client", role: "editor" });
    // Still a controller while working in a client workspace.
    expect(after?.controller).toBe(true);
    // Files follow the workspace.
    const fileId = await tamsin.as.mutation(api.files.create, { name: "Acme brand" });
    expect((await tamsin.as.query(api.files.recents, {})).map((f) => f.name)).toContain("Acme brand");
    await tamsin.as.mutation(api.workspaces.switchTo, { teamId: studio.teamId });
    expect((await tamsin.as.query(api.files.recents, {})).map((f) => f.name)).not.toContain("Acme brand");
    expect(await tamsin.as.query(api.files.get, { fileId })).toBeNull();
  });

  it("refuses a workspace the person isn't on", async () => {
    const t = setup();
    const { acme, studio } = await twoWorkspaces(t);
    const soren = studio.users["soren@straye.dev"].as;
    await expect(soren.mutation(api.workspaces.switchTo, { teamId: acme.teamId })).rejects.toThrow(/not on that/);
  });

  it("switches to a file's workspace when its link is opened, and only for its members", async () => {
    const t = setup();
    const { studio, acme, tamsin, maya } = await twoWorkspaces(t);
    const fileId = await maya.as.mutation(api.files.create, { name: "Acme site" });
    expect(await tamsin.as.mutation(api.workspaces.switchToFile, { fileId })).toBe(acme.teamId);
    expect((await tamsin.as.query(api.auth.me, {}))?.team?.id).toBe(acme.teamId);
    expect(await tamsin.as.query(api.files.get, { fileId })).toMatchObject({ name: "Acme site" });

    const soren = studio.users["soren@straye.dev"].as;
    expect(await soren.mutation(api.workspaces.switchToFile, { fileId })).toBeNull();
    expect((await soren.query(api.auth.me, {}))?.team?.id).toBe(studio.teamId);
  });

  it("sends a member of the file's workspace to the editor from a share link, whichever workspace they're in", async () => {
    const t = setup();
    const { acme, maya, tamsin } = await twoWorkspaces(t);
    const fileId = await maya.as.mutation(api.files.create, { name: "Acme site" });
    const slug = await maya.as.action(api.sharing.link, { fileId });
    expect(await tamsin.as.query(api.sharing.resolve, { slug })).toEqual({ kind: "member", fileId });
    await t.run((ctx) => ctx.db.patch(acme.teamId, { suspendedAt: Date.now() }));
    // A paused workspace's links stop working altogether.
    expect(await tamsin.as.query(api.sharing.resolve, { slug })).toEqual({ kind: "missing" });
  });
});

describe("joining a second workspace", () => {
  it("lets someone with an account accept an invite to another workspace from the switcher", async () => {
    const t = setup();
    const { studio, acme, maya } = await twoWorkspaces(t);
    const soren = studio.users["soren@straye.dev"];
    const { inviteId } = await invite(t, acme.teamId, "soren@straye.dev", { role: "viewer" });

    const before = await soren.as.query(api.workspaces.mine, {});
    expect(before.invites).toMatchObject([{ inviteId, teamName: "Acme", role: "viewer" }]);
    expect(before.controller).toBe(false);

    expect(await soren.as.mutation(api.onboarding.acceptPending, { inviteId })).toBe(acme.teamId);
    const after = await soren.as.query(api.workspaces.mine, {});
    expect(after.invites).toEqual([]);
    expect(after.workspaces.map((w) => [w.name, w.role, w.current])).toEqual([
      ["Straye team", "editor", false],
      ["Acme", "viewer", true],
    ]);
    expect((await maya.as.query(api.members.list, {})).map((m) => m.email)).toContain("soren@straye.dev");
  });

  it("joins every workspace that invited the address when the account is made", async () => {
    const t = setup();
    const { studio, acme } = await twoWorkspaces(t);
    await invite(t, studio.teamId, "new@example.com", { role: "viewer" });
    const second = await invite(t, acme.teamId, "new@example.com", { role: "editor" });
    const response = await signUp(t, {
      email: "new@example.com",
      password: "correct horse battery",
      name: "New Person",
      inviteToken: second.token,
    });
    expect(response.status).toBe(200);
    const members = await t.run((ctx) => ctx.db.query("members").collect());
    const mine = members.filter((m) => m.email === "new@example.com").map((m) => [m.teamId, m.role]);
    expect(mine).toEqual(
      expect.arrayContaining([
        [studio.teamId, "viewer"],
        [acme.teamId, "editor"],
      ]),
    );
  });
});

describe("organisations", () => {
  it("lets a controller create one with its first admin invited, and nobody else", async () => {
    const t = setup();
    const { tamsin, maya, studio } = await twoWorkspaces(t);
    const soren = studio.users["soren@straye.dev"].as;
    await expect(soren.action(api.organisations.create, { name: "Nyto" })).rejects.toThrow(
      /Only admins of the managing team/,
    );
    await expect(maya.as.action(api.organisations.create, { name: "Nyto" })).rejects.toThrow(
      /Only admins of the managing team/,
    );
    await expect(maya.as.query(api.organisations.list, {})).rejects.toThrow(/Only admins of the managing team/);

    const made = await tamsin.as.action(api.organisations.create, { name: "  Nyto ", adminEmail: "Lee@Nyto.io" });
    expect(made.invite).toMatchObject({ email: "lee@nyto.io", result: "not_sent", why: "not_configured" });
    const team = await t.run((ctx) => ctx.db.get(made.teamId));
    expect(team).toMatchObject({ name: "Nyto", kind: "client", managedBy: studio.teamId, createdBy: tamsin.userId });

    const orgs = await tamsin.as.query(api.organisations.list, {});
    expect(orgs.map((o) => [o.name, o.status, o.members, o.pendingInvites, o.myRole])).toEqual([
      ["Acme", "active", 2, 0, "editor"],
      ["Nyto", "active", 0, 1, null],
    ]);
    const kinds = (await tamsin.as.query(api.organisations.activity, {})).map((e) => e.kind);
    expect(kinds).toEqual(["invite.sent", "org.created"]);
  });

  it("pauses a workspace for its members but not for pinned controller staff, and resumes it", async () => {
    const t = setup();
    const { acme, tamsin, maya } = await twoWorkspaces(t);
    await tamsin.as.mutation(api.organisations.pause, { teamId: acme.teamId });

    expect((await maya.as.query(api.auth.me, {}))?.team?.paused).toBe(true);
    await expect(maya.as.query(api.files.recents, {})).rejects.toThrow(/paused/);
    await expect(maya.as.mutation(api.files.create, {})).rejects.toThrow(/paused/);

    // Tamsin is on Acme as an ordinary editor until he enters as Straye, which pins him.
    await tamsin.as.mutation(api.workspaces.switchTo, { teamId: acme.teamId });
    await expect(tamsin.as.query(api.files.recents, {})).rejects.toThrow(/paused/);
    await tamsin.as.mutation(api.organisations.enter, { teamId: acme.teamId });
    const me = await tamsin.as.query(api.auth.me, {});
    expect(me?.team).toMatchObject({ id: acme.teamId, role: "admin", pinned: true, paused: false });
    expect(await tamsin.as.query(api.files.inFolder, {})).toEqual([]);

    await tamsin.as.mutation(api.organisations.resume, { teamId: acme.teamId });
    expect((await maya.as.query(api.auth.me, {}))?.team?.paused).toBe(false);
    expect(await maya.as.query(api.files.inFolder, {})).toEqual([]);
  });

  it("keeps pinned controller staff out of a client admin's reach, while a controller may still manage them", async () => {
    const t = setup();
    const { acme, tamsin, maya, studio } = await twoWorkspaces(t);
    await tamsin.as.mutation(api.organisations.enter, { teamId: acme.teamId });
    const list = await maya.as.query(api.members.list, {});
    const pinned = list.find((m) => m.email === "tamsin@straye.dev");
    expect(pinned).toMatchObject({ role: "admin", pinned: true });
    if (!pinned) throw new Error("unreachable");

    await expect(maya.as.mutation(api.members.remove, { memberId: pinned._id })).rejects.toThrow(
      /for the team that manages/,
    );
    await expect(maya.as.mutation(api.members.changeRole, { memberId: pinned._id, role: "viewer" })).rejects.toThrow(
      /for the team that manages/,
    );
    // Maya can still run her own people.
    const { inviteId } = await invite(t, acme.teamId, "sam@acme.com");
    expect((await maya.as.query(api.invites.list, {})).map((i) => i._id)).toEqual([inviteId]);
    await maya.as.mutation(api.invites.revoke, { inviteId });

    // Soren, a Straye editor, is no controller: he can't manage Acme from the controller's side.
    const soren = studio.users["soren@straye.dev"].as;
    await expect(soren.query(api.invites.list, { teamId: acme.teamId })).rejects.toThrow(/Only admins/);

    // Tamsin, as controller, manages Acme's people from the Organisations page without being in it.
    await tamsin.as.mutation(api.workspaces.switchTo, { teamId: studio.teamId });
    const acmeMembers = await tamsin.as.query(api.organisations.members, { teamId: acme.teamId });
    expect(acmeMembers.map((m) => m.email).sort()).toEqual(["maya@acme.com", "tamsin@straye.dev"]);
    await tamsin.as.mutation(api.members.changeRole, { teamId: acme.teamId, memberId: maya.memberId, role: "editor" });
    expect((await maya.as.query(api.auth.me, {}))?.team?.role).toBe("editor");
    // He can also step back out of Acme.
    await tamsin.as.mutation(api.workspaces.leave, { teamId: acme.teamId });
    expect((await tamsin.as.query(api.workspaces.mine, {})).workspaces.map((w) => w.name)).toEqual(["Straye team"]);
  });

  it("schedules a deletion with a grace period, lets it be cancelled, and purges on the date", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(1_700_000_000_000);
    const t = setup();
    const { acme, studio, tamsin, maya } = await twoWorkspaces(t);
    const fileId = await maya.as.mutation(api.files.create, { name: "Acme site" });

    await expect(
      tamsin.as.mutation(api.organisations.scheduleDelete, { teamId: acme.teamId, confirmName: "acme" }),
    ).rejects.toThrow(/exactly/);
    const deleteAt = await tamsin.as.mutation(api.organisations.scheduleDelete, {
      teamId: acme.teamId,
      confirmName: "Acme",
    });
    expect(deleteAt).toBe(1_700_000_000_000 + DELETE_GRACE_MS);
    expect((await tamsin.as.query(api.organisations.get, { teamId: acme.teamId })).status).toBe("deleting");
    await expect(maya.as.query(api.files.recents, {})).rejects.toThrow(/paused/);

    // Cancelled: the scheduled purge finds a different (absent) date and leaves everything alone.
    await tamsin.as.mutation(api.organisations.cancelDelete, { teamId: acme.teamId });
    await t.run((ctx) => ctx.runMutation(internal.organisations.purge, { teamId: acme.teamId, deleteAt }));
    expect(await t.run((ctx) => ctx.db.get(acme.teamId))).not.toBeNull();
    expect((await maya.as.query(api.files.inFolder, {})).map((f) => f.name)).toEqual(["Acme site"]);

    // Scheduled again and left alone: gone, with its files, members and events.
    const again = await tamsin.as.mutation(api.organisations.scheduleDelete, {
      teamId: acme.teamId,
      confirmName: "Acme",
    });
    vi.setSystemTime(again + 1);
    await t.run((ctx) => ctx.runMutation(internal.organisations.purge, { teamId: acme.teamId, deleteAt: again }));
    expect(await t.run((ctx) => ctx.db.get(acme.teamId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(fileId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(maya.memberId))).toBeNull();
    // Read straight from the table: the clock has moved past the test sessions' expiry.
    const events = await t.run((ctx) => ctx.db.query("events").collect());
    expect(events.at(-1)).toMatchObject({ teamId: studio.teamId, kind: "org.deleted", subject: "Acme" });
  });

  it("won't let a client workspace delete itself from team settings, nor rename through the controller path when unnamed", async () => {
    const t = setup();
    const { maya, tamsin, acme } = await twoWorkspaces(t);
    await expect(maya.as.mutation(api.teams.remove, { confirmName: "Acme" })).rejects.toThrow(/Organisations page/);
    await expect(tamsin.as.mutation(api.organisations.rename, { teamId: acme.teamId, name: "  " })).rejects.toThrow(
      /name/,
    );
    await tamsin.as.mutation(api.organisations.rename, { teamId: acme.teamId, name: "Acme Corp" });
    expect(await maya.as.query(api.teams.get, {})).toMatchObject({
      name: "Acme Corp",
      kind: "client",
      managedBy: "Straye team",
    });
  });
});

describe("bootstrap", () => {
  it("marks the first team as the controller", async () => {
    const t = setup();
    await t.action(api.invites.requestSetup, { email: "tamsin@straye.dev" });
    const teams = await t.run((ctx) => ctx.db.query("teams").collect());
    expect(teams).toMatchObject([{ name: "Straye team", kind: "controller" }]);
    // A second request finds the same team rather than making another.
    await t.action(api.invites.requestSetup, { email: "soren@straye.dev" });
    expect(await t.run((ctx) => ctx.db.query("teams").collect())).toHaveLength(1);
  });
});

describe("pausing reaches agents and mentions", () => {
  it("refuses a paused workspace's access keys", async () => {
    const t = setup();
    const { acme, maya, tamsin } = await twoWorkspaces(t);
    const { secret } = await maya.as.action(api.accessKeys.create, { name: "CI" });
    const hash = await sha256Hex(secret);
    await tamsin.as.mutation(api.organisations.pause, { teamId: acme.teamId });
    await expect(t.query(internal.mcp.teamFonts, { hash })).rejects.toThrow(/Acme is paused/);
  });

  it("emails a mention in someone's second workspace, checked against that membership", async () => {
    const t = setup();
    const { maya, tamsin } = await twoWorkspaces(t);
    const fileId = await maya.as.mutation(api.files.create, { name: "Acme site" });
    await maya.as.mutation(api.comments.create, {
      fileId,
      pageId: "p1",
      offset: { x: 0, y: 0 },
      x: 0,
      y: 0,
      body: "@tamsin have a look",
      mentions: [tamsin.userId],
    });
    const batch = await t.mutation(internal.mentions.take, { userId: tamsin.userId });
    expect(batch).toMatchObject({ to: "tamsin@straye.dev", items: [{ fileName: "Acme site", authorName: "maya" }] });
  });
});
