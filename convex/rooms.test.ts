import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { verifyRoomToken } from "./lib/roomToken";
import { THUMBNAIL_FORMAT, thumbnailFormatOf, thumbnailOutdated } from "./lib/thumbnails";
import { envForTests, setup, team } from "./test.setup";

const SECRET = "room-token-secret-for-tests";

beforeEach(() => {
  for (const [name, value] of Object.entries({
    ...envForTests,
    ROOM_TOKEN_SECRET: SECRET,
    INTERNAL_API_SECRET: "internal",
  })) {
    vi.stubEnv(name, value);
  }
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

describe("room tokens", () => {
  it("carry each member's role for a file they can see", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Buddy" });

    for (const [email, role] of Object.entries(people) as [keyof typeof people, string][]) {
      const pass = await users[email].as.action(api.rooms.token, { fileId });
      expect(pass.role).toBe(role);
      const claims = await verifyRoomToken(pass.token, SECRET);
      expect(claims).toMatchObject({ fileId, userId: users[email].userId, role });
    }
  });

  it("are refused outside the team and for someone else's Scratchpad", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, {});
    await expect(t.action(api.rooms.token, { fileId })).rejects.toThrow(/forbidden/);

    const owner = users["tamsin@straye.dev"];
    const scratchpad = await t.run(async (ctx) => {
      const member = await ctx.db.get(owner.memberId);
      if (!member) throw new Error("no member");
      return ctx.db.insert("files", {
        teamId: member.teamId,
        name: "Scratchpad",
        createdBy: owner.userId,
        lastEditedAt: 0,
        isScratchpad: true,
        ownerId: owner.userId,
      });
    });
    await expect(owner.as.action(api.rooms.token, { fileId: scratchpad })).resolves.toMatchObject({ role: "admin" });
    await expect(users["soren@straye.dev"].as.action(api.rooms.token, { fileId: scratchpad })).rejects.toThrow(
      /no longer exists/,
    );
  });
});

describe("room reports", () => {
  it("record the last edit and who made it, never going backwards", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, {});
    const first = Date.now();
    const read = () => t.run((ctx) => ctx.db.get(fileId));

    await t.mutation(internal.rooms.recordEdit, { fileId, userId: "u1", at: first });
    await t.mutation(internal.rooms.recordEdit, { fileId, userId: "u2", at: first - 1000 });
    expect(await read()).toMatchObject({ lastEditedBy: "u2", lastEditedAt: first });
    // A report from the future is clamped to now.
    await t.mutation(internal.rooms.recordEdit, { fileId, userId: "u1", at: first + 3_600_000 });
    expect((await read())?.lastEditedAt).toBeLessThanOrEqual(Date.now());
    await t.mutation(internal.rooms.recordEdit, { fileId: "not-an-id", userId: "u1", at: 1 });
  });

  it("swap thumbnails and free the old key unless a copy still uses it", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"].as;
    const fileId = await editor.mutation(api.files.create, {});

    expect(await t.mutation(internal.rooms.setThumbnail, { fileId, key: "thumbnails/a" })).toBeNull();
    const [duplicated] = await editor.mutation(api.files.duplicate, { fileIds: [fileId] });
    const copy = duplicated?.id ?? fileId;
    expect(duplicated?.from).toBe(fileId);
    // The copy shares "a", so replacing the original's must not free it.
    expect(await t.mutation(internal.rooms.setThumbnail, { fileId, key: "thumbnails/b" })).toBeNull();
    expect(await t.mutation(internal.rooms.setThumbnail, { fileId: copy, key: "thumbnails/c" })).toBe("thumbnails/a");

    const [view] = (await editor.query(api.files.recents, {})).filter((file) => file._id === fileId);
    expect(view?.thumbnailUrl).toBe("/api/assets/thumbnails/b");
    expect(view?.thumbnailAt).toBeGreaterThanOrEqual(view?.lastEditedAt ?? Number.POSITIVE_INFINITY);
  });

  it("find files whose card has no picture or an older one than their last edit, and backfill them", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"].as;
    const [none, fresh, old, unknownAge] = await Promise.all(
      ["None", "Fresh", "Old", "Unknown age"].map((name) => editor.mutation(api.files.create, { name })),
    );
    if (!none || !fresh || !old || !unknownAge) throw new Error("files");
    await t.mutation(internal.rooms.setThumbnail, { fileId: fresh, key: "thumbnails/f", format: THUMBNAIL_FORMAT });
    await t.mutation(internal.rooms.setThumbnail, { fileId: old, key: "thumbnails/o", format: THUMBNAIL_FORMAT });
    await t.mutation(internal.rooms.recordEdit, { fileId: old, userId: "agent:k1", at: Date.now() + 1 });
    await t.run(async (ctx) => {
      await ctx.db.patch(old, { lastEditedAt: Date.now() + 5_000 });
      await ctx.db.patch(unknownAge, { thumbnailKey: "thumbnails/u" });
    });
    const stale = await t.query(internal.rooms.staleThumbnails, {});
    expect(stale.sort()).toEqual([none, old, unknownAge].sort());
    expect(await t.query(internal.rooms.staleThumbnails, { fileIds: [fresh, old, "not-an-id"] })).toEqual([old]);

    vi.stubEnv("GATEWAY_URL", "https://canvas.test");
    const calls: { url: string; body: string }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push({ url: String(input), body: String(init?.body) });
      return Response.json({ ok: true, key: "thumbnails/x/0123456789abcdef01234567.webp" });
    });
    const results = await t.action(internal.rooms.backfillThumbnails, { fileIds: [old, fresh] });
    expect(calls).toEqual([
      {
        url: "https://canvas.test/api/internal/files/thumbnail",
        body: JSON.stringify({ fileId: old }),
      },
    ]);
    expect(results).toEqual([
      { fileId: old, result: '{"ok":true,"key":"thumbnails/x/0123456789abcdef01234567.webp"}' },
    ]);
  });

  it("store each picture's format and count an older format as stale, like a missing picture", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"].as;
    const [current, legacy, unmarked] = await Promise.all(
      ["Current", "Legacy", "Unmarked"].map((name) => editor.mutation(api.files.create, { name })),
    );
    if (!current || !legacy || !unmarked) throw new Error("files");
    // Through the Worker's route, as a deployed Worker reports them: a current picture, and one from a Worker that
    // predates formats (no format at all), which is the first artboard alone.
    const report = (body: object) =>
      t.fetch("/rooms/thumbnail", {
        method: "POST",
        headers: { Authorization: "Bearer internal" },
        body: JSON.stringify(body),
      });
    expect((await report({ fileId: current, key: "thumbnails/c", format: THUMBNAIL_FORMAT })).status).toBe(200);
    expect((await report({ fileId: legacy, key: "thumbnails/l" })).status).toBe(200);
    await t.mutation(internal.rooms.setThumbnail, { fileId: unmarked, key: "thumbnails/u", format: 1 });

    const stored = await t.run(async (ctx) => Promise.all([current, legacy].map((id) => ctx.db.get(id))));
    expect(stored.map((file) => file?.thumbnailFormat)).toEqual([THUMBNAIL_FORMAT, 1]);
    expect((await t.query(internal.rooms.staleThumbnails, {})).sort()).toEqual([legacy, unmarked].sort());

    const views = await editor.query(api.files.recents, {});
    const formatOf = (id: string) => views.find((file) => file._id === id)?.thumbnailFormat;
    expect([formatOf(current), formatOf(legacy), formatOf(unmarked)]).toEqual([THUMBNAIL_FORMAT, 1, 1]);
  });

  it("read a claimed format strictly: anything unknown is the oldest", () => {
    expect(thumbnailFormatOf(THUMBNAIL_FORMAT)).toBe(THUMBNAIL_FORMAT);
    expect(thumbnailFormatOf(String(THUMBNAIL_FORMAT))).toBe(THUMBNAIL_FORMAT);
    for (const claim of [undefined, null, "", "abc", 0, -2, 1.5, THUMBNAIL_FORMAT + 1, {}])
      expect(thumbnailFormatOf(claim)).toBe(1);
    const base = { hasThumbnail: true, thumbnailAt: 10, thumbnailFormat: THUMBNAIL_FORMAT, lastEditedAt: 10 };
    expect(thumbnailOutdated(base)).toBe(false);
    expect(thumbnailOutdated({ ...base, hasThumbnail: false })).toBe(true);
    expect(thumbnailOutdated({ ...base, thumbnailAt: 9 })).toBe(true);
    expect(thumbnailOutdated({ ...base, thumbnailAt: null })).toBe(true);
    expect(thumbnailOutdated({ ...base, thumbnailFormat: undefined })).toBe(true);
    expect(thumbnailOutdated({ ...base, thumbnailFormat: THUMBNAIL_FORMAT - 1 })).toBe(true);
  });

  it("show who edited each file last on its card: a member by name, an agent as an agent", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"];
    const [byPerson, byAgent, untouched] = await Promise.all(
      ["Person", "Agent", "Untouched"].map((name) => editor.as.mutation(api.files.create, { name })),
    );
    if (!byPerson || !byAgent || !untouched) throw new Error("files");
    const member = await t.run((ctx) => ctx.db.get(editor.memberId));
    await t.mutation(internal.rooms.recordEdit, { fileId: byPerson, userId: editor.userId, at: Date.now() });
    await t.mutation(internal.rooms.recordEdit, { fileId: byAgent, userId: "agent:gone", at: Date.now() });

    const views = await editor.as.query(api.files.recents, {});
    const lastEditor = (id: string) => views.find((file) => file._id === id)?.lastEditor;
    expect(lastEditor(byPerson)).toEqual({ name: member?.name, email: "soren@straye.dev", kind: "person" });
    expect(lastEditor(byAgent)).toEqual({ name: "Agent", email: null, kind: "agent" });
    expect(lastEditor(untouched)).toBeNull();
  });

  it("run the Worker's doc operations only with the internal secret", async () => {
    const t = setup();
    const { users } = await team(t, { "soren@straye.dev": "editor" });
    const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, {});
    const body = JSON.stringify({ fileId, op: "outline", args: {} });
    const response = await t.fetch("/docs/op", { method: "POST", headers: { Authorization: "Bearer wrong" }, body });
    expect(response.status).toBe(401);
    const ok = await t.fetch("/docs/op", { method: "POST", headers: { Authorization: "Bearer internal" }, body });
    expect(ok.status).toBe(200);
    const answer = (await ok.json()) as { ok: boolean; result: { pages: unknown[] } };
    expect(answer.ok).toBe(true);
    expect(answer.result.pages).toHaveLength(1);
  });
});
