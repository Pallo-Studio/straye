import * as Y from "yjs";
import { api } from "../../../convex/_generated/api";
import { joinParts, OVERLAP_MS, SAVE_ALONE_MS, splitUpdate, type WireUpdate } from "../../../convex/lib/syncWire";

// One live doc (a file's shell or one of its pages) over Convex, as paged-room.ts's Connection. It loads the doc's
// snapshot and the updates after it without waiting on IndexedDB (the doc shows whichever copy arrives first), sends
// anything this browser holds that Convex hasn't seen once both are in (edits made offline, kept in IndexedDB), and
// stays subscribed to new updates from its cursor. Local edits are batched and appended:
// about once a second when the person is alone on the page, every 100 ms when others are there (saveEvery).
//
// Convex's own client keeps the socket, reconnects and replays subscriptions, so this only follows its connection
// state for the status the editor shows, and retries a save that failed.

/** How a doc's connection is doing, for the editor's offline indicator. */
export type SyncStatus = "connecting" | "connected" | "offline";

/** A room pass (convex/lib/roomToken.ts); `expiresAt` (ms since the epoch) is when Convex stops trusting it. */
export type RoomPass = { token: string; expiresAt?: number };

/** What this needs of the Convex client (ConvexReactClient has it all), so tests can hand in a fake. */
export type SyncClient = {
  query<T>(query: unknown, args: Record<string, unknown>): Promise<T>;
  mutation<T>(mutation: unknown, args: Record<string, unknown>): Promise<T>;
  watchQuery<T>(
    query: unknown,
    args: Record<string, unknown>,
  ): { onUpdate(callback: () => void): () => void; localQueryResult(): T | undefined };
  connectionState(): { isWebSocketConnected: boolean };
  subscribeToConnectionState?(callback: (state: { isWebSocketConnected: boolean }) => void): () => void;
};

export type SyncPass = (fresh?: boolean) => Promise<{ token: string }>;

/** The origin of a doc's state applied ahead of its connection (paged-room.ts), which came from Convex too. */
export const SEED_ORIGIN = Symbol("page-seed");

/** A doc's state as one update, or as the updates that make it up, in order. */
export type DocState = Uint8Array | readonly Uint8Array[];

/**
 * Applies a doc's state in one transaction. Its updates go in one after another: merging them into one first decodes
 * and encodes every layer once more, which on a page of tens of thousands of layers held the browser for a second.
 */
export function applyState(ydoc: Y.Doc, state: DocState, origin?: unknown) {
  if (state instanceof Uint8Array) {
    Y.applyUpdate(ydoc, state, origin);
    return;
  }
  Y.transact(
    ydoc,
    () => {
      for (const update of state) Y.applyUpdate(ydoc, update, origin);
    },
    origin,
    false,
  );
}

type UpdatesResult = { updates: WireUpdate[]; more: boolean; gen: number; upTo: number; folded?: string[] };

/** What `sync.open` answers: a doc's snapshot, unless the copy here covers it, and the updates after it. */
type OpenResult = {
  gen: number;
  upTo: number;
  resumed: boolean;
  /** `count` rows in all; `rows` is empty when they are too much for one answer, and each is read on its own. */
  snapshot: { rows: ArrayBuffer[]; count: number; packed: boolean } | null;
  updates: WireUpdate[];
  more: boolean;
};

/** A doc's IndexedDB copy as it was when everything had settled: the cursor it was good up to, and what it held. */
export type KeptState = { cursor: number; state: string };

/**
 * Where that is remembered (kept.ts). A copy found again exactly as it was needs only what came after the cursor. One
 * that differs in any way (edits made offline or in another tab, a write that never finished) is compared with the
 * whole of Convex's, as a copy nothing is known about is.
 */
export type KeptCopy = {
  read(): Promise<KeptState | null>;
  write(state: KeptState): Promise<void>;
};

/**
 * What a doc holds, layers deleted included, as a short text: two docs with the same one hold the same updates. FNV-1a
 * twice over with different seeds, on Yjs's own encoding of a snapshot, which is in a fixed order.
 */
export function fingerprint(ydoc: Y.Doc): string {
  const bytes = Y.encodeSnapshot(Y.snapshot(ydoc));
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (const byte of bytes) {
    a = Math.imul(a ^ byte, 0x01000193);
    b = Math.imul(b ^ byte, 0x01000193) ^ (b >>> 15);
  }
  return `${bytes.byteLength}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}

/** Re-subscribe from a later cursor once this many updates have piled up in one subscription. */
const RESUBSCRIBE_AFTER = 64;
/** Retry delays for a failed save, doubling to the last. */
const RETRY_MS = [500, 1_000, 2_000, 5_000, 10_000];

/**
 * How long nothing may have arrived before the copy here is remembered as good up to the cursor. Longer than a late
 * commit can take (OVERLAP_MS): from then on every update up to the cursor has been seen.
 */
const SETTLED_MS = OVERLAP_MS + 1_000;

/** How long opening waits to hear what is kept, and for the copy itself, before reading the whole doc instead. */
const KEPT_WAIT_MS = 300;
const LOCAL_WAIT_MS = 4_000;

/** `promise`, or `fallback` when it fails or takes longer than `ms`: browser storage can hang. */
function within<T, F>(ms: number, promise: Promise<T>, fallback: F): Promise<T | F> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** A refusal that won't change with a fresh pass: the person lost access, or the file is gone. */
const TERMINAL = /not_allowed|no longer exists|isn't shared/;
const EXPIRED = /pass_expired|expired/;

export class ConvexDocConnection {
  status: SyncStatus = "connecting";
  synced = false;
  refused: string | null = null;
  unsent = false;

  private readonly listeners = new Set<() => void>();
  private pending: Uint8Array[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;
  private failures = 0;
  private unwatch: (() => void) | null = null;
  private unwatchConnection: (() => void) | null = null;
  private cursor = 0;
  /** The snapshot generation this doc was loaded from, and the bound of the live subscription. */
  private gen = 0;
  private subscribedAfter = -1;
  private seen = new Set<string>();
  /** Parts of big updates still waiting for their other parts, by group and part index. */
  private held = new Map<string, Map<number, Uint8Array>>();
  /** A save in progress: its parts and the next one to send, kept across retries so its group stays whole. */
  private inflight: { parts: Uint8Array[]; group: string | null; next: number } | null = null;
  private token: string | null = null;
  private destroyed = false;
  private generation = 0;
  /** IndexedDB's copy is in the doc (or there is none). */
  private localLoaded: boolean;
  /** What IndexedDB's copy held as it came in, when a kept state may be compared with it. */
  private localState: string | null = null;
  /** IndexedDB was read and held nothing: there are no edits made offline to look for. */
  private localEmpty = false;
  /** Settles once IndexedDB's copy is in, or couldn't be read. */
  private readonly localRead: Promise<void>;
  /** Convex's copy, from loading until reconcile has compared the local copy with it. */
  private convexCopy: Y.Doc | null = null;
  private reconciled = false;

  constructor(
    private readonly client: SyncClient,
    private readonly ydoc: Y.Doc,
    private readonly options: {
      doc: string;
      pass: SyncPass;
      /** IndexedDB's copy loading. */
      local?: Promise<unknown>;
      /** What is remembered of that copy, for asking only for what came after it. */
      kept?: KeptCopy;
      /** A change this browser made was refused (it may only view the file). */
      refused: (reason: string) => void;
      /** How long to batch local edits before saving (SAVE_ALONE_MS or SAVE_TOGETHER_MS). */
      saveEvery?: () => number;
    },
  ) {
    ydoc.on("update", this.onLocalUpdate);
    this.localLoaded = !options.local;
    this.localRead = (options.local ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        if (!options.local) return;
        this.localLoaded = true;
        // An edit or deletion held back for a layer the copy lacks isn't in the fingerprint, and a copy holding only
        // that isn't empty: either is compared with the whole doc.
        const heldBack = ydoc.store.pendingStructs || ydoc.store.pendingDs;
        this.localEmpty = ydoc.store.clients.size === 0 && !heldBack;
        if (options.kept && !this.localEmpty && !heldBack) this.localState = fingerprint(ydoc);
        this.reconcile();
        this.settle();
      });
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", this.flushNow);
      window.addEventListener("beforeunload", this.onBeforeUnload);
    }
    this.unwatchConnection =
      client.subscribeToConnectionState?.((state) => {
        if (this.destroyed || this.refused) return;
        if (!state.isWebSocketConnected) this.set({ status: "offline" });
        else if (this.synced) this.set({ status: "connected" });
      }) ?? null;
    if (options.kept) this.subscribe(() => this.settle());
    void this.start();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A fresh pass now (the person's role changed): the subscription is made again with it. */
  async renew(): Promise<void> {
    await this.resubscribe(true);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.flushNow();
    this.destroyed = true;
    this.ydoc.off("update", this.onLocalUpdate);
    this.unwatch?.();
    this.unwatchConnection?.();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.settleTimer) clearTimeout(this.settleTimer);
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.flushNow);
      window.removeEventListener("beforeunload", this.onBeforeUnload);
    }
    this.listeners.clear();
  }

  private set(patch: Partial<Pick<ConvexDocConnection, "status" | "synced" | "refused" | "unsent">>) {
    let changed = false;
    for (const [key, value] of Object.entries(patch) as [keyof typeof patch, never][]) {
      if (this[key] !== value) {
        (this as Record<string, unknown>)[key] = value;
        changed = true;
      }
    }
    if (changed) for (const listener of [...this.listeners]) listener();
  }

  private async passToken(fresh = false): Promise<string> {
    const { token } = await this.options.pass(fresh);
    this.token = token;
    return token;
  }

  /**
   * Loads the doc from Convex and subscribes to new updates, without waiting for IndexedDB: the doc shows whichever
   * copy arrives first, and both end up in it. What this browser holds that Convex lacks is sent once both are in
   * (reconcile).
   */
  private async start(attempt = 0): Promise<void> {
    try {
      const [token, kept] = await Promise.all([
        this.passToken(attempt > 0),
        this.options.kept ? within(KEPT_WAIT_MS, this.options.kept.read(), null) : null,
      ]);
      let read = await this.read(token, true, kept?.cursor);
      if (read.resumed) {
        await within(LOCAL_WAIT_MS, this.localRead, undefined);
        if (this.destroyed) return;
        // The copy isn't as it was left, so what it lacks or has beyond Convex's is found with the whole doc.
        if (this.localState !== kept?.state) read = await this.read(token);
      }
      if (this.destroyed) return;
      if (read.resumed) {
        this.reconciled = true;
        this.applyRows(this.ydoc, read.rows);
      } else if (this.localEmpty) {
        // Nothing from an earlier visit to compare with Convex's copy, so it goes straight in, without a second doc
        // of the whole page beside this one. This tab's own edits are saved as usual.
        this.reconciled = true;
        this.applyRead(this.ydoc, read);
      } else {
        const server = new Y.Doc();
        this.applyRead(server, read);
        Y.applyUpdate(this.ydoc, Y.encodeStateAsUpdate(server, Y.encodeStateVector(this.ydoc)), this);
        // Convex's copy as this browser knows it, kept until the local copy is in, so reconcile can tell what Convex
        // lacks: what arrives from Convex meanwhile, and this tab's own edits (saved as usual), go into it too.
        this.convexCopy = server;
      }
      this.set({ synced: true, status: this.client.connectionState().isWebSocketConnected ? "connected" : "offline" });
      this.watch();
      this.reconcile();
    } catch (error) {
      if (this.destroyed) return;
      if (this.fail(error)) return;
      this.set({ status: "offline" });
      this.later(() => void this.start(attempt + 1), RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)] as number);
    }
  }

  /**
   * Once both Convex's copy and IndexedDB's are in: whatever this browser has that Convex doesn't (edits made
   * offline, kept in IndexedDB) goes up as one save. A state-vector diff always carries the whole delete set, so it
   * counts only if applying it would change Convex's copy. Runs once per connection.
   */
  private reconcile() {
    const server = this.convexCopy;
    if (this.reconciled || !this.localLoaded || !server || this.destroyed) return;
    this.reconciled = true;
    this.convexCopy = null;
    const missing = Y.encodeStateAsUpdate(this.ydoc, Y.encodeStateVector(server));
    let changesServer = false;
    const noteChange = () => {
      changesServer = true;
    };
    server.on("update", noteChange);
    Y.applyUpdate(server, missing);
    server.off("update", noteChange);
    server.destroy();
    if (changesServer) {
      this.pending.push(missing);
      this.set({ unsent: true });
      this.scheduleFlush(0);
    }
  }

  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Reads of older updates still running (fill): until they are in, the cursor is ahead of the doc. */
  private filling = 0;

  /** Remembers the copy here as good up to the cursor, once nothing has moved for a while and nothing is unsent. */
  private settle() {
    if (!this.options.kept) return;
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    const quiet = () =>
      this.synced &&
      this.localLoaded &&
      this.status === "connected" &&
      !this.unsent &&
      !this.pending.length &&
      !this.held.size &&
      !this.filling &&
      !this.behind &&
      !this.mixed &&
      !this.ydoc.store.pendingStructs &&
      !this.ydoc.store.pendingDs;
    if (this.destroyed || !quiet()) return;
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      if (!this.destroyed && quiet())
        void this.options.kept?.write({ cursor: this.cursor, state: fingerprint(this.ydoc) });
    }, SETTLED_MS);
  }

  /** Keeps the copy reconcile compares against up to date with what Convex has (or is being sent) meanwhile. */
  private noteConvexHas(update: Uint8Array) {
    if (this.convexCopy) Y.applyUpdate(this.convexCopy, update);
  }

  /** Reads the doc as Convex holds it now, and sets the cursor. `shared`: a read of it under way will do. */
  private async read(token: string, shared = false, have?: number): Promise<ServerDoc> {
    const read = await (shared ? sharedRead : readServerDoc)(this.client, token, this.options.doc, have);
    this.cursor = read.cursor;
    this.gen = read.gen;
    return read;
  }

  private applyRead(target: Y.Doc, read: ServerDoc) {
    Y.transact(
      target,
      () => {
        if (read.snapshot) Y.applyUpdate(target, read.snapshot, this);
        this.applyRows(target, read.rows);
      },
      this,
      false,
    );
  }

  /**
   * Applies rows not seen yet. A part of a big update is held until its group is whole, across subscriptions and
   * reloads, then the joined update is applied in its place.
   */
  private applyRows(target: Y.Doc, rows: WireUpdate[]) {
    const ready: Uint8Array[] = [];
    for (const row of rows) {
      if (this.seen.has(row.id)) continue;
      this.seen.add(row.id);
      if (!row.part) {
        ready.push(new Uint8Array(row.data));
        continue;
      }
      const group = this.held.get(row.part.group) ?? new Map<number, Uint8Array>();
      group.set(row.part.index, new Uint8Array(row.data));
      if (group.size < row.part.count) {
        this.held.set(row.part.group, group);
        continue;
      }
      this.held.delete(row.part.group);
      ready.push(joinBytes(Array.from({ length: row.part.count }, (_, index) => group.get(index) as Uint8Array)));
    }
    if (!ready.length) return;
    applyState(target, ready, this);
    if (target === this.ydoc && this.convexCopy) applyState(this.convexCopy, ready);
  }

  /** Subscribes to updates after the cursor (less the overlap: a late commit can land just behind it). */
  private watch() {
    if (this.destroyed || !this.token) return;
    this.unwatch?.();
    const generation = ++this.generation;
    const after = Math.max(0, this.subscribedAfter, this.cursor - OVERLAP_MS);
    this.subscribedAfter = after;
    // The newest rows after `after`: a new row always changes the result, however many came before it.
    const watch = this.client.watchQuery<UpdatesResult>(api.sync.updates, {
      pass: this.token,
      doc: this.options.doc,
      after,
      newest: true,
    });
    const onUpdate = () => {
      if (generation !== this.generation || this.destroyed) return;
      let result: UpdatesResult | undefined;
      try {
        result = watch.localQueryResult();
      } catch (error) {
        if (!this.fail(error) && EXPIRED.test(errorText(error))) void this.resubscribe(true);
        return;
      }
      if (!result) return;
      // A compaction folded updates into a new snapshot past where this subscription starts: a late row in the
      // overlap may be gone before this browser saw it. When every one it folded was seen here, nothing is missing
      // (it lists only its own, so a second compaction since says nothing of the first).
      // Otherwise read the doc again from the new snapshot (what it already
      // has is skipped by Yjs) and subscribe from there.
      const sawAll = result.gen === this.gen + 1 && result.folded?.every((id) => this.seen.has(id));
      if (result.gen !== this.gen && result.upTo > after && !sawAll) {
        void this.reload();
        return;
      }
      this.gen = result.gen;
      // Older rows after `after` that didn't fit: read them now, oldest first, and once more an overlap later, since
      // a late commit among them wouldn't change this result (it only holds the newest rows).
      if (result.more && result.updates.length) {
        const oldest = result.updates[0]?.t ?? after;
        const { gen } = result;
        void this.fill(after, oldest, gen);
        this.later(() => void this.fill(after, oldest, gen), OVERLAP_MS);
      }
      this.applyRows(this.ydoc, result.updates);
      if (result.updates.length) this.cursor = Math.max(this.cursor, ...result.updates.map((row) => row.t));
      this.settle();
      // Keep the subscription small: move it forward once enough piled up, keeping the overlap behind the cursor.
      // Only ever forward, so a full overlap can't make the same subscription again and again.
      if (result.updates.length >= RESUBSCRIBE_AFTER && this.cursor - OVERLAP_MS > this.subscribedAfter) {
        this.trimSeen();
        this.watch();
      }
    };
    this.unwatch = watch.onUpdate(onUpdate);
    onUpdate();
  }

  private timers = new Set<ReturnType<typeof setTimeout>>();

  /** A timer that is cancelled when the connection is destroyed. */
  private later(run: () => void, ms: number) {
    if (this.destroyed) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (!this.destroyed) run();
    }, ms);
    this.timers.add(timer);
  }

  /** Reads the rows in (from, until) once, oldest first, and applies them: a gap the subscription left behind. */
  private async fill(from: number, until: number, gen: number) {
    if (this.destroyed) return;
    this.filling += 1;
    try {
      const token = this.token ?? (await this.passToken());
      let after = from;
      for (;;) {
        const page = await this.client.query<UpdatesResult>(api.sync.updates, {
          pass: token,
          doc: this.options.doc,
          after,
        });
        // A compaction may have folded and deleted some of them meanwhile: they are only in the snapshot now.
        if (page.gen !== gen) {
          void this.reload();
          return;
        }
        const rows = page.updates.filter((row) => row.t < until);
        this.applyRows(this.ydoc, rows);
        const last = page.updates.at(-1)?.t;
        if (!page.more || last === undefined || last >= until) return;
        after = last;
      }
    } catch (error) {
      if (!this.destroyed && !this.fail(error)) this.later(() => void this.fill(from, until, gen), 2_000);
    } finally {
      this.filling -= 1;
      this.settle();
    }
  }

  private reloading = false;
  /** Convex holds something this doc is known to lack, until a reload gets through. */
  private behind = false;

  /** Reads the doc again from its current snapshot and subscribes after it (a compaction overtook this browser). */
  private async reload() {
    if (this.reloading || this.destroyed) return;
    this.reloading = true;
    this.behind = true;
    try {
      const token = this.token ?? (await this.passToken());
      const read = await this.read(token);
      if (this.destroyed) return;
      const server = new Y.Doc();
      this.applyRead(server, read);
      Y.applyUpdate(this.ydoc, Y.encodeStateAsUpdate(server, Y.encodeStateVector(this.ydoc)), this);
      this.noteConvexHas(Y.encodeStateAsUpdate(server));
      server.destroy();
      this.subscribedAfter = -1;
      this.behind = false;
      this.watch();
    } catch (error) {
      if (!this.destroyed && !this.fail(error)) this.later(() => void this.reload(), 2_000);
    } finally {
      this.reloading = false;
    }
  }

  private trimSeen() {
    if (this.seen.size > 2_000) this.seen = new Set([...this.seen].slice(-1_000));
  }

  private async resubscribe(fresh: boolean) {
    try {
      await this.passToken(fresh);
      this.watch();
    } catch (error) {
      this.fail(error);
    }
  }

  /** True when the error ends this connection for good (refused); the caller retries anything else. */
  private fail(error: unknown): boolean {
    const text = errorText(error);
    if (TERMINAL.test(text)) {
      const message = /"message":"([^"]+)"/.exec(text)?.[1] ?? text;
      this.unwatch?.();
      this.set({ refused: message, status: "offline" });
      return true;
    }
    return false;
  }

  /**
   * IndexedDB brought in something after its copy had loaded: y-indexeddb reads the store again as it trims it, and
   * finds what other tabs put there, sent or not. This tab can't vouch for a copy with that in it.
   */
  private mixed = false;

  private onLocalUpdate = (update: Uint8Array, origin: unknown, _doc: Y.Doc, transaction: Y.Transaction) => {
    if (transaction.local === false && origin !== this && origin !== SEED_ORIGIN && this.localLoaded) this.mixed = true;
    // Remote state (Convex, IndexedDB's copy, a page seed) is applied as non-local; only this tab's edits are saved.
    // What IndexedDB holds that Convex lacks is found and sent once both copies are in (reconcile).
    if (origin === this || this.destroyed || transaction.local === false) return;
    // Saved below like any edit, so the offline edits found at reconcile needn't include it.
    this.noteConvexHas(update);
    this.pending.push(update);
    this.set({ unsent: true });
    this.scheduleFlush(this.options.saveEvery?.() ?? SAVE_ALONE_MS);
  };

  /**
   * Once destroyed (the person left the file or the page let go) only what was made before is left to send: an edit
   * waiting behind a save still under way goes up after it, with a few retries, not when the page is next opened.
   */
  private scheduleFlush(delay: number) {
    if (this.flushTimer || (this.destroyed && this.failures > RETRY_MS.length)) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, delay);
  }

  private flushNow = () => {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    void this.flush();
  };

  private onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (!this.unsent) return;
    this.flushNow();
    event.preventDefault();
  };

  /**
   * Saves what is pending as one update (in parts when big). One save at a time. A save that fails is kept with its
   * group id and the parts already sent, and resumed from the next part, so a big update's group always completes;
   * a part sent twice (its answer was lost) is harmless, readers join parts by index.
   */
  private async flush(): Promise<void> {
    if (this.flushing || this.refused) return this.flushing ?? undefined;
    if (!this.inflight) {
      if (!this.pending.length) return;
      const update = this.pending.length === 1 ? (this.pending[0] as Uint8Array) : Y.mergeUpdates(this.pending);
      this.pending = [];
      const parts = splitUpdate(update);
      this.inflight = { parts, group: parts.length > 1 ? crypto.randomUUID() : null, next: 0 };
    }
    const save = this.inflight;
    this.flushing = (async () => {
      try {
        const token = this.token ?? (await this.passToken());
        while (save.next < save.parts.length) {
          const result = await this.pushPart(
            token,
            save.parts[save.next] as Uint8Array,
            save.group ? { group: save.group, index: save.next, count: save.parts.length } : undefined,
          );
          if (result.refused) {
            // The page goes back to the room's copy, and what was typed on this one goes with it.
            this.pending = [];
            this.options.refused(result.refused);
            break;
          }
          save.next += 1;
        }
        this.inflight = null;
        this.failures = 0;
      } catch (error) {
        this.flushing = null;
        if (this.fail(error)) return;
        if (EXPIRED.test(errorText(error))) await this.passToken(true).catch(() => {});
        this.failures += 1;
        this.scheduleFlush(RETRY_MS[Math.min(this.failures - 1, RETRY_MS.length - 1)] as number);
        return;
      }
      this.flushing = null;
      // Nothing more can join what is left once this is destroyed, so it goes at once.
      if (this.pending.length) this.scheduleFlush(this.destroyed ? 0 : (this.options.saveEvery?.() ?? SAVE_ALONE_MS));
      else this.set({ unsent: false });
    })();
    return this.flushing;
  }

  private async pushPart(
    token: string,
    data: Uint8Array,
    part?: { group: string; index: number; count: number },
  ): Promise<{ ok: boolean; refused?: string }> {
    return await this.client.mutation(api.sync.push, {
      pass: token,
      doc: this.options.doc,
      data: data.slice().buffer as ArrayBuffer,
      ...(part ? { part } : {}),
    });
  }
}

/** A doc's snapshot and the updates after it, and where a subscription goes on from. */
type ServerDoc = {
  snapshot: Uint8Array | null;
  rows: WireUpdate[];
  cursor: number;
  gen: number;
  /** Only what came after the cursor asked with: the snapshot added nothing to the copy that cursor was for. */
  resumed: boolean;
};

const reads = new WeakMap<SyncClient, Map<string, Promise<ServerDoc>>>();

/**
 * readServerDoc, joining a read of the same doc already under way: opening a page asks for it twice at once, for the
 * page to show (fetchDocState) and for its live connection, and a big page is megabytes.
 */
function sharedRead(client: SyncClient, token: string, doc: string, have?: number): Promise<ServerDoc> {
  const running = reads.get(client) ?? new Map<string, Promise<ServerDoc>>();
  reads.set(client, running);
  const key = `${token} ${doc} ${have ?? ""}`;
  const known = running.get(key);
  if (known) return known;
  const read = readServerDoc(client, token, doc, have).finally(() => running.delete(key));
  running.set(key, read);
  return read;
}

/** A snapshot from the rows it came in: gunzipped off the main thread where the browser can. */
async function unpack(rows: ArrayBuffer[], packed: boolean): Promise<Uint8Array | null> {
  if (!rows.length) return null;
  if (!packed) return joinBytes(rows);
  if (typeof DecompressionStream === "undefined") return (await import("fflate")).gunzipSync(joinBytes(rows));
  const stream = new Blob(rows).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * A doc as Convex holds it, in one round trip: its snapshot and the updates after it, or with `have` (the cursor of a
 * copy kept here) only the updates since, when the snapshot holds nothing newer. A snapshot too big for one answer is
 * read a chunk at a time.
 */
export async function readServerDoc(client: SyncClient, token: string, doc: string, have?: number): Promise<ServerDoc> {
  for (let tries = 0; tries < 3; tries += 1) {
    const opened = await client.query<OpenResult>(api.sync.open, {
      pass: token,
      doc,
      ...(have === undefined ? {} : { have }),
    });
    const { rows: together, count, packed } = opened.snapshot ?? { rows: [], count: 0, packed: false };
    const stored =
      together.length === count
        ? together
        : await Promise.all(
            Array.from({ length: count }, (_, seq) =>
              client.query<ArrayBuffer | null>(api.sync.chunk, {
                pass: token,
                doc,
                gen: opened.gen,
                seq,
                stored: true,
              }),
            ),
          );
    // The snapshot was replaced while it was read: read the new one.
    if (stored.some((row) => row === null)) continue;
    const snapshot = await unpack(stored as ArrayBuffer[], packed);
    const rows = [...opened.updates];
    let moved = false;
    for (let more = opened.more; more; ) {
      const after = rows[rows.length - 1]?.t ?? opened.upTo;
      const page = await client.query<UpdatesResult>(api.sync.updates, { pass: token, doc, after });
      // A compaction committed after the snapshot was read: updates it folded may be gone. Read it all again.
      if (page.gen !== opened.gen) {
        moved = true;
        break;
      }
      rows.push(...page.updates);
      more = page.more && page.updates.length > 0;
    }
    if (moved) continue;
    return {
      snapshot,
      rows,
      cursor: Math.max(opened.upTo, opened.resumed ? (have ?? 0) : 0, ...rows.map((row) => row.t)),
      gen: opened.gen,
      resumed: opened.resumed,
    };
  }
  throw new Error("The file kept changing while it loaded.");
}

/**
 * A page's whole state as Convex sent it, for paged-room.ts to apply before (or instead of waiting for) its live
 * connection: hovering a page in the list warms it. Null when it can't be read.
 */
export async function fetchDocState(client: SyncClient, pass: SyncPass, doc: string): Promise<DocState | null> {
  try {
    const { token } = await pass();
    const read = await sharedRead(client, token, doc);
    // Not decoded here: pages are fetched ahead while someone works on another, and most are never opened.
    const { complete } = joinParts(read.rows);
    return read.snapshot ? [read.snapshot, ...complete] : complete;
  } catch {
    return null;
  }
}

function joinBytes(chunks: (ArrayBuffer | Uint8Array)[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk), offset);
    offset += chunk.byteLength;
  }
  return out;
}
