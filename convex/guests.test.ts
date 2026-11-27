import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { envForTests, setup, signUp, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/**
 * Acme's workspace with Maya as admin and Sam as editor, a "Brand" project holding a file and a nested folder with
 * another file, an "Other" file outside it, and Rae as a guest with the Brand project shared.
 */
async function workspace(t: ReturnType<typeof setup>) {
  const { teamId, users } = await team(
    t,
    { "maya@acme.com": "admin", "sam@acme.com": "editor", "rae@client.io": "guest" },
    { kind: "client" },
  );
  const maya = users["maya@acme.com"];
  const sam = users["sam@acme.com"];
  const rae = users["rae@client.io"];
  const brandId = await sam.as.mutation(api.folders.createProject, { identity: "Brand" });
  const nested = await sam.as.mutation(api.folders.create, { name: "Drafts", parentId: brandId });
  const logo = await sam.as.mutation(api.files.create, { name: "Logo", folderId: brandId });
  const draft = await sam.as.mutation(api.files.create, { name: "Draft", folderId: nested });
  const other = await sam.as.mutation(api.files.create, { name: "Other" });
  await t.run((ctx) =>
    ctx.db.insert("grants", { teamId, userId: rae.userId, folderId: brandId, grantedBy: sam.userId }),
  );
  return { teamId, maya, sam, rae, brandId, nested, logo, draft, other };
}

describe("what a guest sees", () => {
  it("opens files inside a shared project at any depth, and nothing else", async () => {
    const t = setup();
    const { rae, logo, draft, other } = await workspace(t);
    expect(await rae.as.query(api.files.get, { fileId: logo })).toMatchObject({ name: "Logo" });
    expect(await rae.as.query(api.files.get, { fileId: draft })).toMatchObject({ name: "Draft" });
    expect(await rae.as.query(api.files.get, { fileId: other })).toBeNull();

    const shared = await rae.as.query(api.guests.shared, {});
    expect(shared.projects.map((p) => [p.name, p.files.map((f) => f.name).sort()])).toEqual([
      ["Brand", ["Draft", "Logo"]],
    ]);
    expect(shared.files).toEqual([]);
  });

  it("refuses the team's dashboard, folders, members, invites and editing", async () => {
    const t = setup();
    const { rae, logo } = await workspace(t);
    await expect(rae.as.query(api.files.recents, {})).rejects.toThrow(/Guests only see/);
    await expect(rae.as.query(api.folders.all, {})).rejects.toThrow(/Guests only see/);
    await expect(rae.as.query(api.members.list, {})).rejects.toThrow(/Guests only see/);
    await expect(rae.as.query(api.files.search, { q: "Other" })).rejects.toThrow(/Guests only see/);
    await expect(rae.as.mutation(api.files.rename, { fileId: logo, name: "X" })).rejects.toThrow(/not_allowed/);
    await expect(rae.as.action(api.guests.share, { emails: ["x@y.io"], fileId: logo })).rejects.toThrow(/not_allowed/);
  });

  it("gets a viewer's room pass for a shared file and none for the rest", async () => {
    vi.stubEnv("ROOM_TOKEN_SECRET", "room-secret-for-tests");
    const t = setup();
    const { rae, logo, other } = await workspace(t);
    expect(await rae.as.action(api.rooms.token, { fileId: logo })).toMatchObject({ role: "viewer" });
    await expect(rae.as.action(api.rooms.token, { fileId: other })).rejects.toThrow(/no longer exists/);
  });

  it("comments, mentions and reads history on a shared file, without seeing anyone's address", async () => {
    const t = setup();
    const { rae, sam, maya, logo } = await workspace(t);
    const mentionable = await rae.as.query(api.members.mentionable, {});
    expect(mentionable.map((m) => [m.name, m.guest])).toEqual([
      ["maya", false],
      ["rae", true],
      ["sam", false],
    ]);
    expect(Object.keys(mentionable[0] ?? {})).not.toContain("email");

    const threadId = await rae.as.mutation(api.comments.create, {
      fileId: logo,
      pageId: "p1",
      offset: { x: 0, y: 0 },
      x: 10,
      y: 10,
      body: "Can the mark be bolder, @sam?",
      mentions: [sam.userId],
    });
    const threads = await rae.as.query(api.comments.threads, { fileId: logo });
    expect(threads[0]?.author).toMatchObject({ name: "rae", guest: true, email: null });

    await sam.as.mutation(api.comments.reply, { threadId, body: "On it", mentions: [] });
    const seenByGuest = await rae.as.query(api.comments.thread, { threadId });
    expect(seenByGuest?.map((c) => [c.author.name, c.author.email])).toEqual([
      ["rae", null],
      ["sam", null],
    ]);
    // Members still see addresses, and the guest badge.
    const seenByMember = await maya.as.query(api.comments.thread, { threadId });
    expect(seenByMember?.map((c) => [c.author.email, c.author.guest])).toEqual([
      ["rae@client.io", true],
      ["sam@acme.com", false],
    ]);
    expect(await rae.as.query(api.versions.list, { fileId: logo })).toEqual([]);
  });

  it("stops seeing a file the moment it is archived or its share ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_700_000_000_000);
    const t = setup();
    const { rae, sam, logo, other, teamId } = await workspace(t);
    await sam.as.mutation(api.files.archive, { fileIds: [logo] });
    expect(await rae.as.query(api.files.get, { fileId: logo })).toBeNull();

    await t.run((ctx) =>
      ctx.db.insert("grants", {
        teamId,
        userId: rae.userId,
        fileId: other,
        grantedBy: sam.userId,
        expiresAt: 1_700_000_000_000 + 1000,
      }),
    );
    expect(await rae.as.query(api.files.get, { fileId: other })).toMatchObject({ name: "Other" });
    vi.setSystemTime(1_700_000_000_000 + 2000);
    expect(await rae.as.query(api.files.get, { fileId: other })).toBeNull();
  });
});

describe("sharing with guests", () => {
  it("invites a new address as a guest, who sees the project once they join, and has no Scratchpad", async () => {
    const t = setup();
    const { sam, maya, brandId, teamId } = await workspace(t);
    const outcomes = await sam.as.action(api.guests.share, {
      emails: ["Lee@Client.io", "maya@acme.com"],
      folderId: brandId,
      expiresInDays: 30,
    });
    expect(outcomes).toMatchObject([
      { email: "lee@client.io", result: "not_sent", why: "not_configured" },
      { email: "maya@acme.com", result: "already_member" },
    ]);
    const access = await maya.as.query(api.guests.withAccess, { folderId: brandId });
    expect(access.invited.map((i) => i.email)).toEqual(["lee@client.io"]);

    const link = outcomes[0]?.link ?? "";
    const token = link.split("/join/")[1] ?? "";
    const response = await signUp(t, {
      email: "lee@client.io",
      password: "correct horse battery",
      name: "Lee",
      inviteToken: token,
    });
    expect(response.status).toBe(200);
    const members = await t.run((ctx) => ctx.db.query("members").collect());
    const lee = members.find((m) => m.email === "lee@client.io");
    expect(lee).toMatchObject({ role: "guest", teamId });
    if (!lee) throw new Error("unreachable");
    const files = await t.run((ctx) =>
      ctx.db
        .query("files")
        .withIndex("by_owner", (q) => q.eq("ownerId", lee.userId))
        .collect(),
    );
    expect(files).toEqual([]);
    const grants = await t.run((ctx) => ctx.db.query("grants").collect());
    expect(grants.find((g) => g.userId === lee.userId)).toMatchObject({ folderId: brandId });
    expect(grants.find((g) => g.userId === lee.userId)?.expiresAt).toBeGreaterThan(Date.now());
  });

  it("grants an existing guest more at once, and lists who sees what", async () => {
    const t = setup();
    const { sam, maya, rae, other, brandId, logo } = await workspace(t);
    expect(await sam.as.action(api.guests.share, { emails: ["rae@client.io"], fileId: other })).toMatchObject([
      { result: "sent" },
    ]);
    expect(await rae.as.query(api.files.get, { fileId: other })).toMatchObject({ name: "Other" });
    // Sharing the same thing again renews rather than stacking.
    await sam.as.action(api.guests.share, { emails: ["rae@client.io"], fileId: other, expiresInDays: 90 });
    const guests = await maya.as.query(api.guests.list, {});
    expect(guests.map((g) => [g.name, g.access.map((a) => [a.name, a.kind, a.expiresAt !== null]).sort()])).toEqual([
      [
        "rae",
        [
          ["Brand", "folder", false],
          ["Other", "file", true],
        ],
      ],
    ]);
    // A file inside the project shows the guest as having access through it.
    const viaProject = await maya.as.query(api.guests.withAccess, { fileId: logo });
    expect(viaProject.guests).toMatchObject([{ name: "rae", grantId: null, via: "Brand" }]);
    const direct = await maya.as.query(api.guests.withAccess, { folderId: brandId });
    const grantId = direct.guests[0]?.grantId;
    if (!grantId) throw new Error("unreachable");
    await sam.as.mutation(api.guests.unshare, { grantId });
    expect(await rae.as.query(api.files.get, { fileId: logo })).toBeNull();
    expect(await rae.as.query(api.files.get, { fileId: other })).toMatchObject({ name: "Other" });
  });

  it("makes a guest a member, who then sees everything and keeps no grants", async () => {
    const t = setup();
    const { maya, rae, other } = await workspace(t);
    await maya.as.mutation(api.members.changeRole, { memberId: rae.memberId, role: "viewer" });
    expect(await rae.as.query(api.files.get, { fileId: other })).toMatchObject({ name: "Other" });
    expect(await t.run((ctx) => ctx.db.query("grants").collect())).toEqual([]);
    expect((await maya.as.query(api.members.list, {})).map((m) => m.email)).toContain("rae@client.io");
  });

  it("keeps guests out of the members list and off the agents", async () => {
    const t = setup();
    const { maya, rae } = await workspace(t);
    expect((await maya.as.query(api.members.list, {})).map((m) => m.email)).not.toContain("rae@client.io");
    await expect(rae.as.query(api.accessKeys.list, {})).rejects.toThrow(/Guests only see/);
  });
});
