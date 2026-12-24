import { CanvasDoc, ShellDoc } from "@straye/doc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { unpackSnapshot } from "./lib/pack";
import { joinParts } from "./lib/syncWire";
import { envForTests, setup, type T, team } from "./test.setup";

const SECRET = "room-token-secret-for-tests";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  for (const [name, value] of Object.entries({ ...envForTests, ROOM_TOKEN_SECRET: SECRET })) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = { "tamsin@straye.dev": "admin", "soren@straye.dev": "editor", "maya@fieldnote.app": "viewer" } as const;

async function fileWithPasses(t: T) {
  const { users } = await team(t, people);
  const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Live" });
  const pass = async (email: keyof typeof people) => (await users[email].as.action(api.rooms.token, { fileId })).token;
  return { users, fileId, editor: await pass("soren@straye.dev"), viewer: await pass("maya@fieldnote.app") };
}

/** Reads a doc the way a browser does: head, chunks, then updates after it. */
async function read(t: T, pass: string, doc: string): Promise<Y.Doc> {
  const ydoc = new Y.Doc();
  const head = await t.query(api.sync.head, { pass, doc });
  for (let seq = 0; seq < head.chunks; seq += 1) {
    const chunk = await t.query(api.sync.chunk, { pass, doc, gen: head.gen, seq });
    if (chunk) Y.applyUpdate(ydoc, new Uint8Array(chunk));
  }
  const rows = [];
  let after = head.upTo;
  for (;;) {
    const page = await t.query(api.sync.updates, { pass, doc, after });
    rows.push(...page.updates);
    if (!page.more || !page.updates.length) break;
    after = page.updates[page.updates.length - 1]?.t ?? after;
  }
  for (const update of joinParts(rows).complete) Y.applyUpdate(ydoc, update);
  return ydoc;
}

const buffer = (update: Uint8Array) => update.slice().buffer as ArrayBuffer;

describe("live sync", () => {
  it("gives a new file a shell with its first page", async () => {
    const t = setup();
    const { editor } = await fileWithPasses(t);
    const shell = new ShellDoc(await read(t, editor, "shell"));
    expect(shell.pages()).toHaveLength(1);
  });

  it("appends an editor's updates and reads them back; refuses a viewer's with a reason", async () => {
    const t = setup();
    const { editor, viewer } = await fileWithPasses(t);
    const local = new Y.Doc();
    const pushed: Uint8Array[] = [];
    local.on("update", (update: Uint8Array) => pushed.push(update));
    local.getMap("nodes").set("a", "one");
    local.getMap("nodes").set("b", "two");
    for (const update of pushed) {
      expect(await t.mutation(api.sync.push, { pass: editor, doc: "page1", data: buffer(update) })).toMatchObject({
        ok: true,
      });
    }
    expect(
      await t.mutation(api.sync.push, { pass: viewer, doc: "page1", data: buffer(pushed[0] as Uint8Array) }),
    ).toMatchObject({ ok: false, refused: expect.stringMatching(/view this file/) });

    const remote = await read(t, viewer, "page1");
    expect(remote.getMap("nodes").toJSON()).toEqual({ a: "one", b: "two" });
    const { updates } = await t.query(api.sync.updates, { pass: viewer, doc: "page1", after: 0 });
    expect(updates).toHaveLength(2);
    // A reader reading again from its cursor gets nothing new.
    const after = Math.max(...updates.map((update) => update.t));
    expect((await t.query(api.sync.updates, { pass: viewer, doc: "page1", after })).updates).toEqual([]);
  });

  it("joins an update sent in parts only once every part is there", async () => {
    const t = setup();
    const { editor } = await fileWithPasses(t);
    const local = new Y.Doc();
    local.getText("t").insert(0, "x".repeat(50));
    const whole = Y.encodeStateAsUpdate(local);
    const half = Math.ceil(whole.byteLength / 2);
    const part = (index: number) => ({ group: "g1", index, count: 2 });
    await t.mutation(api.sync.push, { pass: editor, doc: "p", data: buffer(whole.slice(0, half)), part: part(0) });
    expect(joinParts((await t.query(api.sync.updates, { pass: editor, doc: "p", after: 0 })).updates)).toMatchObject({
      complete: [],
      waiting: 1,
    });
    await t.mutation(api.sync.push, { pass: editor, doc: "p", data: buffer(whole.slice(half)), part: part(1) });
    expect((await read(t, editor, "p")).getText("t").toString()).toBe("x".repeat(50));
  });

  it("cuts off a link visitor the moment the link is turned off, and everyone once the file is deleted", async () => {
    const t = setup();
    const { users, fileId, editor } = await fileWithPasses(t);
    const owner = users["soren@straye.dev"];
    await owner.as.mutation(api.sharing.setAccess, { fileId, access: "link" });
    const slug = await owner.as.action(api.sharing.link, { fileId });
    const visitor = (await t.action(api.sharing.publicToken, { slug })).token;
    expect(await t.query(api.sync.head, { pass: visitor, doc: "shell" })).toMatchObject({ writable: false });
    await owner.as.mutation(api.sharing.setAccess, { fileId, access: "team" });
    await expect(t.query(api.sync.head, { pass: visitor, doc: "shell" })).rejects.toThrow(/isn't shared/);

    await owner.as.mutation(api.files.remove, { fileIds: [fileId] });
    await expect(t.query(api.sync.head, { pass: editor, doc: "shell" })).rejects.toThrow(/no longer exists/);
  });

  it("refuses a forged or expired pass", async () => {
    const t = setup();
    const { editor } = await fileWithPasses(t);
    await expect(t.query(api.sync.head, { pass: `${editor}x`, doc: "shell" })).rejects.toThrow(/expired/);
    vi.advanceTimersByTime(11 * 60_000);
    await expect(t.query(api.sync.head, { pass: editor, doc: "shell" })).rejects.toThrow(/expired/);
  });
});

describe("compaction", () => {
  it("folds settled updates into a snapshot generation and keeps the doc exactly as it was", async () => {
    const t = setup();
    const { fileId, editor } = await fileWithPasses(t);
    const local = new Y.Doc();
    local.on("update", (update: Uint8Array) => {
      void t.mutation(api.sync.push, { pass: editor, doc: "page1", data: buffer(update) });
    });
    for (let i = 0; i < 30; i += 1) local.getMap("nodes").set(`n${i}`, i);
    await vi.waitFor(async () =>
      expect((await t.query(api.sync.updates, { pass: editor, doc: "page1", after: 0 })).updates).toHaveLength(30),
    );
    // Too fresh to fold: a slow transaction could still land just before them.
    await t.action(internal.docWork.compact, { fileId: fileId as Id<"files">, doc: "page1" });
    expect((await t.query(api.sync.head, { pass: editor, doc: "page1" })).gen).toBe(0);

    vi.advanceTimersByTime(31_000);
    const newer = new Y.Doc();
    Y.applyUpdate(newer, Y.encodeStateAsUpdate(local));
    newer.getMap("nodes").set("late", true);
    await t.mutation(api.sync.push, {
      pass: editor,
      doc: "page1",
      data: buffer(Y.encodeStateAsUpdate(newer, Y.encodeStateVector(local))),
    });
    await t.action(internal.docWork.compact, { fileId: fileId as Id<"files">, doc: "page1" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const head = await t.query(api.sync.head, { pass: editor, doc: "page1" });
    expect(head).toMatchObject({ gen: 1, chunks: 1 });
    // The folded updates are gone; the one that came after the cutoff stays.
    expect((await t.query(api.sync.updates, { pass: editor, doc: "page1", after: 0 })).updates).toHaveLength(1);
    expect((await read(t, editor, "page1")).getMap("nodes").toJSON()).toEqual(newer.getMap("nodes").toJSON());
  });
});

describe("opening a doc", () => {
  /** A doc of 40 layers' worth of repeated styles, compacted, with one update after it. */
  async function compacted(t: T) {
    const { fileId, editor } = await fileWithPasses(t);
    const local = new Y.Doc();
    for (let i = 0; i < 400; i += 1) local.getMap("nodes").set(`n${i}`, { color: "#101828", fontFamily: "Inter" });
    await t.mutation(api.sync.push, { pass: editor, doc: "page1", data: buffer(Y.encodeStateAsUpdate(local)) });
    vi.advanceTimersByTime(31_000);
    await t.action(internal.docWork.compact, { fileId: fileId as Id<"files">, doc: "page1" });
    const vector = Y.encodeStateVector(local);
    local.getMap("nodes").set("newest", 1);
    await t.mutation(api.sync.push, {
      pass: editor,
      doc: "page1",
      data: buffer(Y.encodeStateAsUpdate(local, vector)),
    });
    return { fileId: fileId as Id<"files">, editor, local };
  }

  it("answers the packed snapshot and the updates after it at once", async () => {
    const t = setup();
    const { editor, local } = await compacted(t);
    const opened = await t.query(api.sync.open, { pass: editor, doc: "page1" });
    expect(opened).toMatchObject({ gen: 1, resumed: false, more: false, snapshot: { packed: true } });
    const rows = (opened.snapshot?.rows ?? []).map((row) => new Uint8Array(row));
    const state = unpackSnapshot(rows, true);
    expect(rows.reduce((sum, row) => sum + row.byteLength, 0)).toBeLessThan(state.byteLength / 4);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    for (const update of joinParts(opened.updates).complete) Y.applyUpdate(doc, update);
    expect(doc.getMap("nodes").toJSON()).toEqual(local.getMap("nodes").toJSON());
    // A tab from before packing reads the same doc in plain chunks.
    expect((await read(t, editor, "page1")).getMap("nodes").toJSON()).toEqual(local.getMap("nodes").toJSON());
  });

  it("answers only what came after a cursor the snapshot doesn't pass", async () => {
    const t = setup();
    const { editor } = await compacted(t);
    const whole = await t.query(api.sync.open, { pass: editor, doc: "page1" });
    const resumed = await t.query(api.sync.open, { pass: editor, doc: "page1", have: whole.upTo });
    expect(resumed).toMatchObject({ resumed: true, snapshot: null });
    expect(resumed.updates).toHaveLength(1);
    expect((await t.query(api.sync.open, { pass: editor, doc: "page1", have: whole.upTo - 1 })).resumed).toBe(false);
  });

  it("names the updates a compaction folded to the tabs still subscribed from before them", async () => {
    const t = setup();
    const { editor } = await compacted(t);
    const { folded, upTo } = await t.query(api.sync.updates, { pass: editor, doc: "page1", after: 0, newest: true });
    expect(folded).toHaveLength(1);
    expect((await t.query(api.sync.updates, { pass: editor, doc: "page1", after: upTo })).folded).toEqual([]);
  });

  it("answers a snapshot too big for one answer with its row count, each row read on its own", async () => {
    const t = setup();
    const { fileId, editor } = await fileWithPasses(t);
    await t.run(async (ctx) => {
      const id = fileId as Id<"files">;
      for (let seq = 0; seq < 9; seq += 1)
        await ctx.db.insert("docChunks", { fileId: id, doc: "p", gen: 1, seq, data: new Uint8Array([seq]).buffer });
      await ctx.db.insert("docHeads", { fileId: id, doc: "p", gen: 1, chunks: 9, bytes: 90, upTo: 5, packed: true });
    });
    const opened = await t.query(api.sync.open, { pass: editor, doc: "p" });
    expect(opened.snapshot).toEqual({ rows: [], count: 9, packed: true });
    const row = await t.query(api.sync.chunk, { pass: editor, doc: "p", gen: 1, seq: 7, stored: true });
    expect(new Uint8Array(row as ArrayBuffer)).toEqual(new Uint8Array([7]));
  });

  it("compacts over what a compaction that died partway left behind", async () => {
    const t = setup();
    const { fileId, editor, local } = await compacted(t);
    await t.run(async (ctx) => {
      for (const seq of [0, 1])
        await ctx.db.insert("docChunks", { fileId, doc: "page1", gen: 2, seq, data: new Uint8Array([9]).buffer });
    });
    vi.advanceTimersByTime(31_000);
    await t.action(internal.docWork.compact, { fileId, doc: "page1" });
    const opened = await t.query(api.sync.open, { pass: editor, doc: "page1" });
    expect(opened).toMatchObject({ gen: 2, snapshot: { count: 1 } });
    const doc = new Y.Doc();
    Y.applyUpdate(
      doc,
      unpackSnapshot(
        (opened.snapshot?.rows ?? []).map((row) => new Uint8Array(row)),
        true,
      ),
    );
    expect(doc.getMap("nodes").toJSON()).toEqual(local.getMap("nodes").toJSON());
  });

  it("stops a compaction whose booking went to another, leaving the live snapshot alone", async () => {
    const t = setup();
    const { fileId, editor, local } = await compacted(t);
    const first = await t.mutation(internal.docStore.bookCompaction, { fileId, doc: "page1" });
    vi.advanceTimersByTime(31_000);
    // The second is booked after the first stalled, and commits; the first then wakes up where it was.
    await t.action(internal.docWork.compact, { fileId, doc: "page1" });
    // One that only waited in the pool finds out as it begins.
    expect(
      await t.mutation(internal.docStore.bookCompaction, { fileId, doc: "page1", held: first as number }),
    ).toBeNull();
    const stale = { fileId, doc: "page1", booked: first as number };
    await expect(t.mutation(internal.docStore.clearChunks, { ...stale, from: 2 })).rejects.toThrow(/took over/);
    await expect(
      t.mutation(internal.docStore.writeChunk, { ...stale, gen: 2, seq: 0, data: new ArrayBuffer(1) }),
    ).rejects.toThrow(/took over/);
    await expect(
      t.mutation(internal.docStore.commitCompaction, {
        ...stale,
        gen: 3,
        chunks: 1,
        bytes: 1,
        upTo: 1,
        folded: 0,
        foldedBytes: 0,
      }),
    ).rejects.toThrow(/took over/);
    expect((await read(t, editor, "page1")).getMap("nodes").toJSON()).toEqual(local.getMap("nodes").toJSON());
  });

  it("lets a compaction that was running from before commit its plain snapshot", async () => {
    const t = setup();
    const { fileId, editor, local } = await compacted(t);
    const state = Y.encodeStateAsUpdate(local);
    await t.mutation(internal.docStore.writeChunk, { fileId, doc: "page1", gen: 2, seq: 0, data: buffer(state) });
    await t.mutation(internal.docStore.commitCompaction, {
      fileId,
      doc: "page1",
      gen: 2,
      chunks: 1,
      bytes: state.byteLength,
      upTo: Date.now(),
      folded: 1,
      foldedBytes: 1,
    });
    expect((await t.query(api.sync.open, { pass: editor, doc: "page1" })).snapshot?.packed).toBe(false);
    expect((await read(t, editor, "page1")).getMap("nodes").toJSON()).toEqual(local.getMap("nodes").toJSON());
  });

  it("packs a snapshot from before packing on a sweep, without an edit", async () => {
    const t = setup();
    const { fileId, editor, local } = await compacted(t);
    // As a deployment from before left it: plain rows and a head that says nothing of them.
    await t.run(async (ctx) => {
      const head = await ctx.db
        .query("docHeads")
        .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", "page1"))
        .unique();
      const row = await ctx.db
        .query("docChunks")
        .withIndex("by_file", (q) => q.eq("fileId", fileId))
        .first();
      if (!head || !row) throw new Error("Nothing compacted.");
      await ctx.db.patch(row._id, { data: buffer(unpackSnapshot([new Uint8Array(row.data)], true)) });
      await ctx.db.patch(head._id, { packed: undefined, folded: undefined });
    });
    expect((await t.query(api.sync.open, { pass: editor, doc: "page1" })).snapshot?.packed).toBe(false);
    await t.mutation(internal.syncWork.sweep, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const fresh = await t.run(async (ctx) =>
      ctx.db
        .query("docHeads")
        .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", "page1"))
        .unique(),
    );
    expect(fresh).toMatchObject({ gen: 2, packed: true });
    expect(fresh?.compactingSince).toBeUndefined();
    const state = await t.run(async (ctx) => {
      const rows = await ctx.db
        .query("docChunks")
        .withIndex("by_doc_gen", (q) => q.eq("fileId", fileId).eq("doc", "page1").eq("gen", 2))
        .collect();
      return Array.from(
        unpackSnapshot(
          rows.map((r) => new Uint8Array(r.data)),
          true,
        ),
      );
    });
    const doc = new Y.Doc();
    Y.applyUpdate(doc, new Uint8Array(state));
    expect(doc.getMap("nodes").size).toBeGreaterThanOrEqual(local.getMap("nodes").size - 1);
  });
});

describe("the sweep", () => {
  it("counts edits per person, books an autosave, publishes the page into the shell and indexes its nodes", async () => {
    const t = setup();
    const { users, fileId, editor } = await fileWithPasses(t);
    const shellDoc = await read(t, editor, "shell");
    const shell = new ShellDoc(shellDoc);
    const pageId = shell.pages()[0]?.id as string;
    // The browser's page doc: a frame with a text in it.
    const pageYdoc = new Y.Doc();
    const pushed: Uint8Array[] = [];
    pageYdoc.on("update", (update: Uint8Array) => pushed.push(update));
    const page = new CanvasDoc(pageYdoc, { shell, pageId });
    const frame = page.createArtboard(pageId, { name: "Hero", styles: { width: 400, height: 300 } });
    page.createNode({ type: "text", name: "Title", text: "Hello sweep", styles: {} }, { parentId: frame });
    for (const update of pushed) await t.mutation(api.sync.push, { pass: editor, doc: pageId, data: buffer(update) });

    await t.mutation(internal.syncWork.sweep, {});
    const activity = await t.run((ctx) => ctx.db.query("fileActivity").first());
    expect(activity?.editors).toEqual({ [users["soren@straye.dev"].userId]: pushed.length });
    expect(activity?.autosaveAt).toBeGreaterThan(Date.now());
    expect((await t.run((ctx) => ctx.db.get(fileId)))?.lastEditedBy).toBe(users["soren@straye.dev"].userId);

    // Quiet long enough: the sweep publishes, and the job runs.
    vi.advanceTimersByTime(2_000);
    await t.mutation(internal.syncWork.sweep, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const rows = await t.run((ctx) => ctx.db.query("nodeIndex").collect());
    expect(rows.map((row) => [row.name, row.text, row.pageId]).sort()).toEqual(
      [
        ["Hero", "", pageId],
        ["Title", "Hello sweep", pageId],
      ].sort(),
    );
    // The jobs ran on fake time, past the pass: a fresh one, as the browser would fetch.
    const fresh = (await users["soren@straye.dev"].as.action(api.rooms.token, { fileId })).token;
    const published = new ShellDoc(await read(t, fresh, "shell"));
    expect(published.pageMeta(pageId)?.frames?.map((f) => f.name)).toEqual(["Hero"]);
    // Publishing again writes no index rows: nothing changed.
    const again = await t.action(internal.docWork.publish, { fileId, pageId });
    expect(again).toEqual({ published: true, indexWrites: 0 });
  });
});

describe("write volume", () => {
  it("counts each hour's updates and raises the alarm once when a limit is passed", async () => {
    const t = setup();
    vi.stubEnv("ALERT_UPDATES_PER_HOUR", "3");
    vi.stubEnv("ALERT_WEBHOOK_URL", "https://alerts.example/hook");
    const posted: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      posted.push(JSON.parse(String(init.body)).content);
      return new Response(null, { status: 204 });
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { editor } = await fileWithPasses(t);
    const local = new Y.Doc();
    for (let i = 0; i < 4; i += 1) {
      local.getMap("m").set(`k${i}`, i);
      await t.mutation(api.sync.push, {
        pass: editor,
        doc: "p",
        data: buffer(Y.encodeStateAsUpdate(local)),
      });
    }
    await t.mutation(internal.syncWork.sweep, {});
    await t.mutation(internal.syncWork.sweep, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [hour] = await t.query(internal.usage.recent, {});
    // The seeded shell's first page counts too.
    expect(hour).toMatchObject({ updates: 5, alerted: true });
    expect(errors).toHaveBeenCalledTimes(1);
    expect(posted).toEqual([expect.stringMatching(/over its hourly limit \(updates\)/)]);
    vi.unstubAllGlobals();
  });
});

describe("review fixes", () => {
  it("compacts a doc the sweep booked, whose head has no chunks yet, and server ops still load it", async () => {
    const t = setup();
    const { users, fileId, editor } = await fileWithPasses(t);
    // The sweep's first run starts from now; later ones go forward from there.
    await t.mutation(internal.syncWork.sweep, {});
    const local = new Y.Doc();
    for (let i = 0; i < 205; i += 1) {
      local.getMap("m").set(`k${i}`, i);
      await t.mutation(api.sync.push, {
        pass: editor,
        doc: "page1",
        data: buffer(Y.encodeStateAsUpdate(local, Y.encodeStateVector(new Y.Doc()))),
      });
    }
    vi.advanceTimersByTime(31_000);
    await t.mutation(internal.syncWork.sweep, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const fresh = (await users["soren@straye.dev"].as.action(api.rooms.token, { fileId })).token;
    expect((await t.query(api.sync.head, { pass: fresh, doc: "page1" })).gen).toBe(1);
    expect((await read(t, fresh, "page1")).getMap("m").size).toBe(205);
  });

  it("keeps sweeping forward when more rows than one page sit inside the overlap", async () => {
    const t = setup();
    const { fileId } = await fileWithPasses(t);
    await t.mutation(internal.syncWork.sweep, {});
    await t.run(async (ctx) => {
      for (let i = 0; i < 1_100; i += 1)
        await ctx.db.insert("docUpdates", { fileId, doc: "p", data: new ArrayBuffer(4), by: "system", quiet: true });
    });
    const counted = [];
    for (let i = 0; i < 4; i += 1) counted.push((await t.mutation(internal.syncWork.sweep, {})).updates);
    expect(counted.reduce((sum, n) => sum + n, 0)).toBe(1_100);
  });

  it("shows a pass for one file nobody from another file, whatever room token it brings", async () => {
    const t = setup();
    const { users, fileId: a, editor } = await fileWithPasses(t);
    const b = await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Other" });
    const passB = (await users["soren@straye.dev"].as.action(api.rooms.token, { fileId: b })).token;
    const joinedB = await t.mutation(api.live.heartbeat, { pass: passB, tab: "9", interval: 10_000 });
    await t.mutation(api.live.setState, { pass: passB, tab: "9", state: { user: {}, page: "secret" } });
    expect(await t.query(api.live.list, { pass: passB, roomToken: joinedB.roomToken })).toMatchObject({
      members: [expect.objectContaining({ key: expect.stringMatching(/\|9$/) })],
    });
    expect(a).not.toBe(b);
    expect((await t.query(api.live.list, { pass: editor, roomToken: joinedB.roomToken })).members).toEqual([]);
  });

  it("splits a big server update across calls under the argument limit, and it reads back whole", async () => {
    const t = setup();
    const { fileId, editor } = await fileWithPasses(t);
    const big = new Y.Doc();
    big.getText("t").insert(0, "z".repeat(9_000_000));
    const sizes: number[] = [];
    await t.run(async (ctx) => {
      const { appendUpdates } = await import("./lib/docLoad");
      const fake = {
        runMutation: async (_ref: unknown, args: { updates: { data: ArrayBuffer }[] }) => {
          sizes.push(args.updates.reduce((sum, u) => sum + u.data.byteLength, 0));
          return ctx.runMutation(internal.docStore.append, args as never);
        },
      };
      await appendUpdates(fake as never, fileId, [{ doc: "big", data: Y.encodeStateAsUpdate(big) }], {
        by: "system",
        quiet: true,
      });
    });
    expect(Math.max(...sizes)).toBeLessThanOrEqual(4_000_000);
    expect(sizes.length).toBeGreaterThan(2);
    expect((await read(t, editor, "big")).getText("t").length).toBe(9_000_000);
  });

  it("purges every row of a deleted file's docs, big ones included, a table at a time", async () => {
    const t = setup();
    const { users, fileId } = await fileWithPasses(t);
    await t.run(async (ctx) => {
      for (let i = 0; i < 12; i += 1) {
        await ctx.db.insert("docUpdates", { fileId, doc: "p", data: new ArrayBuffer(900_000), by: "system" });
        await ctx.db.insert("docChunks", { fileId, doc: "p", gen: 1, seq: i, data: new ArrayBuffer(900_000) });
      }
    });
    await users["soren@straye.dev"].as.mutation(api.files.remove, { fileIds: [fileId] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = await t.run(async (ctx) => ({
      updates: (await ctx.db.query("docUpdates").collect()).filter((row) => row.fileId === fileId).length,
      chunks: (await ctx.db.query("docChunks").collect()).filter((row) => row.fileId === fileId).length,
    }));
    expect(left).toEqual({ updates: 0, chunks: 0 });
  });
});
