import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { blobKeys, envForTests, setup, storeBlob, team } from "./test.setup";

beforeEach(() => {
  vi.useFakeTimers();
  for (const [name, value] of Object.entries({
    ...envForTests,
    INTERNAL_API_SECRET: "internal",
  })) {
    vi.stubEnv(name, value);
  }
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = { "soren@straye.dev": "editor", "maya@fieldnote.app": "viewer" } as const;

type Users = Awaited<ReturnType<typeof team<typeof people>>>["users"];

async function fileWithEverything(t: ReturnType<typeof setup>, users: Users) {
  const soren = users["soren@straye.dev"];
  const fileId = await soren.as.mutation(api.files.create, { name: "Buddy" });
  await soren.as.mutation(api.favorites.toggle, { fileId }).catch(() => {});
  await t.mutation(internal.versions.record, {
    fileId,
    key: `snapshots/${fileId}/1-0123456789abcdef.json`,
    createdAt: 1,
    editors: [],
    name: null,
    namedBy: null,
  });
  const threadId = await users["maya@fieldnote.app"].as.mutation(api.comments.create, {
    fileId,
    pageId: "p",
    offset: { x: 0, y: 0 },
    x: 0,
    y: 0,
    body: "@soren look",
    mentions: [soren.userId],
  });
  await soren.as.mutation(api.comments.reply, { threadId, body: "On it", mentions: [] });
  await soren.as.action(api.sharing.link, { fileId }).catch(() => {});
  await soren.as.mutation(api.mcp.focus, { fileId, pageId: "p", selection: [] });
  return fileId;
}

/** One blob of every kind a file owns, plus its version snapshot. */
async function blobsOf(t: ReturnType<typeof setup>, fileId: string) {
  const hex = "0123456789abcdef01234567";
  for (const key of [
    `assets/${fileId}/${hex}.png`,
    `assets/${fileId}/${hex}.mp4`,
    `thumbnails/${fileId}/${hex}.webp`,
    `exports/${fileId}/${hex}.pdf`,
    `libraries/${fileId}/${hex}.json`,
    `snapshots/${fileId}/1-0123456789abcdef.json`,
  ])
    await storeBlob(t, key, "bytes");
}

describe("permanent delete", () => {
  it("removes every row and every stored blob a file owns, and nothing of other files", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const first = await fileWithEverything(t, users);
    const second = await fileWithEverything(t, users);
    const kept = await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Kept" });
    for (const fileId of [first, second, kept]) await blobsOf(t, fileId);

    await users["soren@straye.dev"].as.mutation(api.files.remove, { fileIds: [first, second] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const left = await t.run(async (ctx) => ({
      files: (await ctx.db.query("files").collect()).map((file) => file._id),
      versions: await ctx.db.query("versions").collect(),
      threads: await ctx.db.query("commentThreads").collect(),
      comments: await ctx.db.query("comments").collect(),
      reads: await ctx.db.query("commentReads").collect(),
      notices: await ctx.db.query("mentionNotices").collect(),
      favorites: await ctx.db.query("favorites").collect(),
      focus: await ctx.db.query("editorFocus").collect(),
      purges: await ctx.db.query("purges").collect(),
      storage: await ctx.db.system.query("_storage").collect(),
    }));
    expect(left.files).toEqual([kept]);
    for (const table of ["versions", "threads", "comments", "reads", "notices", "favorites", "focus"] as const) {
      expect(left[table]).toEqual([]);
    }
    expect(left.purges.map((purge) => [purge.fileId, purge.status, purge.removed])).toEqual([
      [first, "done", { objects: 5, room: false }],
      [second, "done", { objects: 5, room: false }],
    ]);
    // Only the kept file's blobs are left, in the table and in storage.
    const keys = await blobKeys(t);
    expect(keys).toHaveLength(6);
    expect(keys.every((key) => key.includes(`/${kept}/`))).toBe(true);
    expect(left.storage).toHaveLength(6);
  });

  it("replays a purge that gave up", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, {});
    await users["soren@straye.dev"].as.mutation(api.files.remove, { fileIds: [fileId as Id<"files">] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    // As if it had failed every attempt: a blob that arrived late is still there.
    await storeBlob(t, `assets/${fileId}/0123456789abcdef01234567.png`, "late");
    await t.run(async (ctx) => {
      const [purge] = await ctx.db.query("purges").collect();
      if (purge) await ctx.db.patch(purge._id, { status: "failed", attempts: 8 });
    });
    expect(await t.mutation(internal.purge.replay, {})).toBe(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await t.run((ctx) => ctx.db.query("purges").collect()))[0]).toMatchObject({
      status: "done",
      removed: { objects: 1 },
    });
    expect(await blobKeys(t)).toEqual([]);
  });

  it("keeps the row of a blob in R2 while R2 isn't configured, so the purge can finish once it is", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, {});
    await t.run((ctx) =>
      ctx.db.insert("blobs", {
        key: `assets/${fileId}/0123456789abcdef01234567.png`,
        backend: "r2",
        size: 3,
        meta: {},
      }),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    await users["soren@straye.dev"].as.mutation(api.files.remove, { fileIds: [fileId] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    // The object can't be reached, so its row (the only record of the key) stays for the retry.
    expect(await blobKeys(t)).toEqual([`assets/${fileId}/0123456789abcdef01234567.png`]);
    const purge = await t.run((ctx) => ctx.db.query("purges").first());
    expect(purge?.status).not.toBe("done");
  });
});

describe("turning a link off", () => {
  it("needs no network: the sync queries cut visitors off themselves", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const fetch = vi.spyOn(globalThis, "fetch");
    const soren = users["soren@straye.dev"].as;
    const fileId = await soren.mutation(api.files.create, {});
    await soren.mutation(api.sharing.setAccess, { fileId, access: "link" });
    await soren.mutation(api.sharing.setAccess, { fileId, access: "team" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetch).not.toHaveBeenCalled();
  });
});
