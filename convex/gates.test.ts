import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { envForTests, invite, setup, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Straye with Tamsin as admin; Acme, a client managed by the controller, with Maya as admin and Sam as editor. */
async function setupOrgs(t: ReturnType<typeof setup>) {
  const studio = await team(t, { "tamsin@straye.dev": "admin" });
  const acme = await team(t, { "maya@acme.com": "admin", "sam@acme.com": "editor" }, { kind: "client" });
  await t.run((ctx) => ctx.db.patch(acme.teamId, { managedBy: studio.teamId }));
  return {
    studio,
    acme,
    tamsin: studio.users["tamsin@straye.dev"],
    maya: acme.users["maya@acme.com"],
    sam: acme.users["sam@acme.com"],
  };
}

describe("feature gates", () => {
  it("defaults a client workspace to agents and font uploads on, and Straye to everything", async () => {
    const t = setup();
    const { tamsin, sam, acme } = await setupOrgs(t);
    // A client workspace never makes client workspaces of its own; the controller can (billing is off here).
    expect((await sam.as.query(api.auth.me, {}))?.team?.can).toEqual({
      agents: true,
      fontUploads: true,
      clientWorkspaces: false,
    });
    expect((await tamsin.as.query(api.auth.me, {}))?.team?.can).toEqual({
      agents: true,
      fontUploads: true,
      clientWorkspaces: true,
    });
    expect(await tamsin.as.query(api.organisations.settings, { teamId: acme.teamId })).toMatchObject({
      agents: true,
      fontUploads: true,
      seatLimit: null,
      seatsTaken: 2,
    });
  });

  it("turns agents off for everyone in the workspace, keys and OAuth consent alike", async () => {
    const t = setup();
    const { tamsin, maya, acme } = await setupOrgs(t);
    await tamsin.as.mutation(api.organisations.setFeatures, { teamId: acme.teamId, agents: false });
    expect((await maya.as.query(api.auth.me, {}))?.team?.can.agents).toBe(false);
    await expect(maya.as.action(api.accessKeys.create, { name: "CI" })).rejects.toThrow(/Agents are off/);
    expect(await t.query(internal.agentGrants.teamOf, { userId: maya.userId })).toEqual({
      refused: expect.stringMatching(/Agents are off for Acme/),
    });
  });

  it("only lets the controller change a workspace's settings", async () => {
    const t = setup();
    const { maya, acme } = await setupOrgs(t);
    await expect(
      maya.as.mutation(api.organisations.setFeatures, { teamId: acme.teamId, agents: false }),
    ).rejects.toThrow(/Only admins of the managing team/);
  });
});

describe("seat limits", () => {
  it("counts members and pending member invites, not guests or controller staff, and refuses past the limit", async () => {
    const t = setup();
    const { tamsin, maya, acme } = await setupOrgs(t);
    await tamsin.as.mutation(api.organisations.enter, { teamId: acme.teamId });
    await tamsin.as.mutation(api.organisations.setFeatures, { teamId: acme.teamId, seatLimit: 3 });

    // Two members, plus Tamsin pinned (not counted): one seat left.
    const first = await maya.as.action(api.invites.create, { emails: ["lee@acme.com"], role: "editor" });
    expect(first[0]?.result).toBe("not_sent");
    await expect(maya.as.action(api.invites.create, { emails: ["kai@acme.com"], role: "viewer" })).rejects.toThrow(
      /used all 3 of its seats/,
    );
    // Guests don't take a seat.
    await t.run((ctx) =>
      ctx.db.insert("members", {
        teamId: acme.teamId,
        userId: "guest-user",
        email: "rae@client.io",
        name: "Rae",
        role: "guest",
        lastSeenAt: 0,
      }),
    );
    expect((await tamsin.as.query(api.organisations.settings, { teamId: acme.teamId })).seatsTaken).toBe(3);

    // Resending to the same address doesn't count it twice.
    const again = await maya.as.action(api.invites.create, { emails: ["lee@acme.com"], role: "editor" });
    expect(again[0]?.result).toBe("not_sent");

    // Raising the limit frees a seat; removing it lifts the limit.
    await tamsin.as.mutation(api.organisations.setFeatures, { teamId: acme.teamId, seatLimit: null });
    await maya.as.action(api.invites.create, { emails: ["kai@acme.com"], role: "viewer" });
    await expect(
      tamsin.as.mutation(api.organisations.setFeatures, { teamId: acme.teamId, seatLimit: 0 }),
    ).rejects.toThrow(/whole number/);
  });

  it("refuses making a guest a member when the workspace is full", async () => {
    const t = setup();
    const { tamsin, maya, acme } = await setupOrgs(t);
    const guestId = await t.run((ctx) =>
      ctx.db.insert("members", {
        teamId: acme.teamId,
        userId: "guest-user",
        email: "rae@client.io",
        name: "Rae",
        role: "guest",
        lastSeenAt: 0,
      }),
    );
    await tamsin.as.mutation(api.organisations.setFeatures, { teamId: acme.teamId, seatLimit: 2 });
    await expect(maya.as.mutation(api.members.changeRole, { memberId: guestId, role: "viewer" })).rejects.toThrow(
      /seats/,
    );
  });

  it("refuses joining from an invite once the limit was lowered under it", async () => {
    const t = setup();
    const { tamsin, acme, studio } = await setupOrgs(t);
    const { inviteId } = await invite(t, acme.teamId, "tamsin@straye.dev", { role: "viewer" });
    await tamsin.as.mutation(api.organisations.setFeatures, { teamId: acme.teamId, seatLimit: 2 });
    await expect(tamsin.as.mutation(api.onboarding.acceptPending, { inviteId })).rejects.toThrow(/seats/);
    expect((await tamsin.as.query(api.auth.me, {}))?.team?.id).toBe(studio.teamId);
  });
});

describe("sharing Straye's libraries and fonts", () => {
  it("shows a shared library to the client, lets its files read it, and stops when unshared", async () => {
    const t = setup();
    const { tamsin, maya, acme } = await setupOrgs(t);
    const kit = await tamsin.as.mutation(api.files.create, { name: "Straye UI kit" });
    await t.mutation(internal.libraries.record, {
      fileId: kit,
      key: `libraries/${kit}/v1.json`,
      userId: tamsin.userId,
      componentCount: 12,
      tokenCount: 30,
    });
    const acmeFile = await maya.as.mutation(api.files.create, { name: "Acme app" });
    const read = () =>
      t.query(internal.libraries.readable, { fileId: acmeFile, libraryFileId: kit, userId: maya.userId });

    expect(await maya.as.query(api.libraries.list, {})).toEqual([]);
    expect(await read()).toBeNull();

    const settings = await tamsin.as.query(api.organisations.settings, { teamId: acme.teamId });
    expect(settings.libraries).toEqual([{ fileId: kit, name: "Straye UI kit", shared: false }]);
    await tamsin.as.mutation(api.organisations.setShare, { teamId: acme.teamId, libraryFileId: kit, shared: true });

    expect(await maya.as.query(api.libraries.list, {})).toMatchObject([
      { fileId: kit, name: "Straye UI kit", sharedFrom: "Straye team", publishedBy: "Straye team" },
    ]);
    expect(await read()).toMatchObject({ version: 1, name: "Straye UI kit" });

    await tamsin.as.mutation(api.organisations.setShare, { teamId: acme.teamId, libraryFileId: kit, shared: false });
    expect(await read()).toBeNull();
  });

  it("shows shared font families in the client's list, marked as shared, and drops them when Straye removes them", async () => {
    const t = setup();
    const { tamsin, maya, acme, studio } = await setupOrgs(t);
    await t.mutation(internal.fonts.register, {
      teamId: studio.teamId,
      family: "Straye Sans",
      weight: 400,
      style: "normal",
      key: `fonts/${studio.teamId}/a.woff2`,
      format: "woff2",
      fileName: "StrayeSans.woff2",
      size: 1000,
      userId: tamsin.userId,
    });
    await tamsin.as.mutation(api.organisations.setShare, {
      teamId: acme.teamId,
      fontFamily: "Straye Sans",
      shared: true,
    });
    expect((await maya.as.query(api.fonts.list, {})).map((f) => [f.family, f.shared])).toEqual([["Straye Sans", true]]);
    expect((await tamsin.as.query(api.fonts.list, {})).map((f) => [f.family, f.shared])).toEqual([
      ["Straye Sans", false],
    ]);

    await t.mutation(internal.fonts.unregister, { teamId: studio.teamId, family: "Straye Sans" });
    expect(await maya.as.query(api.fonts.list, {})).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("teamShares").take(10))).toEqual([]);
  });

  it("only shares what the controller owns", async () => {
    const t = setup();
    const { tamsin, maya, acme } = await setupOrgs(t);
    const acmeKit = await maya.as.mutation(api.files.create, { name: "Acme kit" });
    await expect(
      tamsin.as.mutation(api.organisations.setShare, { teamId: acme.teamId, libraryFileId: acmeKit, shared: true }),
    ).rejects.toThrow(/isn't shared from the managing team/);
    await expect(
      tamsin.as.mutation(api.organisations.setShare, { teamId: acme.teamId, fontFamily: "Nope", shared: true }),
    ).rejects.toThrow(/isn't shared from the managing team/);
  });
});
