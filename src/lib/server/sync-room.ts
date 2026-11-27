import { DurableObject } from "cloudflare:workers";
import * as decoding from "lib0/decoding";
import * as Y from "yjs";
import { canEdit, type RoomRole, verifyRenewal } from "../../../convex/lib/roomToken";
import {
  awarenessMessage,
  decodeAwarenessEntries,
  MESSAGE_AUTH,
  MESSAGE_AWARENESS,
  MESSAGE_SYNC,
} from "../sync/presence-wire";
import { isSilent, SILENT_MS, shouldStamp } from "./liveness";
import { CRASH_COOLDOWN_MS, crashedOut, recordCrash } from "./room-crashes";
import { alarmNeeded, MetaCache } from "./room-meta";
import {
  answerSync,
  goneEntries,
  relayAwareness,
  storedSyncMessages,
  syncStep1Message,
  updateMessage,
} from "./room-protocol";
import { groupParts, joinChunks } from "./room-storage";

// What every sync room shares: FileShell (a file's shell) and PageRoom (one page of a file). Each is the authority for one Yjs doc. Browsers connect over a WebSocket the Worker
// has authorised (their room pass, in headers) and speak the y-protocols sync and awareness protocols
// (room-protocol.ts). The doc lives in this object's SQLite storage, so the room can hibernate between messages and
// wake with everything intact; it is decoded only when something needs it (ensureDoc).
//
// Storage: a snapshot in `chunks` (rows cap at 2 MB), updates too big for one row split into `update_parts`, and the
// log of small updates in `updates`. Past COMPACT_AFTER rows the alarm folds the log, a few seconds later, into a new
// snapshot, or, for a doc too big to re-encode whole, into one merged update (foldLog). Folding used to run inside
// the message that took the log over the limit, so every 200th edit re-encoded the whole doc before the room could
// answer anyone; the log now runs past the limit meanwhile, and only past COMPACT_NOW_AFTER (an alarm that keeps
// failing) is it folded inline again. `meta` holds small values and the one alarm every timed task shares, with a
// guard against tasks that keep resetting the room (noteCrashedTasks); it is read from memory and its routine writes
// are batched (room-meta.ts), and the alarm is only set again when a task falls due sooner than it.
//
// Liveness: the room answers a browser's "ping" with "pong" through the runtime's auto-response, which neither
// wakes a hibernating room nor runs any code here. The time of the last auto-answered ping counts as the browser's
// last word (lastHeard), so a socket that only pings is still someone in the file.

/** Updates pile up as rows until there are this many, then the alarm folds them into one snapshot. */
const COMPACT_AFTER = 200;
/** How long after the log passes COMPACT_AFTER the alarm folds it. */
const COMPACT_DELAY_MS = 5_000;
/** A log this long is folded at once, inside the update: the alarm's fold has failed or not come. */
const COMPACT_NOW_AFTER = 1_000;
/** SQLite rows cap at 2 MB, so snapshots are stored in pieces well under that. */
const CHUNK_BYTES = 1_000_000;
/** Past this stored snapshot size the doc is folded by merging updates, never re-encoded whole (foldLog). */
const FULL_COMPACT_BYTES = 2_000_000;

export type SocketAttachment = {
  userId: string;
  role: RoomRole;
  name: string;
  /** When the socket's room pass runs out (ms since the epoch). The browser renews it over the socket before then. */
  expiresAt: number;
  /** Awareness client id to its last clock, for every client this socket has spoken for. */
  clients: Record<string, number>;
  /** When the browser last said anything (ms since the epoch), written at most every SEEN_WRITE_MS. */
  seenAt?: number;
  /** Shell sockets: the page the browser has open, which its presence is tagged with. */
  page?: string;
};

export type SyncEnv = { ROOM_TOKEN_SECRET?: string };

/** While edits keep coming, version history gets an autosave this often. */
export const AUTOSAVE_MS = 10 * 60_000;

/** Who made a change: a socket's person, or a server-side editor (the MCP server) that tags its origin. */
export function editorOf(origin: unknown): string | null {
  if (origin instanceof WebSocket) {
    return (origin.deserializeAttachment() as SocketAttachment | null)?.userId ?? null;
  }
  if (origin && typeof origin === "object" && typeof (origin as { userId?: unknown }).userId === "string") {
    return (origin as { userId: string }).userId;
  }
  return null;
}

export abstract class SyncRoom<Env extends SyncEnv> extends DurableObject<Env> {
  /** The doc once ensureDoc() has loaded it; null until something needs it (or after unloadDoc()). */
  protected loaded: Y.Doc | null = null;
  protected pendingRows = 0;
  /** Set once the file is deleted; see wipe(). */
  protected purged = false;
  /** Names the room in logs. */
  protected abstract readonly label: string;
  /** The meta table, in memory in front of SQLite (room-meta.ts). */
  private readonly metaCache: MetaCache;
  /** When the alarm is set for, as far as this instance knows; undefined until asked once. */
  private armedAt: number | null | undefined = undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    this.metaCache = new MetaCache({
      read: (key) =>
        sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray()[0]?.value ?? null,
      write: (key, value) => {
        if (value === null) sql.exec("DELETE FROM meta WHERE key = ?", key);
        else sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", key, value);
      },
      list: (prefix) =>
        sql
          .exec<{ key: string; value: string }>("SELECT key, value FROM meta WHERE key LIKE ?", `${prefix}%`)
          .toArray(),
    });
    // "ping" is answered without waking the room (see the top).
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    sql.exec("CREATE TABLE IF NOT EXISTS chunks (seq INTEGER PRIMARY KEY, data BLOB NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS updates (id INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL)");
    // Updates too big for one row (a stored value is at most 2 MB), split like the chunks: see persist().
    sql.exec(
      "CREATE TABLE IF NOT EXISTS update_parts (id INTEGER NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, seq))",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  }

  // ---- Hooks for the rooms ----

  /** Runs once each time the doc is loaded, after its update listener is on (FileShell adds a new file's first page). */
  protected docLoaded(_doc: Y.Doc): void {}

  /** After an update (not a load) was stored and sent to every other socket. */
  protected afterUpdate(_update: Uint8Array, _origin: unknown): void {}

  /** After a socket's participants were said to have left. */
  protected afterLeave(_socket: WebSocket): void {}

  /** Right after a socket is accepted and sent the room's state vector. */
  protected greet(_socket: WebSocket): void {}

  /** Whether the room passes presence between its sockets. A page room doesn't: its file's shell carries it. */
  protected relaysPresence(): boolean {
    return true;
  }

  /** Runs one due alarm task ("silent" and "compact" are the base's own). Unknown tasks do nothing. */
  protected abstract runTask(task: string): Promise<void> | void;

  // ---- The doc and its storage ----

  /**
   * The doc, loaded from storage the first time anything needs it. Everything that reads or writes the doc goes
   * through here; storage reads (sendStored, snapshots merged from storage) don't.
   */
  protected ensureDoc(): Y.Doc {
    if (this.loaded) return this.loaded;
    const doc = new Y.Doc();
    // Yjs updates apply in any order, so the snapshot, the split updates and the log load one after another.
    const stored = this.storedUpdates();
    for (const update of stored) Y.applyUpdate(doc, update, "load");
    this.pendingRows = stored.length - (this.hasChunks() ? 1 : 0);
    // Set before docLoaded: an update it makes persists through compact(), which reads the doc.
    this.loaded = doc;
    doc.on("update", (update: Uint8Array, origin: unknown) => this.onUpdate(update, origin));
    this.docLoaded(doc);
    return doc;
  }

  /** Lets go of the doc in memory. Storage has every update already, so the next ensureDoc() loads it again. */
  protected unloadDoc(): void {
    this.loaded?.destroy();
    this.loaded = null;
  }

  /** The stored doc's size in bytes, from SQLite, without reading the rows. */
  storedBytes(): number {
    const sql = this.ctx.storage.sql;
    let total = 0;
    for (const table of ["chunks", "update_parts", "updates"])
      total +=
        sql.exec<{ size: number | null }>(`SELECT SUM(LENGTH(data)) AS size FROM ${table}`).toArray()[0]?.size ?? 0;
    return total;
  }

  private onUpdate(update: Uint8Array, origin: unknown) {
    if (origin === "load") return;
    this.persist(update);
    this.broadcast(updateMessage(update), origin);
    this.afterUpdate(update, origin);
  }

  /**
   * Everything the doc was built from, in storage order: the snapshot (chunks joined), each split update, then the
   * log. Applying all of them gives exactly the doc in memory.
   */
  protected storedUpdates(): Uint8Array[] {
    const sql = this.ctx.storage.sql;
    const out: Uint8Array[] = [];
    const chunks = sql.exec<{ data: ArrayBuffer }>("SELECT data FROM chunks ORDER BY seq").toArray();
    if (chunks.length) out.push(joinChunks(chunks.map((row) => new Uint8Array(row.data))));
    const parts = sql
      .exec<{ id: number; data: ArrayBuffer }>("SELECT id, data FROM update_parts ORDER BY id, seq")
      .toArray();
    for (const group of groupParts(parts)) out.push(joinChunks(group));
    for (const row of sql.exec<{ data: ArrayBuffer }>("SELECT data FROM updates ORDER BY id").toArray()) {
      out.push(new Uint8Array(row.data));
    }
    return out;
  }

  /**
   * The room's whole state as one update, for a browser that wants a page before its socket opens (a socket costs
   * a fresh connection, and browsers open one at a time per host). Read from storage, never loading the doc.
   */
  storedState(): Uint8Array {
    if (this.purged) throw new Error("This file was deleted.");
    if (this.loaded) return Y.encodeStateAsUpdate(this.loaded);
    const stored = this.storedUpdates();
    return stored.length > 1 ? Y.mergeUpdates(stored) : (stored[0] ?? new Uint8Array([0, 0]));
  }

  protected hasChunks(): boolean {
    return this.ctx.storage.sql.exec("SELECT 1 FROM chunks LIMIT 1").toArray().length > 0;
  }

  /** Whether the doc has anything stored at all: a snapshot, a split update or a logged one. */
  protected hasStoredRows(): boolean {
    return (
      this.hasChunks() ||
      this.ctx.storage.sql.exec("SELECT 1 FROM update_parts LIMIT 1").toArray().length > 0 ||
      this.ctx.storage.sql.exec("SELECT 1 FROM updates LIMIT 1").toArray().length > 0
    );
  }

  private persist(update: Uint8Array) {
    const sql = this.ctx.storage.sql;
    if (update.byteLength <= CHUNK_BYTES && this.pendingRows + 1 <= COMPACT_NOW_AFTER) {
      sql.exec("INSERT INTO updates (data) VALUES (?)", update);
      this.pendingRows++;
      // Folded by the alarm, a few seconds on, not inside this message (see the top).
      if (this.pendingRows > COMPACT_AFTER) this.schedule("compact", Date.now() + COMPACT_DELAY_MS);
      return;
    }
    // The update counts too: a new room handed a whole big file in one update (a first sync, a clone) has stored
    // nothing yet, and re-encoding that doc whole is what ran rooms out of memory.
    if (this.storedBytes() + update.byteLength <= FULL_COMPACT_BYTES) {
      this.compact();
      return;
    }
    this.foldLog(update);
  }

  /**
   * The alarm's fold of a log past COMPACT_AFTER: into a new snapshot when the doc is in memory and small enough to
   * re-encode, else the log and split updates merged into one (foldLog), which needs neither the doc nor much memory.
   */
  private compactLog() {
    if (this.purged) return;
    const sql = this.ctx.storage.sql;
    const rows =
      (sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM updates").toArray()[0]?.n ?? 0) +
      (sql.exec<{ n: number }>("SELECT COUNT(DISTINCT id) AS n FROM update_parts").toArray()[0]?.n ?? 0);
    if (rows <= 1) return;
    if (this.loaded && this.storedBytes() <= FULL_COMPACT_BYTES) this.compact();
    else this.foldLog();
  }

  /** Folds the whole doc into one snapshot, stored in chunks, and clears the update log. */
  private compact() {
    const state = Y.encodeStateAsUpdate(this.ensureDoc());
    this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      sql.exec("DELETE FROM chunks");
      sql.exec("DELETE FROM updates");
      sql.exec("DELETE FROM update_parts");
      for (let offset = 0, seq = 0; offset < state.byteLength; offset += CHUNK_BYTES, seq++) {
        sql.exec("INSERT INTO chunks (seq, data) VALUES (?, ?)", seq, state.slice(offset, offset + CHUNK_BYTES));
      }
    });
    this.pendingRows = 0;
  }

  /**
   * For a doc too big to re-encode whole: merges the log, the split updates and `update` into one update, stored
   * split, and leaves the snapshot alone. Re-encoding a 22,000-node doc in memory next to the doc itself ran its
   * room out of memory on every compaction; the compaction never finished, so the log stayed full and every later
   * edit tried again, resetting the room and dropping every socket each time. Merging updates costs memory in
   * proportion to the edits, not to the doc.
   */
  private foldLog(update?: Uint8Array) {
    const sql = this.ctx.storage.sql;
    const parts = sql
      .exec<{ id: number; data: ArrayBuffer }>("SELECT id, data FROM update_parts ORDER BY id, seq")
      .toArray();
    const log = sql.exec<{ data: ArrayBuffer }>("SELECT data FROM updates ORDER BY id").toArray();
    const merged = Y.mergeUpdates([
      ...groupParts(parts).map(joinChunks),
      ...log.map((row) => new Uint8Array(row.data)),
      ...(update ? [update] : []),
    ]);
    this.ctx.storage.transactionSync(() => {
      sql.exec("DELETE FROM updates");
      sql.exec("DELETE FROM update_parts");
      for (let offset = 0, seq = 0; offset < merged.byteLength; offset += CHUNK_BYTES, seq++) {
        sql.exec(
          "INSERT INTO update_parts (id, seq, data) VALUES (1, ?, ?)",
          seq,
          merged.slice(offset, offset + CHUNK_BYTES),
        );
      }
    });
    this.pendingRows = 1;
  }

  /**
   * Answers a browser that has nothing yet (a new tab, the render page behind exports and screenshots) from storage:
   * the stored updates as they are, instead of Y.encodeStateAsUpdate over the whole doc, which on a very big file
   * needs more memory than the room has left and reset it, dropping every socket.
   */
  private sendStored(socket: WebSocket) {
    for (const message of storedSyncMessages(this.storedUpdates())) socket.send(message);
  }

  // ---- Sockets ----

  /**
   * When the browser last said anything on a socket: its last stamped message, or its last ping the runtime
   * answered for the room (see the top), whichever is later. Undefined for a socket from before sockets were stamped.
   */
  private lastHeard(socket: WebSocket): number | undefined {
    const stamped = (socket.deserializeAttachment() as SocketAttachment | null)?.seenAt;
    const pinged = this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime();
    if (stamped === undefined) return pinged;
    return pinged === undefined ? stamped : Math.max(stamped, pinged);
  }

  /** Whether nobody has spoken on a socket for SILENT_MS (liveness.ts). */
  private silent(socket: WebSocket, now: number): boolean {
    return isSilent(this.lastHeard(socket), now);
  }

  /** Sockets someone is on: open, and spoken on within SILENT_MS. */
  protected openSockets(except?: unknown): WebSocket[] {
    const now = Date.now();
    return this.ctx
      .getWebSockets()
      .filter((socket) => socket !== except && socket.readyState === WebSocket.OPEN && !this.silent(socket, now));
  }

  /** Closes the sockets nobody is on any more (SILENT_MS), as if they had left, and looks again while any remain. */
  private closeSilent() {
    const now = Date.now();
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN || !this.silent(socket, now)) continue;
      this.leave(socket);
      try {
        socket.close(4408, "No word from this browser in a while.");
      } catch {
        // Already closed.
      }
    }
    if (this.ctx.getWebSockets().some((socket) => socket.readyState === WebSocket.OPEN))
      this.schedule("silent", Date.now() + SILENT_MS);
  }

  protected broadcast(message: Uint8Array, except?: unknown) {
    for (const socket of this.openSockets(except)) {
      try {
        socket.send(message);
      } catch {
        // A socket closing mid-send: its close handler cleans up.
      }
    }
  }

  /**
   * Upgrades a request the Worker has already authorised (headers carry who it is): accepts the socket, opens with
   * the room's state vector so the client sends back whatever it has that the room doesn't (edits made offline),
   * then greets it.
   */
  protected acceptSocket(request: Request, who: Omit<SocketAttachment, "clients" | "seenAt">): Response {
    // The site the socket came through, for the render page a server-side thumbnail is drawn from (written only when
    // it changed: setMeta skips a value already stored).
    this.setMeta("origin", new URL(request.url).origin);
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ ...who, clients: {}, seenAt: Date.now() } satisfies SocketAttachment);
    this.schedule("silent", Date.now() + SILENT_MS);
    server.send(syncStep1Message(this.ensureDoc()));
    this.greet(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Who a socket is, from the headers the Worker set after checking its room pass. */
  protected socketIdentity(request: Request): Omit<SocketAttachment, "clients" | "seenAt"> {
    return {
      userId: request.headers.get("X-Room-User") ?? "",
      role: (request.headers.get("X-Room-Role") ?? "viewer") as RoomRole,
      name: request.headers.get("X-Room-Name") || "Anonymous",
      expiresAt: Number(request.headers.get("X-Room-Expires")) || 0,
    };
  }

  async webSocketMessage(socket: WebSocket, data: ArrayBuffer | string) {
    // Anything the browser sends says it is still there (its "ping" is answered before reaching here: lastHeard).
    const seen = socket.deserializeAttachment() as SocketAttachment | null;
    if (seen && shouldStamp(seen.seenAt, Date.now())) socket.serializeAttachment({ ...seen, seenAt: Date.now() });
    if (typeof data === "string") return;
    const who = (socket.deserializeAttachment() as SocketAttachment | null) ?? {
      userId: "",
      role: "viewer" as const,
      name: "Anonymous",
      expiresAt: 0,
      clients: {},
    };
    const decoder = decoding.createDecoder(new Uint8Array(data));
    const type = decoding.readVarUint(decoder);

    if (type === MESSAGE_AUTH) {
      await this.renew(socket, who, decoding.readVarString(decoder));
      return;
    }
    // The role a socket speaks with is only as current as its pass. One that wasn't renewed in time (the person
    // was removed, or their browser stopped renewing) is closed, and the browser reconnects with a fresh pass,
    // minted for whatever role they have now.
    if (!(who.expiresAt > Date.now())) {
      this.leave(socket);
      try {
        socket.close(4401, "Your pass to this file expired.");
      } catch {
        // Already closed.
      }
      return;
    }

    if (type === MESSAGE_SYNC) {
      const answer = answerSync(decoder, {
        doc: () => this.ensureDoc(),
        canEdit: canEdit(who.role),
        hasStored: () => this.hasChunks(),
        origin: socket,
      });
      if (answer.kind === "stored") this.sendStored(socket);
      else if (answer.message) socket.send(answer.message);
      return;
    }
    if (type === MESSAGE_AWARENESS && this.relaysPresence()) {
      const { out, clients } = relayAwareness(decodeAwarenessEntries(decoding.readVarUint8Array(decoder)), who);
      if (JSON.stringify(clients) !== JSON.stringify(who.clients)) socket.serializeAttachment({ ...who, clients });
      if (out.length) this.broadcast(awarenessMessage(out), socket);
    }
  }

  async webSocketClose(socket: WebSocket, code: number, reason: string) {
    this.leave(socket);
    try {
      socket.close(code === 1005 ? 1000 : code, reason);
    } catch {
      // Already closed.
    }
  }

  async webSocketError(socket: WebSocket) {
    this.leave(socket);
    try {
      socket.close(1011, "error");
    } catch {
      // Already closed.
    }
  }

  /**
   * A renewed pass from an open socket: from now on the socket speaks with its role (a demoted editor's writes
   * stop here) until its new expiry. A pass for another file or person is ignored, and the old one runs out.
   */
  private async renew(socket: WebSocket, who: SocketAttachment, token: string) {
    const fileId = this.meta("fileId") ?? "";
    const claims = await verifyRenewal(token, this.env.ROOM_TOKEN_SECRET ?? "", { fileId, userId: who.userId });
    if (!claims) return;
    const current = (socket.deserializeAttachment() as SocketAttachment | null) ?? who;
    socket.serializeAttachment({ ...current, role: claims.role, name: claims.name, expiresAt: claims.exp });
  }

  /** Tells everyone the socket's participants left, then lets the room react (afterLeave). */
  protected leave(socket: WebSocket) {
    const who = socket.deserializeAttachment() as SocketAttachment | null;
    const gone = goneEntries(who?.clients ?? {});
    if (who && gone.length) {
      socket.serializeAttachment({ ...who, clients: {} });
      this.broadcast(awarenessMessage(gone), socket);
    }
    this.afterLeave(socket);
  }

  /** Whether someone who can edit, and so undo, is in the room. Viewers and link visitors can't bring a fill back. */
  protected editorsIn(except?: unknown): boolean {
    return this.openSockets(except).some((socket) => {
      const who = socket.deserializeAttachment() as SocketAttachment | null;
      return !!who && canEdit(who.role);
    });
  }

  /** Link sharing was turned off: anonymous visitors leave now, and everyone sees them go. */
  protected closeVisitorSockets(): number {
    let closed = 0;
    for (const socket of this.ctx.getWebSockets()) {
      const who = socket.deserializeAttachment() as SocketAttachment | null;
      if (!who?.userId.startsWith("anon:")) continue;
      this.leave(socket);
      try {
        socket.close(4403, "This file isn't shared by link any more.");
      } catch {
        // Already closed.
      }
      closed++;
    }
    return closed;
  }

  /**
   * The file was deleted for good: everyone is disconnected and the room's storage wiped. Until this instance is
   * evicted it refuses new sockets, so a pass minted before the delete can't bring the doc back.
   */
  protected async wipe(): Promise<void> {
    this.purged = true;
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.close(4404, "This file was deleted.");
      } catch {
        // Already closed.
      }
    }
    await this.clearAlarm();
    await this.ctx.storage.deleteAll();
    this.metaCache.forget();
    // A blank doc that nothing persists: anything still running after the purge writes nowhere.
    this.loaded?.destroy();
    this.loaded = new Y.Doc();
    this.pendingRows = 0;
  }

  // ---- Meta and the one alarm every timed task shares ----

  protected meta(key: string): string | null {
    return this.metaCache.get(key);
  }

  /** Writes a meta value now (room-meta.ts set). */
  protected setMeta(key: string, value: string | null) {
    this.metaCache.set(key, value);
  }

  /**
   * Writes a meta value within a second, merged with the changes in between (room-meta.ts setSoon): for values every
   * edit moves along, like edit counts. A value appearing or going is written now.
   */
  protected setMetaSoon(key: string, value: string | null) {
    this.metaCache.setSoon(key, value);
  }

  /** Writes out every meta value set soon, before something reads storage directly. */
  protected flushMeta() {
    this.metaCache.flush();
  }

  /** Runs `task` at `at`, or sooner if it is already due sooner. Costs nothing when it is. */
  protected schedule(task: string, at: number) {
    const current = this.metaCache.due().get(task) ?? Number.POSITIVE_INFINITY;
    if (current <= at) return;
    this.setMeta(`due:${task}`, String(at));
    void this.armAlarm();
  }

  /**
   * Runs `task` at `at`, later or sooner than it was due: for tasks every change pushes back (debounced). Pushed
   * later it is written soon: a room evicted meanwhile runs it at the earlier time, which is harmless for a debounce.
   */
  protected reschedule(task: string, at: number) {
    const current = this.metaCache.due().get(task);
    if (current !== undefined && at > current) this.setMetaSoon(`due:${task}`, String(at));
    else this.setMeta(`due:${task}`, String(at));
    void this.armAlarm();
  }

  /** Sets the alarm for the next due task, only when it isn't already set for that time or sooner. */
  protected async armAlarm() {
    if (this.armedAt === undefined) {
      const current = await this.ctx.storage.getAlarm();
      // Another call may have set it while this one waited.
      if (this.armedAt === undefined) this.armedAt = current;
    }
    const next = this.metaCache.nextDue();
    if (!alarmNeeded(this.armedAt, next) || next === null) return;
    this.armedAt = next;
    await this.ctx.storage.setAlarm(next);
  }

  /** Deletes the alarm (freezing, wiping, emptying the room). */
  protected async clearAlarm() {
    this.armedAt = null;
    await this.ctx.storage.deleteAlarm();
  }

  async alarm() {
    // The alarm that woke the room is spent; whatever runs below sets the next one.
    this.armedAt = null;
    this.metaCache.flush();
    const now = Date.now();
    this.noteCrashedTasks(now);
    const due = [...this.metaCache.due()].filter(([, at]) => at <= now).map(([task]) => task);
    for (const task of due) {
      this.setMeta(`due:${task}`, null);
      if (crashedOut(this.meta(`crashes:${task}`), now)) {
        console.error(
          `${this.label}: ${task} skipped: it reset the room twice running out of memory. Trying again later.`,
        );
        continue;
      }
      // Marked, and on disk, before the work starts: a task the isolate dies under is found by the next alarm.
      this.setMeta(`running:${task}`, String(now));
      await this.ctx.storage.sync();
      try {
        if (task === "silent") this.closeSilent();
        else if (task === "compact") this.compactLog();
        else await this.runTask(task);
      } catch (error) {
        console.warn(`${this.label}: ${task} failed, retrying in a minute.`, error);
        this.schedule(task, Date.now() + 60_000);
      }
      this.setMeta(`running:${task}`, null);
      this.setMeta(`crashes:${task}`, null);
    }
    await this.armAlarm();
  }

  /**
   * A task still marked running started in an alarm that never finished: the isolate was reset under it, almost
   * always for running out of memory on a very big file. Such a reset drops every socket in the room, and the task
   * stayed due, so the next alarm ran it again and reset the room again: one file did so a hundred times an hour,
   * disconnecting everyone each time. Count it, and after CRASH_LIMIT in a row (crashedOut) the task waits out
   * CRASH_COOLDOWN_MS instead.
   */
  private noteCrashedTasks(now: number) {
    const running = this.ctx.storage.sql
      .exec<{ key: string }>("SELECT key FROM meta WHERE key LIKE 'running:%'")
      .toArray();
    for (const { key } of running) {
      const task = key.slice("running:".length);
      this.setMeta(key, null);
      const next = recordCrash(this.meta(`crashes:${task}`), now);
      this.setMeta(`crashes:${task}`, next);
      console.error(`${this.label}: the room was reset while ${task} ran (${next}).`);
      // Still worth doing once the cooldown passes (a version, a thumbnail): ask again then.
      this.schedule(task, now + CRASH_COOLDOWN_MS);
    }
  }
}
