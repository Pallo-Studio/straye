import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { verifyRoomToken } from "./lib/roomToken";
import { envForTests, setup, team } from "./test.setup";

const SECRET = "room-token-secret-for-tests";

beforeEach(() => {
  for (const [name, value] of Object.entries({ ...envForTests, ROOM_TOKEN_SECRET: SECRET })) vi.stubEnv(name, value);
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

describe("sharing", () => {
  it("gives a file one random link and follows the team default until the file has its own setting", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const soren = users["soren@straye.dev"].as;
    const fileId = await soren.mutation(api.files.create, { name: "Buddy" });

    const slug = await users["maya@fieldnote.app"].as.action(api.sharing.link, { fileId });
    expect(slug).toMatch(/^\w{12}$/);
    expect(await soren.action(api.sharing.link, { fileId })).toBe(slug);
    expect(await soren.query(api.sharing.get, { fileId })).toMatchObject({ access: "team", slug, canChange: true });
    expect(await users["maya@fieldnote.app"].as.query(api.sharing.get, { fileId })).toMatchObject({ canChange: false });

    await expect(
      users["maya@fieldnote.app"].as.mutation(api.sharing.setAccess, { fileId, access: "link" }),
    ).rejects.toThrow(/Viewers/);
    await soren.mutation(api.sharing.setAccess, { fileId, access: "link" });
    expect((await soren.query(api.sharing.get, { fileId })).access).toBe("link");
  });

  it("sends members to the editor, opens link-shared files to anyone, and keeps team files private", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const soren = users["soren@straye.dev"].as;
    const fileId = await soren.mutation(api.files.create, { name: "Buddy" });
    const slug = await soren.action(api.sharing.link, { fileId });

    expect(await soren.query(api.sharing.resolve, { slug })).toEqual({ kind: "member", fileId });
    expect(await t.query(api.sharing.resolve, { slug })).toEqual({ kind: "private" });
    await expect(t.action(api.sharing.publicToken, { slug })).rejects.toThrow(/isn't shared/);

    await soren.mutation(api.sharing.setAccess, { fileId, access: "link" });
    expect(await t.query(api.sharing.resolve, { slug })).toEqual({ kind: "public", name: "Buddy", fileId });
    const pass = await t.action(api.sharing.publicToken, { slug });
    const claims = await verifyRoomToken(pass.token, SECRET);
    expect(claims).toMatchObject({ fileId, role: "viewer", name: "Anonymous" });
    expect(claims?.userId).toMatch(/^anon:/);

    // Archived files and made-up links open nothing.
    await soren.mutation(api.files.archive, { fileIds: [fileId] });
    expect(await t.query(api.sharing.resolve, { slug })).toEqual({ kind: "missing" });
    expect(await t.query(api.sharing.resolve, { slug: "nothing-here" })).toEqual({ kind: "missing" });
  });

  it("keeps Scratchpads with their owner unless shared", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const owner = users["tamsin@straye.dev"];
    const scratchpad = await t.run(async (ctx) => {
      const member = await ctx.db.get(owner.memberId);
      if (!member) throw new Error("no member");
      await ctx.db.patch(member.teamId, { defaultFileAccess: "link" });
      return ctx.db.insert("files", {
        teamId: member.teamId,
        name: "Scratchpad",
        createdBy: owner.userId,
        lastEditedAt: 0,
        isScratchpad: true,
        ownerId: owner.userId,
      });
    });
    const slug = await owner.as.action(api.sharing.link, { fileId: scratchpad });
    expect(await t.query(api.sharing.resolve, { slug })).toEqual({ kind: "private" });
    // A teammate is not its owner.
    expect(await users["soren@straye.dev"].as.query(api.sharing.resolve, { slug })).toEqual({ kind: "private" });
  });
});
