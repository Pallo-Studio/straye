import {
  applyPublication,
  CanvasDoc,
  type PageMeta,
  type PageSnapshot,
  ShellDoc,
  type ShellSnapshot,
  shellFromSnapshot,
  toShellSnapshot,
} from "@straye/doc";
import * as Y from "yjs";
import { type AgentPresenceInput, awarenessMessage, queryAwarenessMessage } from "../sync/presence-wire";
import { AgentPresence } from "./agent-presence";
import { copyAssets, moveAssetUrls } from "./clone-assets";
import type { McpRoomCall } from "./mcp/room-rpc";
import type { RoomOutcome } from "./mcp/room-tools";
import { type Agent, WorkingIndicators } from "./mcp/working";
import { batches, indexPlan, likePattern, SEARCH_LIMIT, type StoredIndexRow } from "./page-index";
import { type ChangeOrigin, runShellMcp } from "./page-ops";
import { countEdit, mergeEdits } from "./page-publish";
import type { ShellOutline } from "./paged-mcp";
import {
  type PageRef,
  type PublishPayload,
  pageStub,
  type SavedVersion,
  type SearchHit,
  type ShellRpc,
  type ShellState,
  shellStub,
} from "./paged-rpc";
import { isRoomId } from "./room-routes";
import { docVersionKey } from "./room-versions";
import { AUTOSAVE_MS, editorOf, type SyncEnv, SyncRoom } from "./sync-room";
import { buildManifest, MANIFEST_FORMAT, manifestHash } from "./version-manifest";
import { RestoreRefused, type RestoreResult, restoreShellParts, restoreVersion } from "./version-restore";

// One FileShell per file (`shell:<fileId>`): the authority for the file's shell doc (packages/doc shell.ts:
// pages, tokens, libraries, mains, page meta and the token rename log), synced to every browser in the file with the
// same protocol and storage as any room (sync-room.ts). It also carries the whole file's presence, tagged by page,
// and agents' presence and working indicators, so a page's room never relays presence.
//
// Its SQLite also holds what isn't synced: node_pages (which page each node is on), search (names and text), and
// rooms (every page room the file has had, and when its page left the shell), which purge and versions walk one page
// at a time. Page rooms keep node_pages and search current when they publish (publishPage).

/** Edits reach Convex (Recents, "edited by") at most this often. */
const EDIT_REPORT_MS = 10_000;

type ShellEnv = SyncEnv & {
  CONVEX_SITE_URL?: string;
  INTERNAL_API_SECRET?: string;
  FILES?: R2Bucket;
  FILE_SHELL?: DurableObjectNamespace;
  PAGE_ROOM?: DurableObjectNamespace;
};

export class FileShell extends SyncRoom<ShellEnv> implements ShellRpc {
  protected readonly label = "FileShell";
  private agents: AgentPresence;
  /** Which nodes each MCP agent is working on, on which page; feeds its presence. */
  private indicators: WorkingIndicators;
  private shell: ShellDoc | null = null;

  constructor(ctx: DurableObjectState, env: ShellEnv) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS node_pages (id TEXT PRIMARY KEY, page_id TEXT NOT NULL)");
    sql.exec("CREATE INDEX IF NOT EXISTS node_pages_page ON node_pages (page_id)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS search (node_id TEXT PRIMARY KEY, page_id TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL)",
    );
    // Search reads by text, and a page's rows are found through node_pages: an index on search's page_id only cost a
    // billed write for every row written there.
    sql.exec("DROP INDEX IF EXISTS search_page");
    sql.exec("CREATE TABLE IF NOT EXISTS rooms (page_id TEXT PRIMARY KEY, deleted_at INTEGER)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS pending_moves (node_id TEXT PRIMARY KEY, from_page TEXT NOT NULL, to_page TEXT NOT NULL)",
    );
    this.agents = new AgentPresence(sql, {
      broadcast: (message) => this.broadcast(message),
      scheduleRenewal: (at) => this.schedule("presence", at),
    });
    this.indicators = new WorkingIndicators(sql, (key, state) => this.agents.set(key, state));
  }

  /** The shell doc as a ShellDoc, made once per loaded doc. */
  private shellDoc(): ShellDoc {
    const doc = this.ensureDoc();
    if (this.shell?.ydoc !== doc) this.shell = new ShellDoc(doc);
    return this.shell;
  }

  private remember(fileId: string) {
    if (this.purged) throw new Error("This file was deleted.");
    if (fileId && this.meta("fileId") !== fileId) this.setMeta("fileId", fileId);
  }

  private pageRoom(pageId: string) {
    const fileId = this.meta("fileId");
    if (!this.env.PAGE_ROOM || !fileId) throw new Error("FileShell: PAGE_ROOM or the file id is missing.");
    return pageStub(this.env.PAGE_ROOM, fileId, pageId);
  }

  // ---- Hooks ----

  /** A brand-new file gets its first page here, on the server. */
  protected docLoaded(doc: Y.Doc) {
    const shell = new ShellDoc(doc);
    this.shell = shell;
    if (shell.pagesArray.length === 0) {
      const writer = new CanvasDoc(new Y.Doc(), { shell, origin: "init" });
      writer.ensurePage();
      writer.dispose();
    }
    this.syncRooms();
  }

  protected afterUpdate(_update: Uint8Array, origin: unknown) {
    if (origin === "init") return;
    this.syncRooms();
    // Page rooms count their own edits (publishPage); imports and clones aren't edits.
    if (origin === "publish" || origin === "import" || origin === "clone") return;
    const userId = editorOf(origin);
    this.noteEdits(countEdit({}, userId));
    if (userId) this.noteEdit(userId, Date.now());
  }

  protected greet(socket: WebSocket) {
    const agents = this.agents.entries();
    if (agents.length) socket.send(awarenessMessage(agents));
    this.broadcast(queryAwarenessMessage(), socket);
  }

  /** Everyone in a file is on its shell, so the last one leaving saves a version. */
  protected afterLeave(socket: WebSocket) {
    if (this.openSockets(socket).length === 0 && this.meta("dirty")) this.schedule("snapshot", Date.now());
  }

  protected async runTask(task: string) {
    if (task === "report") await this.report();
    else if (task === "snapshot") await this.autosave();
    else if (task === "presence") this.agents.renew();
    else if (task === "working") this.expireWorking();
  }

  /** Keeps `rooms` in step with the shell's pages: a page that left is marked, one that came back unmarked. */
  private syncRooms() {
    const sql = this.ctx.storage.sql;
    const pages = new Set(
      this.shellDoc()
        .pages()
        .map((page) => page.id),
    );
    const rows = sql
      .exec<{ page_id: string; deleted_at: number | null }>("SELECT page_id, deleted_at FROM rooms")
      .toArray();
    const known = new Map(rows.map((row) => [row.page_id, row.deleted_at]));
    for (const pageId of pages) {
      if (!known.has(pageId)) sql.exec("INSERT INTO rooms (page_id, deleted_at) VALUES (?, NULL)", pageId);
      else if (known.get(pageId) !== null) sql.exec("UPDATE rooms SET deleted_at = NULL WHERE page_id = ?", pageId);
    }
    for (const [pageId, deletedAt] of known)
      if (!pages.has(pageId) && deletedAt === null)
        sql.exec("UPDATE rooms SET deleted_at = ? WHERE page_id = ?", Date.now(), pageId);
  }

  /** Every page room the file has had, live pages first in the shell's order. */
  private roomIds(): string[] {
    const rows = this.ctx.storage.sql.exec<{ page_id: string }>("SELECT page_id FROM rooms").toArray();
    const pages = this.loaded
      ? this.shellDoc()
          .pages()
          .map((page) => page.id)
      : [];
    return [...new Set([...pages, ...rows.map((row) => row.page_id)])];
  }

  // ---- Sockets and the Worker's requests ----

  async fetch(request: Request): Promise<Response> {
    const fileId = request.headers.get("X-Room-File") ?? "";
    if (fileId) this.setMeta("fileId", fileId);
    const path = new URL(request.url).pathname;
    if (path === "/purge" && request.method === "POST") {
      await this.purge();
      return Response.json({ ok: true });
    }
    if (path === "/close-visitors" && request.method === "POST")
      return Response.json({ ok: true, closed: await this.closeVisitors() });
    if (this.purged) return new Response("This file was deleted.", { status: 410 });

    if (path.endsWith("/versions")) {
      if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
      const body = (await request.json().catch(() => ({}))) as { name?: unknown };
      const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
      if (!name) return Response.json({ ok: false, error: "Give the version a name." }, { status: 400 });
      const saved = await this.saveVersion({ name, by: request.headers.get("X-Room-User") ?? "" });
      return Response.json({ ok: true, ...saved });
    }

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket", { status: 426 });
    }
    const page = request.headers.get("X-Room-Page") ?? "";
    return this.acceptSocket(request, { ...this.socketIdentity(request), ...(isRoomId(page) ? { page } : {}) });
  }

  // ---- RPCs for page rooms ----

  async shellState(fileId: string, known?: string): Promise<ShellState> {
    this.remember(fileId);
    const shell = this.shellDoc();
    const version = await docVersionKey(shell.ydoc);
    if (known === version) return { version, snapshot: null };
    // Page meta stays here: a page's room doesn't need every other page's, and it can be the biggest part.
    return { version, snapshot: { ...toShellSnapshot(shell), pageMeta: {} } };
  }

  async registerPage(fileId: string, pageId: string): Promise<void> {
    this.remember(fileId);
    if (!isRoomId(pageId)) return;
    const live = this.shellDoc()
      .pages()
      .some((page) => page.id === pageId);
    this.ctx.storage.sql.exec(
      "INSERT OR IGNORE INTO rooms (page_id, deleted_at) VALUES (?, ?)",
      pageId,
      live ? null : Date.now(),
    );
  }

  /**
   * A page's room telling the shell about itself (debounced, about a second after its edits): its mains and meta go
   * into the shell doc (synced to every browser), its index rows into node_pages and search, and its edits count
   * toward the next version and Convex's Recents. A page the shell no longer lists is ignored.
   */
  async publishPage(fileId: string, pageId: string, payload: PublishPayload): Promise<void> {
    this.remember(fileId);
    await this.registerPage(fileId, pageId);
    const shell = this.shellDoc();
    if (!shell.pages().some((page) => page.id === pageId)) return;
    applyPublication(shell, pageId, payload.publication, "publish");
    this.applyIndex(pageId, payload.index);
    if (Object.keys(payload.edits).length) this.noteEdits(payload.edits);
    if (payload.lastEdit) this.noteEdit(payload.lastEdit.userId, payload.lastEdit.at);
  }

  /** Writes only the index rows that differ from what the shell holds (indexPlan): an unchanged page writes none. */
  private applyIndex(pageId: string, index: PublishPayload["index"]) {
    const sql = this.ctx.storage.sql;
    const stored = index.full
      ? this.storedRows("n.page_id = ?", [pageId])
      : this.storedRowsFor([...index.rows.map((row) => row.nodeId), ...index.removed]);
    const plan = indexPlan(pageId, index, stored);
    if (!plan.pages.length && !plan.search.length && !plan.remove.length) return;
    this.ctx.storage.transactionSync(() => {
      for (const id of plan.remove) {
        sql.exec("DELETE FROM node_pages WHERE id = ?", id);
        sql.exec("DELETE FROM search WHERE node_id = ?", id);
      }
      // Upserts, not INSERT OR REPLACE: a replace deletes the row and inserts it again, two writes and their indexes.
      for (const id of plan.pages)
        sql.exec(
          "INSERT INTO node_pages (id, page_id) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET page_id = excluded.page_id",
          id,
          pageId,
        );
      for (const row of plan.search)
        sql.exec(
          "INSERT INTO search (node_id, page_id, name, text) VALUES (?, ?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET page_id = excluded.page_id, name = excluded.name, text = excluded.text",
          row.nodeId,
          pageId,
          row.name,
          row.text,
        );
    });
  }

  /** node_pages rows matching `where` (on alias n), with each node's search row. Reads cost far less than writes. */
  private storedRows(where: string, binds: string[]): Map<string, StoredIndexRow> {
    const out = new Map<string, StoredIndexRow>();
    const rows = this.ctx.storage.sql
      .exec<{ id: string; page_id: string; name: string | null; text: string | null }>(
        `SELECT n.id, n.page_id, s.name, s.text FROM node_pages n LEFT JOIN search s ON s.node_id = n.id WHERE ${where}`,
        ...binds,
      )
      .toArray();
    for (const row of rows) out.set(row.id, { pageId: row.page_id, name: row.name, text: row.text });
    return out;
  }

  private storedRowsFor(nodeIds: string[]): Map<string, StoredIndexRow> {
    const out = new Map<string, StoredIndexRow>();
    for (const batch of batches([...new Set(nodeIds)]))
      for (const [id, row] of this.storedRows(`n.id IN (${batch.map(() => "?").join(",")})`, batch)) out.set(id, row);
    return out;
  }

  private lookup(nodeIds: string[]): Map<string, string> {
    const out = new Map<string, string>();
    for (const batch of batches(nodeIds)) {
      const rows = this.ctx.storage.sql
        .exec<{ id: string; page_id: string }>(
          `SELECT id, page_id FROM node_pages WHERE id IN (${batch.map(() => "?").join(",")})`,
          ...batch,
        )
        .toArray();
      for (const row of rows) out.set(row.id, row.page_id);
    }
    return out;
  }

  // ---- RPCs for the Worker and the MCP server ----

  /** The page each node is on, for nodes on a page the file still has. Ids the shell doesn't know are left out. */
  async locate(fileId: string, nodeIds: string[]): Promise<Map<string, string>> {
    this.remember(fileId);
    const live = this.livePages();
    const out = new Map<string, string>();
    for (const [id, pageId] of this.lookup(nodeIds)) if (live.has(pageId)) out.set(id, pageId);
    return out;
  }

  /** Pages whose indexed text starts with `prefix` (find_nodes over the whole file looks only at those). */
  async textPages(fileId: string, prefix: string): Promise<string[]> {
    this.remember(fileId);
    const clean = prefix.slice(0, 100);
    if (!clean) return [];
    const live = this.livePages();
    return this.ctx.storage.sql
      .exec<{ page_id: string }>(
        "SELECT DISTINCT page_id FROM search WHERE text LIKE ? ESCAPE '\\'",
        `${clean.replace(/[\\%_]/g, (char) => `\\${char}`)}%`,
      )
      .toArray()
      .map((row) => row.page_id)
      .filter((pageId) => live.has(pageId));
  }

  /** The pages and every page's meta: what the MCP server reads of the file before opening a page. */
  async outline(fileId: string): Promise<ShellOutline> {
    this.remember(fileId);
    const shell = this.shellDoc();
    const pageMeta: Record<string, PageMeta> = {};
    for (const page of shell.pages()) {
      const meta = shell.pageMeta(page.id);
      if (meta) pageMeta[page.id] = meta;
    }
    return { pages: shell.pages(), pageMeta };
  }

  /** An MCP shell tool (tokens, pages, the components index), as the agent, on the shell doc (page-ops.ts). */
  async mcp(fileId: string, call: McpRoomCall): Promise<RoomOutcome> {
    this.remember(fileId);
    return runShellMcp(this.shellDoc(), call);
  }

  /** What an agent touched on a page, for its working indicator: its presence names the page (mcp/working.ts). */
  async working(
    fileId: string,
    agent: Agent,
    pageId: string | null,
    touched: string[],
    release: string[] | "all" | undefined,
  ): Promise<void> {
    this.remember(fileId);
    this.indicators.record(agent, touched, release, Date.now(), pageId);
    this.expireWorking();
  }

  // An agent's move between pages writes the target page, then deletes from the source. Noted here in between, so a
  // move cut short (the source never let go) is finished by the next move of the same layer (paged-mcp.ts).

  async pendingMoves(fileId: string, nodeIds: string[]): Promise<Map<string, { from: string; to: string }>> {
    this.remember(fileId);
    const out = new Map<string, { from: string; to: string }>();
    for (const batch of batches(nodeIds)) {
      const rows = this.ctx.storage.sql
        .exec<{ node_id: string; from_page: string; to_page: string }>(
          `SELECT node_id, from_page, to_page FROM pending_moves WHERE node_id IN (${batch.map(() => "?").join(",")})`,
          ...batch,
        )
        .toArray();
      for (const row of rows) out.set(row.node_id, { from: row.from_page, to: row.to_page });
    }
    return out;
  }

  async noteMoves(fileId: string, nodeIds: string[], from: string, to: string): Promise<void> {
    this.remember(fileId);
    for (const id of nodeIds)
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO pending_moves (node_id, from_page, to_page) VALUES (?, ?, ?)",
        id,
        from,
        to,
      );
  }

  async clearMoves(fileId: string, nodeIds: string[]): Promise<void> {
    this.remember(fileId);
    for (const id of nodeIds) this.ctx.storage.sql.exec("DELETE FROM pending_moves WHERE node_id = ?", id);
  }

  /**
   * Detaches every instance of `refs` on these pages, one page room at a time: applying or removing a library, so
   * pages the person's browser hasn't loaded keep what they showed. Returns how many each page detached.
   */
  async detachRefs(
    fileId: string,
    refs: string[],
    pageIds: string[],
    by: ChangeOrigin,
  ): Promise<Record<string, number>> {
    this.remember(fileId);
    const live = this.livePages();
    const out: Record<string, number> = {};
    for (const pageId of pageIds) {
      if (!live.has(pageId)) continue;
      out[pageId] = await this.pageRoom(pageId).detachRefs({ fileId, pageId }, refs, by);
    }
    return out;
  }

  /**
   * Restores a saved version on the server, page by page, after saving the file as it is now as "Before restore"
   * (version-restore.ts). `by` is the person restoring, credited with the change.
   */
  async restoreVersion(fileId: string, key: string, by: string): Promise<RestoreResult> {
    this.remember(fileId);
    const bucket = this.env.FILES;
    if (!bucket) throw new Error("FileShell: FILES is missing.");
    const prefix = `snapshots/${fileId}/`;
    if (!key.startsWith(prefix) || !/^\d+-[a-f0-9]{16}\.json$/.test(key.slice(prefix.length)))
      throw new RestoreRefused("That isn't one of this file's versions.");
    const origin: ChangeOrigin = { userId: by };
    return restoreVersion(key, {
      read: async (at) => {
        const head = await bucket.head(at);
        if (!head) return null;
        return {
          size: head.size,
          manifest: head.customMetadata?.format === MANIFEST_FORMAT,
          json: async () => (await bucket.get(at))?.json(),
        };
      },
      readPage: async (at) => {
        if (!at.startsWith(`${prefix}pages/`)) return null;
        const page = (await (await bucket.get(at))?.json()) as PageSnapshot | undefined;
        return page && page.format === 2 && Array.isArray(page.nodes) ? page : null;
      },
      saveBefore: () => this.saveVersion({ name: "Before restore", by }),
      restoreShell: async (parts) => restoreShellParts(this.shellDoc(), parts, origin),
      restorePage: async (pageId, nodes) => {
        await this.pageRoom(pageId).restorePage({ fileId, pageId }, nodes, origin);
      },
    });
  }

  async search(fileId: string, query: string, limit = SEARCH_LIMIT): Promise<SearchHit[]> {
    this.remember(fileId);
    const pattern = likePattern(query);
    if (!pattern) return [];
    const live = this.livePages();
    return this.ctx.storage.sql
      .exec<{ node_id: string; page_id: string; name: string; text: string }>(
        "SELECT node_id, page_id, name, text FROM search WHERE name LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\' LIMIT ?",
        pattern,
        pattern,
        Math.min(Math.max(1, limit), SEARCH_LIMIT) * 4,
      )
      .toArray()
      .filter((row) => live.has(row.page_id))
      .slice(0, Math.min(Math.max(1, limit), SEARCH_LIMIT))
      .map((row) => ({ nodeId: row.node_id, pageId: row.page_id, name: row.name, text: row.text }));
  }

  private livePages(): Set<string> {
    return new Set(
      this.shellDoc()
        .pages()
        .map((page) => page.id),
    );
  }

  async pageMeta(fileId: string, pageId?: string): Promise<PageMeta | Record<string, PageMeta> | null> {
    this.remember(fileId);
    const shell = this.shellDoc();
    if (pageId !== undefined) return shell.pageMeta(pageId);
    return Object.fromEntries(
      shell.pages().flatMap((page) => {
        const meta = shell.pageMeta(page.id);
        return meta ? [[page.id, meta]] : [];
      }),
    );
  }

  async pagesUsing(fileId: string, refs: string[]): Promise<string[]> {
    this.remember(fileId);
    return this.shellDoc().pagesUsing(refs);
  }

  /**
   * Fills a shell that holds no file yet (only the first page a new file gets) from a shell snapshot, when cloning a
   * file. False when the shell already holds a file, so this can never overwrite work.
   */
  async import(fileId: string, snapshot: ShellSnapshot, origin: "import" | "clone" = "import"): Promise<boolean> {
    this.remember(fileId);
    const shell = this.shellDoc();
    if (!this.emptyShell(shell)) return false;
    const filled = shellFromSnapshot(snapshot);
    const update = Y.encodeStateAsUpdate(filled.ydoc);
    filled.ydoc.destroy();
    shell.ydoc.transact(() => {
      shell.pagesArray.delete(0, shell.pagesArray.length);
      Y.applyUpdate(shell.ydoc, update, origin);
    }, origin);
    return true;
  }

  private emptyShell(shell: ShellDoc): boolean {
    return shell.mainsMap.size === 0 && shell.pageMetaMap.size === 0 && shell.pagesArray.length <= 1;
  }

  async exportSnapshot(fileId: string): Promise<ShellSnapshot> {
    this.remember(fileId);
    return toShellSnapshot(this.shellDoc());
  }

  /**
   * Fills this (empty) file from another file, room to room and one page at a time: the shell first, then each
   * page's nodes from its room into the copy's. Uploads are copied under the copy's prefix (clone-assets.ts).
   */
  async cloneFrom(fileId: string, sourceFileId: string): Promise<boolean> {
    this.remember(fileId);
    const { FILE_SHELL, PAGE_ROOM, FILES } = this.env;
    if (!FILE_SHELL || !PAGE_ROOM) throw new Error("FileShell: FILE_SHELL or PAGE_ROOM is missing.");
    if (!this.emptyShell(this.shellDoc())) return false;
    const source = await shellStub(FILE_SHELL, sourceFileId).exportSnapshot(sourceFileId);
    const moved = moveAssetUrls(JSON.stringify(source), sourceFileId, fileId);
    const copied = new Set<string>();
    const copy = async (names: string[]) => {
      const fresh = names.filter((name) => !copied.has(name));
      if (!fresh.length) return;
      if (!FILES) throw new Error("FileShell: FILES is missing, so the copy's images can't be copied.");
      await copyAssets(FILES, sourceFileId, fileId, fresh);
      for (const name of fresh) copied.add(name);
    };
    await copy(moved.assets);
    if (!(await this.import(fileId, JSON.parse(moved.json) as ShellSnapshot, "clone"))) return false;
    for (const page of source.pages) {
      const ref: PageRef = { fileId: sourceFileId, pageId: page.id };
      const nodes = await pageStub(PAGE_ROOM, sourceFileId, page.id).exportSnapshot(ref);
      const pageMoved = moveAssetUrls(JSON.stringify(nodes), sourceFileId, fileId);
      await copy(pageMoved.assets);
      await this.pageRoom(page.id).import({ fileId, pageId: page.id }, JSON.parse(pageMoved.json));
    }
    return true;
  }

  async setAgentPresence(key: string, state: AgentPresenceInput | null): Promise<void> {
    if (this.purged) return;
    this.agents.set(key, state);
  }

  private expireWorking() {
    const next = this.indicators.expire();
    if (next) this.schedule("working", next);
  }

  /** Link sharing was turned off: anonymous visitors leave the shell and every page room, one room at a time. */
  async closeVisitors(): Promise<number> {
    let closed = this.closeVisitorSockets();
    if (!this.env.PAGE_ROOM || !this.meta("fileId")) return closed;
    for (const pageId of this.roomIds()) closed += await this.pageRoom(pageId).closeVisitors();
    return closed;
  }

  /** The file was deleted for good: every page room is wiped, one at a time, then the shell itself. */
  async purge(): Promise<void> {
    if (this.env.PAGE_ROOM && this.meta("fileId"))
      for (const pageId of this.roomIds()) await this.pageRoom(pageId).purge();
    await this.wipe();
    this.shell = null;
  }

  // ---- Version history (format 2: a manifest of page snapshots, version-manifest.ts) ----

  private noteEdits(edits: Record<string, number>) {
    const dirty = mergeEdits(JSON.parse(this.meta("dirty") ?? "{}") as Record<string, number>, edits);
    this.setMetaSoon("dirty", JSON.stringify(dirty));
    this.schedule("snapshot", Date.now() + AUTOSAVE_MS);
  }

  private async autosave() {
    if (!this.meta("dirty")) return;
    await this.saveVersion({});
  }

  async manifestVersion(fileId: string, options: { name?: string; by?: string } = {}): Promise<SavedVersion> {
    this.remember(fileId);
    const name = options.name?.trim().slice(0, 80) || undefined;
    return this.saveVersion({ ...(name ? { name } : {}), ...(options.by ? { by: options.by } : {}) });
  }

  /**
   * Writes the file as it is now: each page's room stores its page snapshot (one page at a time, reusing the key of
   * an unchanged page), then the manifest goes to R2 and is recorded in Convex as any version is. An autosave of
   * exactly what the last version holds is skipped.
   */
  private async saveVersion({ name, by }: { name?: string; by?: string }): Promise<SavedVersion> {
    const fileId = this.meta("fileId");
    const base = this.env.CONVEX_SITE_URL?.trim().replace(/\/+$/, "");
    const secret = this.env.INTERNAL_API_SECRET?.trim();
    const bucket = this.env.FILES;
    if (!fileId || !base || !secret || !bucket || !this.env.PAGE_ROOM) {
      throw new Error("FileShell: the file id, CONVEX_SITE_URL, INTERNAL_API_SECRET, FILES or PAGE_ROOM is missing.");
    }
    const sent = this.meta("dirty");
    const shell = toShellSnapshot(this.shellDoc());
    const { manifest, bytes } = await buildManifest(shell, (pageId) =>
      this.pageRoom(pageId).saveVersionPage({ fileId, pageId }),
    );
    const body = new TextEncoder().encode(JSON.stringify(manifest));
    const hash = await manifestHash(body);
    if (!name && hash === this.meta("versionVector")) {
      if (this.meta("dirty") === sent) {
        this.setMeta("dirty", null);
        this.setMeta("due:snapshot", null);
      }
      return null;
    }
    const dirty = JSON.parse(sent ?? "{}") as Record<string, number>;
    const editors = Object.entries(dirty)
      .filter(([userId]) => userId)
      .map(([userId, edits]) => ({ userId, edits }));
    const createdAt = Date.now();
    const key = `snapshots/${fileId}/${createdAt}-${randomHex(8)}.json`;
    this.setMeta("versionVector", hash);
    try {
      await bucket.put(key, body, {
        httpMetadata: { contentType: "application/json" },
        customMetadata: { fileId, format: MANIFEST_FORMAT },
      });
      const response = await fetch(`${base}/rooms/snapshot`, {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          fileId,
          key,
          createdAt,
          editors,
          name: name ?? null,
          namedBy: by ?? null,
          bytes: body.byteLength + bytes,
        }),
      });
      if (!response.ok) {
        await bucket.delete(key);
        throw new Error(`Recording the version failed: ${response.status} ${await response.text()}`);
      }
      if (this.meta("dirty") === sent) {
        this.setMeta("dirty", null);
        this.setMeta("due:snapshot", null);
      }
      const { versionId } = (await response.json()) as { versionId: string };
      return { versionId, key, createdAt };
    } catch (error) {
      if (this.meta("versionVector") === hash) this.setMeta("versionVector", null);
      throw error;
    }
  }

  // ---- Telling Convex about edits, throttled ----

  private noteEdit(userId: string, at: number) {
    this.setMetaSoon("pendingEdit", JSON.stringify({ userId, at }));
    this.schedule("report", Date.now() + EDIT_REPORT_MS);
  }

  private async report() {
    const pending = this.meta("pendingEdit");
    const fileId = this.meta("fileId");
    if (!pending || !fileId) return;
    const base = this.env.CONVEX_SITE_URL?.trim().replace(/\/+$/, "");
    const secret = this.env.INTERNAL_API_SECRET?.trim();
    if (!base || !secret) {
      console.warn("FileShell: CONVEX_SITE_URL or INTERNAL_API_SECRET is not set; edits are not reported.");
      return;
    }
    const { userId, at } = JSON.parse(pending) as { userId: string; at: number };
    const response = await fetch(`${base}/rooms/edited`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ fileId, userId, at }),
    });
    if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
    if (this.meta("pendingEdit") === pending) this.setMeta("pendingEdit", null);
    else this.schedule("report", Date.now() + EDIT_REPORT_MS);
  }
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
