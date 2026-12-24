import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { api } from "../../../convex/_generated/api";
import type { WireUpdate } from "../../../convex/lib/syncWire";
import {
  applyState,
  ConvexDocConnection,
  type DocState,
  fetchDocState,
  fingerprint,
  type KeptCopy,
  type KeptState,
  type SyncClient,
} from "./convex-connect";

// ConvexDocConnection against an in-memory Convex: one doc's updates in a list, queries answered from it, and
// watched queries told whenever a push lands. What matters: two browsers converge, local edits are batched, IndexedDB's
// copy isn't uploaded again, offline edits are, and refusals and failures are handled as the editor expects.

function fakeConvex(options: { writable?: boolean; pageLimit?: number } = {}) {
  const rows: (WireUpdate & { doc: string })[] = [];
  const watchers = new Set<() => void>();
  let clock = 1_000;
  let failPushes = 0;
  let refuseAll: string | null = null;
  const pushes: number[] = [];
  /** The doc's snapshot as compaction left it (gen 0: none), and the newest update folded into it. */
  const head = {
    gen: 0,
    upTo: 0,
    snapshot: null as Uint8Array | null,
    folded: null as { id: string; t: number }[] | null,
  };
  /** The `have` each open came with, and whether it was answered with a snapshot. */
  const opens: { have: number | undefined; whole: boolean }[] = [];
  /** Part indexes whose next push fails once. */
  const failParts = new Set<number>();
  let watches = 0;
  let queries = 0;
  let failQueries = false;
  const client: SyncClient = {
    async query<T>(query: unknown, args: Record<string, unknown>): Promise<T> {
      if (refuseAll) throw new Error(refuseAll);
      queries += 1;
      if (failQueries) throw new Error("network");
      const name = getFunctionName(query as never);
      if (name === "sync:open") {
        const have = args.have as number | undefined;
        const resumed = have !== undefined && have >= head.upTo;
        opens.push({ have, whole: !resumed });
        const after = resumed ? Math.max(head.upTo, have - 5_000) : head.upTo;
        return {
          gen: head.gen,
          upTo: head.upTo,
          resumed,
          snapshot: resumed
            ? null
            : {
                rows: head.snapshot ? [head.snapshot.slice().buffer] : [],
                count: head.snapshot ? 1 : 0,
                packed: false,
              },
          updates: rows.filter((row) => row.doc === args.doc && row.t > after).sort((a, b) => a.t - b.t),
          more: false,
        } as T;
      }
      if (name === "sync:head")
        return { gen: head.gen, chunks: head.snapshot ? 1 : 0, upTo: head.upTo, bytes: 0, writable: true } as T;
      if (name === "sync:chunk") return (head.snapshot ? head.snapshot.slice().buffer : null) as T;
      if (name === "sync:updates") {
        const after = args.after as number;
        const all = rows.filter((row) => row.doc === args.doc && row.t > after).sort((a, b) => a.t - b.t);
        const limit = options.pageLimit ?? Number.POSITIVE_INFINITY;
        const updates = args.newest ? all.slice(Math.max(0, all.length - limit)) : all.slice(0, limit);
        return {
          updates,
          more: all.length > updates.length,
          gen: head.gen,
          upTo: head.upTo,
          ...(head.folded ? { folded: head.folded.filter((row) => row.t > after).map((row) => row.id) } : {}),
        } as T;
      }
      throw new Error("unexpected query");
    },
    async mutation<T>(_mutation: unknown, args: Record<string, unknown>): Promise<T> {
      if (failPushes > 0) {
        failPushes -= 1;
        throw new Error("network");
      }
      if (options.writable === false) return { ok: false, refused: "You can view this file but not change it." } as T;
      const part = args.part as WireUpdate["part"];
      if (part && failParts.has(part.index)) {
        failParts.delete(part.index);
        throw new Error("network");
      }
      clock += 1;
      pushes.push((args.data as ArrayBuffer).byteLength);
      rows.push({
        id: `u${clock}`,
        t: clock,
        data: args.data as ArrayBuffer,
        doc: args.doc as string,
        ...(part ? { part } : {}),
      });
      queueMicrotask(() => {
        for (const watcher of [...watchers]) watcher();
      });
      return { ok: true, t: clock } as T;
    },
    watchQuery<T>(query: unknown, args: Record<string, unknown>) {
      watches += 1;
      let callback: (() => void) | null = null;
      let result: T | undefined;
      let failure: unknown = null;
      // As Convex does: a failed query's error is thrown from localQueryResult, never left unhandled.
      const refresh = () => {
        void client.query<T>(query, args).then(
          (next) => {
            result = next;
            failure = null;
            callback?.();
          },
          (error: unknown) => {
            failure = error;
            callback?.();
          },
        );
      };
      refresh();
      return {
        onUpdate(next: () => void) {
          callback = next;
          watchers.add(refresh);
          return () => {
            callback = null;
            watchers.delete(refresh);
          };
        },
        localQueryResult: () => {
          if (failure) throw failure;
          return result;
        },
      };
    },
    connectionState: () => ({ isWebSocketConnected: true }),
  };
  return {
    client,
    rows,
    pushes,
    failNextPushes: (count: number) => {
      failPushes = count;
    },
    refuse: (message: string | null) => {
      refuseAll = message;
    },
    head,
    opens,
    failParts,
    watches: () => watches,
    queries: () => queries,
    failQueries: (fail: boolean) => {
      failQueries = fail;
    },
    /** Folds every row up to `upTo` into a snapshot and deletes them, as compaction does. */
    compact(upTo: number, listed = false) {
      const doc = new Y.Doc();
      if (head.snapshot) Y.applyUpdate(doc, head.snapshot);
      for (const row of rows.filter((r) => r.t <= upTo && !r.part)) Y.applyUpdate(doc, new Uint8Array(row.data));
      head.snapshot = Y.encodeStateAsUpdate(doc);
      head.folded = listed ? rows.filter((r) => r.t <= upTo).map(({ id, t }) => ({ id, t })) : null;
      head.gen += 1;
      head.upTo = upTo;
      for (let i = rows.length - 1; i >= 0; i -= 1) if ((rows[i] as { t: number }).t <= upTo) rows.splice(i, 1);
    },
    /** Adds a row as another browser would, telling the watchers. */
    add(data: Uint8Array, part?: WireUpdate["part"], t?: number) {
      clock = Math.max(clock, t ?? clock) + 1;
      rows.push({ id: `x${clock}`, t: t ?? clock, data: data.slice().buffer, doc: "p1", ...(part ? { part } : {}) });
      for (const watcher of [...watchers]) watcher();
    },
  };
}

const pass = async () => ({ token: "t" });
/** Moves fake time on, letting every promise chain that follows run to its end. */
const settle = async (ms = 0) => {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("ConvexDocConnection", () => {
  it("keeps two browsers' docs in step, batching each one's edits into one save", async () => {
    const convex = fakeConvex();
    const a = new Y.Doc();
    const b = new Y.Doc();
    const refused = vi.fn();
    const one = new ConvexDocConnection(convex.client, a, { doc: "p1", pass, refused, saveEvery: () => 1_000 });
    const two = new ConvexDocConnection(convex.client, b, { doc: "p1", pass, refused, saveEvery: () => 1_000 });
    await settle(10);
    expect(one.synced && two.synced).toBe(true);
    expect(one.status).toBe("connected");

    a.getMap("nodes").set("x", 1);
    a.getMap("nodes").set("y", 2);
    expect(one.unsent).toBe(true);
    await settle(999);
    expect(convex.pushes).toHaveLength(0);
    await settle(10);
    // Two edits, one save.
    expect(convex.pushes).toHaveLength(1);
    expect(one.unsent).toBe(false);
    await settle(10);
    expect(b.getMap("nodes").toJSON()).toEqual({ x: 1, y: 2 });

    b.getMap("nodes").set("z", 3);
    await settle(1_100);
    expect(a.getMap("nodes").toJSON()).toEqual({ x: 1, y: 2, z: 3 });
    expect(refused).not.toHaveBeenCalled();
    one.destroy();
    two.destroy();
  });

  it("sends what IndexedDB held that Convex lacks once, and never uploads state it was given", async () => {
    const convex = fakeConvex();
    // Convex already has "shared"; this browser's IndexedDB has that plus an offline edit.
    const server = new Y.Doc();
    server.getMap("nodes").set("shared", true);
    await convex.client.mutation(api.sync.push, {
      doc: "p1",
      data: Y.encodeStateAsUpdate(server).slice().buffer,
    });
    convex.pushes.length = 0;
    const local = new Y.Doc();
    Y.applyUpdate(local, Y.encodeStateAsUpdate(server), "indexeddb");
    const offline = new Y.Doc();
    Y.applyUpdate(offline, Y.encodeStateAsUpdate(server));
    offline.getMap("nodes").set("offline", true);
    Y.applyUpdate(local, Y.encodeStateAsUpdate(offline, Y.encodeStateVector(server)), "indexeddb");

    const connection = new ConvexDocConnection(convex.client, local, { doc: "p1", pass, refused: vi.fn() });
    await settle(50);
    expect(convex.pushes).toHaveLength(1);
    const reread = new Y.Doc();
    for (const row of convex.rows) Y.applyUpdate(reread, new Uint8Array(row.data));
    expect(reread.getMap("nodes").toJSON()).toEqual({ shared: true, offline: true });
    // Only the offline edit went up, not the whole stored doc.
    expect(convex.pushes[0]).toBeLessThan(Y.encodeStateAsUpdate(local).byteLength);
    connection.destroy();
  });

  it("hands a viewer's refused change to the editor to roll back", async () => {
    const convex = fakeConvex({ writable: false });
    const doc = new Y.Doc();
    const refused = vi.fn();
    const connection = new ConvexDocConnection(convex.client, doc, { doc: "p1", pass, refused, saveEvery: () => 0 });
    await settle(10);
    doc.getMap("nodes").set("x", 1);
    await settle(10);
    expect(refused).toHaveBeenCalledWith(expect.stringMatching(/view this file/));
    connection.destroy();
  });

  it("keeps a failed save and tries it again", async () => {
    const convex = fakeConvex();
    const doc = new Y.Doc();
    const connection = new ConvexDocConnection(convex.client, doc, {
      doc: "p1",
      pass,
      refused: vi.fn(),
      saveEvery: () => 0,
    });
    await settle(10);
    convex.failNextPushes(2);
    doc.getMap("nodes").set("x", 1);
    await settle(10);
    expect(convex.rows).toHaveLength(0);
    expect(connection.unsent).toBe(true);
    await settle(2_000);
    expect(convex.rows).toHaveLength(1);
    expect(connection.unsent).toBe(false);
    connection.destroy();
  });

  it("stops for good when the person lost access", async () => {
    const convex = fakeConvex();
    convex.refuse('{"code":"not_allowed","message":"This file isn\'t shared by link any more."}');
    const connection = new ConvexDocConnection(convex.client, new Y.Doc(), { doc: "p1", pass, refused: vi.fn() });
    await settle(2_000);
    expect(connection.refused).toBe("This file isn't shared by link any more.");
    expect(connection.status).toBe("offline");
    connection.destroy();
  });

  it("loads again from a new snapshot when a compaction folded updates it never saw", async () => {
    const convex = fakeConvex();
    const doc = new Y.Doc();
    const connection = new ConvexDocConnection(convex.client, doc, { doc: "p1", pass, refused: vi.fn() });
    await settle(10);
    // Another browser's edit lands and is compacted away before this one sees it (it was offline, say).
    const other = new Y.Doc();
    other.getMap("nodes").set("folded", true);
    convex.rows.push({ id: "z1", t: 9_000, data: Y.encodeStateAsUpdate(other).slice().buffer, doc: "p1" });
    convex.compact(9_000);
    convex.add(new Uint8Array([0, 0]));
    await settle(10);
    expect(doc.getMap("nodes").get("folded")).toBe(true);
    connection.destroy();
  });

  it("doesn't make the same subscription again when its overlap is full of rows it has seen", async () => {
    const convex = fakeConvex();
    const source = new Y.Doc();
    source.on("update", (update: Uint8Array) => convex.add(update, undefined, 2_000));
    for (let i = 0; i < 80; i += 1) source.getMap("m").set(`k${i}`, i);
    const doc = new Y.Doc();
    const connection = new ConvexDocConnection(convex.client, doc, { doc: "p1", pass, refused: vi.fn() });
    await settle(10);
    const before = convex.watches();
    convex.add(new Uint8Array([0, 0]), undefined, 2_000);
    await settle(10);
    convex.add(new Uint8Array([0, 0]), undefined, 2_000);
    await settle(10);
    expect(convex.watches() - before).toBeLessThanOrEqual(1);
    expect(doc.getMap("m").size).toBe(80);
    connection.destroy();
  });

  it("holds the parts of a big update across deliveries until it is whole", async () => {
    const convex = fakeConvex();
    const doc = new Y.Doc();
    const connection = new ConvexDocConnection(convex.client, doc, { doc: "p1", pass, refused: vi.fn() });
    await settle(10);
    const source = new Y.Doc();
    source.getText("t").insert(0, "parted");
    const whole = Y.encodeStateAsUpdate(source);
    const half = Math.ceil(whole.byteLength / 2);
    convex.add(whole.slice(0, half), { group: "g", index: 0, count: 2 });
    await settle(10);
    // Something else arrives meanwhile and the subscription moves on.
    for (let i = 0; i < 70; i += 1) convex.add(new Uint8Array([0, 0]));
    await settle(10);
    convex.add(whole.slice(half), { group: "g", index: 1, count: 2 });
    await settle(10);
    expect(doc.getText("t").toString()).toBe("parted");
    connection.destroy();
  });

  it("resumes a big save from the part that failed, keeping its group", async () => {
    const convex = fakeConvex();
    const doc = new Y.Doc();
    const connection = new ConvexDocConnection(convex.client, doc, {
      doc: "p1",
      pass,
      refused: vi.fn(),
      saveEvery: () => 0,
    });
    await settle(10);
    convex.failParts.add(1);
    doc.getText("t").insert(0, "y".repeat(2_000_000));
    await settle(10);
    await settle(2_000);
    const groups = new Set(convex.rows.flatMap((row) => (row.part ? [row.part.group] : [])));
    expect(groups.size).toBe(1);
    const reread = new Y.Doc();
    const parts = convex.rows.filter((row) => row.part).sort((a, b) => (a.part?.index ?? 0) - (b.part?.index ?? 0));
    const joined = new Uint8Array(parts.reduce((sum, row) => sum + row.data.byteLength, 0));
    let offset = 0;
    for (const row of parts) {
      joined.set(new Uint8Array(row.data), offset);
      offset += row.data.byteLength;
    }
    Y.applyUpdate(reread, joined);
    expect(reread.getText("t").length).toBe(2_000_000);
    expect(connection.unsent).toBe(false);
    connection.destroy();
  });

  it("uploads nothing on reopening a doc whose history has deletions Convex already holds", async () => {
    const convex = fakeConvex();
    const source = new Y.Doc();
    source.getMap("m").set("a", 1);
    source.getMap("m").delete("a");
    convex.add(Y.encodeStateAsUpdate(source));
    convex.pushes.length = 0;
    for (let open = 0; open < 3; open += 1) {
      const local = new Y.Doc();
      Y.applyUpdate(local, Y.encodeStateAsUpdate(source), "indexeddb");
      const connection = new ConvexDocConnection(convex.client, local, { doc: "p1", pass, refused: vi.fn() });
      await settle(50);
      connection.destroy();
    }
    expect(convex.pushes).toEqual([]);
  });

  it("still gets a late commit inside the overlap after working through a backlog", async () => {
    const convex = fakeConvex();
    const source = new Y.Doc();
    source.on("update", (update: Uint8Array) => convex.add(update));
    for (let i = 0; i < 90; i += 1) source.getMap("m").set(`k${i}`, i);
    const doc = new Y.Doc();
    const connection = new ConvexDocConnection(convex.client, doc, { doc: "p1", pass, refused: vi.fn() });
    await settle(10);
    for (let i = 90; i < 160; i += 1) source.getMap("m").set(`k${i}`, i);
    await settle(10);
    const newest = Math.max(...convex.rows.map((row) => row.t));
    // A transaction that committed late: created just behind the newest row this browser has seen.
    const late = new Y.Doc();
    late.getMap("late").set("x", 1);
    convex.add(Y.encodeStateAsUpdate(late), undefined, newest - 100);
    await settle(10);
    expect(doc.getMap("late").get("x")).toBe(1);
    expect(doc.getMap("m").size).toBe(160);
    connection.destroy();
  });

  it("reloads when a compaction folds a late row it missed, even one behind its cursor", async () => {
    const convex = fakeConvex();
    const doc = new Y.Doc();
    const connection = new ConvexDocConnection(convex.client, doc, { doc: "p1", pass, refused: vi.fn() });
    await settle(10);
    convex.add(new Uint8Array([0, 0]));
    await settle(10);
    const cursor = Math.max(...convex.rows.map((row) => row.t));
    // A late row lands and is folded before any subscription result showed it.
    const late = new Y.Doc();
    late.getMap("late").set("y", 2);
    convex.rows.push({ id: "late", t: cursor - 50, data: Y.encodeStateAsUpdate(late).slice().buffer, doc: "p1" });
    convex.compact(cursor);
    convex.add(new Uint8Array([0, 0]));
    await settle(10);
    expect(doc.getMap("late").get("y")).toBe(2);
    connection.destroy();
  });

  it("finds a late commit older than the newest page of a busy window", async () => {
    const convex = fakeConvex({ pageLimit: 50 });
    const doc = new Y.Doc();
    const connection = new ConvexDocConnection(convex.client, doc, { doc: "p1", pass, refused: vi.fn() });
    await settle(10);
    const source = new Y.Doc();
    source.on("update", (update: Uint8Array) => convex.add(update));
    for (let i = 0; i < 120; i += 1) source.getMap("m").set(`k${i}`, i);
    await settle(10);
    expect(doc.getMap("m").size).toBe(120);
    // Late, and older than the newest 50 rows: the subscription's result doesn't change for it.
    const late = new Y.Doc();
    late.getMap("late").set("z", 3);
    const oldestShown = Math.max(...convex.rows.map((row) => row.t)) - 60;
    convex.rows.push({ id: "late", t: oldestShown, data: Y.encodeStateAsUpdate(late).slice().buffer, doc: "p1" });
    await settle(5_100);
    expect(doc.getMap("late").get("z")).toBe(3);
    connection.destroy();
  });

  it("sends an edit made behind a save still under way, even when the person leaves before it lands", async () => {
    const convex = fakeConvex();
    let land = () => {};
    let calls = 0;
    const slow: SyncClient = {
      ...convex.client,
      mutation: async <T>(mutation: unknown, args: Record<string, unknown>) => {
        calls += 1;
        if (calls === 1)
          await new Promise<void>((resolve) => {
            land = resolve;
          });
        return convex.client.mutation<T>(mutation, args);
      },
    };
    const doc = new Y.Doc();
    const connection = new ConvexDocConnection(slow, doc, { doc: "p1", pass, refused: vi.fn(), saveEvery: () => 100 });
    await settle(10);
    doc.getMap("m").set("first", 1);
    await settle(150);
    // The first save is still on its way when the second edit is made and the file is left.
    doc.getMap("m").set("second", 2);
    connection.destroy();
    // And the network fails once on top.
    land();
    convex.failNextPushes(1);
    await settle(20_000);
    const saved = new Y.Doc();
    for (const row of convex.rows) Y.applyUpdate(saved, new Uint8Array(row.data));
    expect(saved.getMap("m").toJSON()).toEqual({ first: 1, second: 2 });
  });

  it("stops every retry once destroyed", async () => {
    const convex = fakeConvex({ pageLimit: 5 });
    const source = new Y.Doc();
    source.on("update", (update: Uint8Array) => convex.add(update));
    for (let i = 0; i < 20; i += 1) source.getMap("m").set(`k${i}`, i);
    const connection = new ConvexDocConnection(convex.client, new Y.Doc(), { doc: "p1", pass, refused: vi.fn() });
    await settle(10);
    convex.failQueries(true);
    for (let i = 20; i < 40; i += 1) source.getMap("m").set(`k${i}`, i);
    await settle(10);
    connection.destroy();
    const after = convex.queries();
    await settle(60_000);
    expect(convex.queries()).toBe(after);
  });
});

describe("ConvexDocConnection with an IndexedDB copy", () => {
  /** Convex holding `nodes.shared`, and a stored copy with that plus an edit made offline. */
  async function setup() {
    const convex = fakeConvex();
    const server = new Y.Doc();
    server.getMap("nodes").set("shared", true);
    await convex.client.mutation(api.sync.push, { doc: "p1", data: Y.encodeStateAsUpdate(server).slice().buffer });
    convex.pushes.length = 0;
    const stored = new Y.Doc();
    Y.applyUpdate(stored, Y.encodeStateAsUpdate(server));
    stored.getMap("nodes").set("offline", true);
    let loaded = () => {};
    const local = new Promise<void>((resolve) => {
      loaded = resolve;
    });
    const doc = new Y.Doc();
    /** IndexedDB's copy arriving, as y-indexeddb applies it: not a local edit. */
    const arrive = () => {
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(stored), "indexeddb");
      loaded();
    };
    const reread = () => {
      const copy = new Y.Doc();
      if (convex.head.snapshot) Y.applyUpdate(copy, convex.head.snapshot);
      for (const row of convex.rows) Y.applyUpdate(copy, new Uint8Array(row.data));
      return copy.getMap("nodes").toJSON();
    };
    return { convex, doc, local, arrive, reread, stored };
  }

  it("loads from Convex first without waiting, then sends the offline edits once the local copy arrives", async () => {
    const { convex, doc, local, arrive, reread, stored } = await setup();
    const connection = new ConvexDocConnection(convex.client, doc, {
      doc: "p1",
      pass,
      refused: vi.fn(),
      local,
      saveEvery: () => 100,
    });
    await settle(10);
    // Convex's copy shows while IndexedDB is still reading, and nothing has been sent.
    expect(connection.synced).toBe(true);
    expect(doc.getMap("nodes").toJSON()).toEqual({ shared: true });
    expect(convex.pushes).toHaveLength(0);

    // Meanwhile another browser edits, and so does this tab (saved as usual).
    const other = new Y.Doc();
    other.getMap("nodes").set("remote", true);
    convex.add(Y.encodeStateAsUpdate(other));
    doc.getMap("nodes").set("typed", true);
    await settle(200);
    expect(convex.pushes).toHaveLength(1);

    arrive();
    await settle(10);
    expect(convex.pushes).toHaveLength(2);
    expect(reread()).toEqual({ shared: true, remote: true, typed: true, offline: true });
    // Only the offline edit went up: not Convex's state, the other browser's edit or this tab's own save again.
    expect(convex.pushes[1]).toBeLessThan(Y.encodeStateAsUpdate(stored).byteLength);
    await settle(5_000);
    expect(convex.pushes).toHaveLength(2);
    connection.destroy();
  });

  it("shows the local copy first when IndexedDB answers before Convex, then sends its offline edits", async () => {
    const { convex, doc, local, arrive, reread } = await setup();
    const slowPass = () => new Promise<{ token: string }>((resolve) => setTimeout(() => resolve({ token: "t" }), 500));
    const connection = new ConvexDocConnection(convex.client, doc, {
      doc: "p1",
      pass: slowPass,
      refused: vi.fn(),
      local,
    });
    arrive();
    await settle(10);
    expect(connection.synced).toBe(false);
    expect(doc.getMap("nodes").toJSON()).toEqual({ shared: true, offline: true });
    expect(convex.pushes).toHaveLength(0);

    await settle(600);
    expect(connection.synced).toBe(true);
    expect(convex.pushes).toHaveLength(1);
    expect(reread()).toEqual({ shared: true, offline: true });
    await settle(5_000);
    expect(convex.pushes).toHaveLength(1);
    connection.destroy();
  });

  it("sends the offline edits only once, even when the doc is read again from a new snapshot", async () => {
    const { convex, doc, local, arrive, reread } = await setup();
    const connection = new ConvexDocConnection(convex.client, doc, { doc: "p1", pass, refused: vi.fn(), local });
    await settle(10);
    arrive();
    await settle(10);
    expect(convex.pushes).toHaveLength(1);
    // A compaction folds everything into a new snapshot and a row lands after it: the connection reads it again.
    convex.compact(Math.max(...convex.rows.map((row) => row.t)));
    const other = new Y.Doc();
    other.getMap("nodes").set("late", true);
    convex.add(Y.encodeStateAsUpdate(other));
    await settle(5_000);
    expect(doc.getMap("nodes").toJSON()).toEqual({ shared: true, offline: true, late: true });
    expect(reread()).toEqual({ shared: true, offline: true, late: true });
    expect(convex.pushes).toHaveLength(1);
    connection.destroy();
  });

  it("works when the local copy never arrives, sending only what is typed here", async () => {
    const { convex, doc } = await setup();
    const never = new Promise<void>(() => {});
    const connection = new ConvexDocConnection(convex.client, doc, { doc: "p1", pass, refused: vi.fn(), local: never });
    await settle(10);
    expect(connection.synced).toBe(true);
    expect(doc.getMap("nodes").toJSON()).toEqual({ shared: true });
    doc.getMap("nodes").set("typed", true);
    await settle(2_000);
    expect(convex.pushes).toHaveLength(1);
    connection.destroy();
  });

  it("puts Convex's copy straight in when nothing was stored here, and still sends what is typed meanwhile", async () => {
    const { convex, doc, reread } = await setup();
    const slowPass = () => new Promise<{ token: string }>((resolve) => setTimeout(() => resolve({ token: "t" }), 500));
    const connection = new ConvexDocConnection(convex.client, doc, {
      doc: "p1",
      pass: slowPass,
      refused: vi.fn(),
      local: Promise.resolve(),
      saveEvery: () => 100,
    });
    await settle(10);
    // The page shows from its fetched state (paged-room.ts seed), and this tab edits it before the connection is up.
    applyState(doc, [new Uint8Array(convex.rows[0]?.data as ArrayBuffer)], Symbol("seed"));
    doc.getMap("nodes").set("typed", true);
    await settle(1_000);
    expect(connection.synced).toBe(true);
    expect(connection.unsent).toBe(false);
    expect(doc.getMap("nodes").toJSON()).toEqual({ shared: true, typed: true });
    expect(reread()).toEqual({ shared: true, typed: true });
    expect(convex.pushes).toHaveLength(1);
    // And it goes on hearing of other browsers' edits.
    const other = new Y.Doc();
    other.getMap("nodes").set("remote", true);
    convex.add(Y.encodeStateAsUpdate(other));
    await settle(10);
    expect(doc.getMap("nodes").toJSON()).toEqual({ shared: true, typed: true, remote: true });
    connection.destroy();
  });

  it("reads a page once when it is fetched to show and connected at the same time", async () => {
    const { convex, doc } = await setup();
    const before = convex.queries();
    const state = fetchDocState(convex.client, pass, "p1");
    const connection = new ConvexDocConnection(convex.client, doc, { doc: "p1", pass, refused: vi.fn() });
    await settle(10);
    // One read between them, and the connection's subscription.
    expect(convex.queries() - before).toBe(2);
    const fetched = new Y.Doc();
    applyState(fetched, (await state) as DocState);
    expect(fetched.getMap("nodes").toJSON()).toEqual({ shared: true });
    expect(doc.getMap("nodes").toJSON()).toEqual({ shared: true });
    connection.destroy();
  });
});

describe("ConvexDocConnection opening a doc this browser kept", () => {
  const edit = (key: string, value: unknown = true) => {
    const doc = new Y.Doc();
    doc.getMap("nodes").set(key, value);
    return Y.encodeStateAsUpdate(doc);
  };

  /** Convex holding a compacted doc, and this browser's copy of it, as it was left with everything settled. */
  async function setup(cursor: number | null = 2_000, options: Parameters<typeof fakeConvex>[0] = {}) {
    const convex = fakeConvex(options);
    const server = new Y.Doc();
    server.getMap("nodes").set("a", 1);
    server.getMap("nodes").set("b", 2);
    convex.add(Y.encodeStateAsUpdate(server), undefined, 2_000);
    convex.compact(2_000);
    const stored = new Y.Doc();
    Y.applyUpdate(stored, Y.encodeStateAsUpdate(server));
    const doc = new Y.Doc();
    const record: { kept: KeptState | null } = {
      kept: cursor === null ? null : { cursor, state: fingerprint(stored) },
    };
    const kept: KeptCopy = {
      read: async () => record.kept,
      write: async (state) => {
        record.kept = state;
      },
    };
    const refused = vi.fn();
    const open = (copy: Y.Doc | null = stored, after: Promise<void> = Promise.resolve()) => {
      const local = after.then(() => {
        if (copy) Y.applyUpdate(doc, Y.encodeStateAsUpdate(copy), "indexeddb");
      });
      return new ConvexDocConnection(convex.client, doc, { doc: "p1", pass, refused, local, kept });
    };
    const saved = () => {
      const copy = new Y.Doc();
      if (convex.head.snapshot) Y.applyUpdate(copy, convex.head.snapshot);
      for (const row of convex.rows) Y.applyUpdate(copy, new Uint8Array(row.data));
      return copy.getMap("nodes").toJSON();
    };
    return { convex, stored, doc, record, refused, open, saved };
  }

  it("asks only for what came since, and never for the snapshot", async () => {
    const { convex, doc, record, open } = await setup();
    convex.add(edit("since"), undefined, 9_000);
    const connection = open();
    await settle(10);
    expect(convex.opens).toEqual([{ have: 2_000, whole: false }]);
    expect(connection.synced).toBe(true);
    expect(doc.getMap("nodes").toJSON()).toEqual({ a: 1, b: 2, since: true });
    expect(convex.pushes).toHaveLength(0);
    // Once nothing has moved for a while it is good up to the newest update.
    expect(record.kept?.cursor).toBe(2_000);
    await settle(7_000);
    expect(record.kept).toEqual({ cursor: 9_000, state: fingerprint(doc) });
    connection.destroy();
  });

  it("never takes others' saved edits for its own, which would refuse a viewer the file", async () => {
    const { convex, stored, doc, record, refused, open } = await setup(2_000, { writable: false });
    // Edits by two people after the last compaction, seen here before the copy settled on the newest.
    for (const [key, t] of [
      ["early", 9_000],
      ["late", 30_000],
    ] as const) {
      const update = edit(key);
      convex.add(update, undefined, t);
      Y.applyUpdate(stored, update);
    }
    record.kept = { cursor: 30_000, state: fingerprint(stored) };
    const connection = open();
    await settle(3_000);
    expect(convex.opens).toEqual([{ have: 30_000, whole: false }]);
    expect(refused).not.toHaveBeenCalled();
    expect(doc.getMap("nodes").toJSON()).toEqual({ a: 1, b: 2, early: true, late: true });
    connection.destroy();
  });

  it("reads the whole doc when the snapshot has folded updates it never saw", async () => {
    const { convex, doc, open } = await setup(1_500);
    const connection = open();
    await settle(10);
    expect(convex.opens).toEqual([{ have: 1_500, whole: true }]);
    expect(doc.getMap("nodes").toJSON()).toEqual({ a: 1, b: 2 });
    connection.destroy();
  });

  it("reads the whole doc when IndexedDB doesn't hold what was settled", async () => {
    const { convex, doc, open } = await setup();
    const connection = open(null);
    await settle(10);
    expect(convex.opens.map((read) => read.whole)).toEqual([false, true]);
    expect(doc.getMap("nodes").toJSON()).toEqual({ a: 1, b: 2 });
    connection.destroy();
  });

  it("finds and sends edits made to the copy since it settled, deletions alone included", async () => {
    for (const change of ["add", "delete"] as const) {
      const { convex, stored, open, saved } = await setup();
      if (change === "add") stored.getMap("nodes").set("offline", true);
      else stored.getMap("nodes").delete("a");
      const connection = open();
      await settle(2_000);
      expect(convex.opens.map((read) => read.whole)).toEqual([false, true]);
      expect(saved()).toEqual(change === "add" ? { a: 1, b: 2, offline: true } : { b: 2 });
      connection.destroy();
    }
  });

  it("finds an edit the copy holds back for a layer it never stored", async () => {
    const { convex, stored, open, saved, record } = await setup();
    // A colleague's layer arrived, wasn't stored, and was then edited here offline.
    const theirs = new Y.Doc();
    theirs.getMap("nodes").set("layer", new Y.Map([["x", 0]]));
    convex.add(Y.encodeStateAsUpdate(theirs), undefined, 9_000);
    const here = new Y.Doc();
    Y.applyUpdate(here, Y.encodeStateAsUpdate(theirs));
    const before = Y.encodeStateVector(here);
    (here.getMap("nodes").get("layer") as Y.Map<number>).set("x", 500);
    Y.applyUpdate(stored, Y.encodeStateAsUpdate(here, before));
    expect(fingerprint(stored)).toBe(record.kept?.state);
    const connection = open();
    await settle(3_000);
    expect(saved()).toEqual({ a: 1, b: 2, layer: { x: 500 } });
    connection.destroy();
  });

  it("finds a deletion that is all the copy holds, the page it was made on never having been stored", async () => {
    const { convex, stored, open, saved } = await setup(null);
    const here = new Y.Doc();
    Y.applyUpdate(here, Y.encodeStateAsUpdate(stored));
    const before = Y.encodeStateVector(here);
    here.getMap("nodes").delete("a");
    const only = new Y.Doc();
    Y.applyUpdate(only, Y.encodeStateAsUpdate(here, before));
    expect(only.store.clients.size).toBe(0);
    const connection = open(only);
    await settle(3_000);
    expect(convex.pushes).toHaveLength(1);
    expect(saved()).toEqual({ b: 2 });
    connection.destroy();
  });

  it("doesn't vouch for a copy IndexedDB has mixed another tab's edits into", async () => {
    const { convex, doc, record, open } = await setup();
    const connection = open();
    await settle(10);
    // As y-indexeddb does when it trims its store: what the other tab stored and never sent comes in here.
    Y.applyUpdate(doc, edit("onlyInTheOtherTab"), "indexeddb");
    convex.add(edit("live"), undefined, 9_000);
    await settle(10_000);
    expect(record.kept?.cursor).toBe(2_000);
    connection.destroy();
  });

  it("isn't remembered as settled while a reload it needs hasn't got through", async () => {
    const { convex, doc, record, open } = await setup(2_000, { pageLimit: 70 });
    const connection = open();
    await settle(10);
    // Back after a while: more rows than one answer holds, so the subscription moves on past the oldest, whose own read
    // fails, and a compaction then takes them.
    for (let i = 0; i < 79; i += 1)
      convex.rows.push({
        id: `r${i}`,
        t: i < 10 ? 9_000 + i : 20_000 + i,
        data: edit(`k${i}`).slice().buffer,
        doc: "p1",
      });
    const query = convex.client.query.bind(convex.client);
    let down = true;
    convex.client.query = async <T>(name: unknown, args: Record<string, unknown>) => {
      const read = getFunctionName(name as never);
      if (down && (read === "sync:open" || (!args.newest && convex.head.gen === 1))) throw new Error("network");
      return query<T>(name, args);
    };
    convex.add(edit("k80"), undefined, 20_080);
    await settle(10);
    convex.compact(20_079, true);
    convex.add(edit("k81"), undefined, 30_000);
    await settle(7_000);
    // Edits still arrive while the doc waits to be read again, and nothing moves for a while after this one.
    convex.add(edit("k82"), undefined, 40_000);
    await settle(20_000);
    expect(record.kept?.cursor).toBe(2_000);
    down = false;
    await settle(10_000);
    expect(Object.keys(doc.getMap("nodes").toJSON())).toHaveLength(84);
    expect(record.kept).toEqual({ cursor: 40_000, state: fingerprint(doc) });
    connection.destroy();
  });

  it("isn't remembered as settled while an edit made here is unsent", async () => {
    const { convex, doc, record, open } = await setup();
    const connection = open();
    await settle(10);
    convex.failNextPushes(1_000);
    doc.getMap("nodes").set("typed", true);
    await settle(60_000);
    expect(record.kept?.cursor).toBe(2_000);
    expect(record.kept?.state).not.toBe(fingerprint(doc));
    connection.destroy();
  });

  it("is remembered when IndexedDB finishes after Convex has answered", async () => {
    const { record, open } = await setup(null);
    const connection = open(undefined, new Promise((resolve) => setTimeout(resolve, 400)));
    await settle(500);
    expect(record.kept).toBeNull();
    await settle(7_000);
    expect(record.kept?.cursor).toBe(2_000);
    connection.destroy();
  });

  it("goes on without reading the doc again when a compaction folded only updates it had seen", async () => {
    const { convex, doc, open } = await setup();
    const connection = open();
    await settle(10);
    convex.add(edit("live"), undefined, 9_000);
    await settle(10);
    convex.compact(9_000, true);
    convex.add(edit("after"), undefined, 9_500);
    await settle(10);
    expect(convex.opens).toHaveLength(1);
    expect(doc.getMap("nodes").toJSON()).toEqual({ a: 1, b: 2, live: true, after: true });
    // One it never saw sends it back to the snapshot.
    convex.rows.push({ id: "missed", t: 9_600, data: edit("missed").slice().buffer, doc: "p1" });
    convex.compact(9_600, true);
    convex.add(new Uint8Array([0, 0]), undefined, 9_700);
    await settle(10);
    expect(convex.opens).toHaveLength(2);
    expect(doc.getMap("nodes").get("missed")).toBe(true);
    connection.destroy();
  });

  it("reads the doc again after two compactions, since the last lists only its own", async () => {
    const { convex, doc, open } = await setup();
    const connection = open();
    await settle(10);
    convex.rows.push({ id: "missed", t: 8_000, data: edit("missed").slice().buffer, doc: "p1" });
    convex.compact(8_000, true);
    convex.compact(8_500, true);
    convex.add(edit("after"), undefined, 9_000);
    await settle(10);
    expect(doc.getMap("nodes").toJSON()).toEqual({ a: 1, b: 2, missed: true, after: true });
    connection.destroy();
  });

  it("reads the doc again when a compaction takes updates it was still catching up on", async () => {
    const { convex, doc, open } = await setup(2_000, { pageLimit: 5 });
    const connection = open();
    await settle(10);
    // More rows than a subscription answers with land at once, and the read for the older ones fails.
    for (let i = 0; i < 12; i += 1)
      convex.rows.push({ id: `r${i}`, t: 9_000 + i, data: edit(`k${i}`).slice().buffer, doc: "p1" });
    const query = convex.client.query.bind(convex.client);
    convex.client.query = async <T>(name: unknown, args: Record<string, unknown>) => {
      if (!args.newest && args.after !== undefined && convex.head.gen === 1) throw new Error("network");
      return query<T>(name, args);
    };
    convex.add(edit("k12"), undefined, 9_012);
    await settle(10);
    convex.compact(9_011, true);
    await settle(20_000);
    expect(Object.keys(doc.getMap("nodes").toJSON())).toHaveLength(15);
    connection.destroy();
  });
});
