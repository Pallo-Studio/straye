import {
  CanvasDoc,
  catchUpRenames,
  docFromNodes,
  markRenamesCaughtUp,
  type NodeData,
  type NodeSpec,
  type PageSnapshot,
  pagePublication,
  refreshShell,
  type ShellDoc,
  shellFromSnapshot,
  toPageSnapshot,
} from "@straye/doc";
import * as Y from "yjs";
import { THUMBNAIL_FORMAT } from "../page-thumbnail";
import { thumbnailImage } from "./mcp/browser";
import { RENDER_TOKEN_TTL_MS, signRenderToken } from "./mcp/render-token";
import {
  type McpRoomCall,
  outlineTextWithTeamFonts,
  type RenderFont,
  renderRoomHtml,
  storeDataUrl,
} from "./mcp/room-rpc";
import type { RoomOutcome } from "./mcp/room-tools";
import { indexDiff } from "./page-index";
import {
  type ChangeOrigin,
  copyForDuplicate,
  type DuplicateCopy,
  detachRefs,
  type MoveTarget,
  pageCommentContext,
  type Received,
  receiveDuplicate,
  receiveMove,
  releaseMove,
  restorePageNodes,
  runPageMcp,
  takeForMove,
} from "./page-ops";
import { countEdit, IDLE_UNLOAD_MS, idleAction, publishDueAt } from "./page-publish";
import type { CommentRead } from "./paged-mcp";
import { type PageRef, type PageRpc, shellStub } from "./paged-rpc";
import { roomDrawsThumbnailFor, THUMBNAIL_GAP_MS, thumbnailDueAt, thumbnailPage } from "./room-thumbnail";
import { saveThumbnail, type ThumbnailResult } from "./rooms";
import { editorOf, type SyncEnv, SyncRoom } from "./sync-room";
import { type PageVersion, savePageVersion } from "./version-manifest";

// One PageRoom per page of a file (`page:<fileId>:<pageId>`): the authority for that page's doc (only its
// nodes), synced to the browsers that have the page open with the same protocol and storage as any room
// (sync-room.ts). Presence isn't here: the file's shell carries it for every page (file-shell.ts).
//
// The shell, inside a page room: a read-only copy, built from a ShellSnapshot the room asks its FileShell for
// (shellState) whenever it needs the shell, and refreshed in place only when the shell's version moved. It carries
// no page meta and no history, so it costs the room little memory, and every shell write goes through the
// FileShell itself (browsers write the shell over their shell socket). The other choice, a synced copy of the shell
// doc, would follow changes without asking, but holds the shell's history and every page's meta in every page room.
//
// Rooms of one class can share an isolate and its 128 MB, so a page room lets go of its doc when idle: a minute
// after its last socket left, or straight after an RPC when nobody is on the page (page-publish.ts idleAction).
// About a second after edits it publishes its meta, mains and index rows to the shell (publishPage), and it catches
// up on token renames made elsewhere first (paged.ts catchUpRenames).

/** Edits reach the shell no later than this after a failed publish. */
const PUBLISH_RETRY_MS = 60_000;

type PageEnv = SyncEnv & {
  CONVEX_SITE_URL?: string;
  INTERNAL_API_SECRET?: string;
  FILES?: R2Bucket;
  BROWSER?: Fetcher;
  FILE_SHELL?: DurableObjectNamespace;
};

/** Origins that change the page without being anyone's edit. */
const NOT_EDITS = new Set<unknown>(["init", "import", "clone", "renames"]);

export class PageRoom extends SyncRoom<PageEnv> implements PageRpc {
  protected readonly label = "PageRoom";
  /** The room's copy of its shell, and the version it was made from. */
  private copy: { shell: ShellDoc; version: string } | null = null;
  /** The page doc opened on the copy, made once per loaded doc. */
  private canvas: CanvasDoc | null = null;
  /** Nodes changed since the last publish; "all" once the doc was (re)loaded and the room lost track. */
  private dirty: Set<string> | "all" = "all";
  /** RPCs and alarm tasks still running: the doc stays while any do. */
  private busy = 0;

  // ---- Which page this is ----

  private ref(): PageRef | null {
    const fileId = this.meta("fileId");
    const pageId = this.meta("pageId");
    return fileId && pageId ? { fileId, pageId } : null;
  }

  private remember(ref: PageRef) {
    if (this.purged) throw new Error("This file was deleted.");
    if (this.meta("fileId") !== ref.fileId) this.setMeta("fileId", ref.fileId);
    if (this.meta("pageId") !== ref.pageId) this.setMeta("pageId", ref.pageId);
  }

  // ---- Hooks ----

  protected docLoaded(doc: Y.Doc) {
    this.dirty = "all";
    const nodes = doc.getMap("nodes");
    nodes.observeDeep((events) => {
      const dirty = this.dirty;
      if (dirty === "all") return;
      for (const event of events) {
        if (event.target === nodes) for (const key of event.changes.keys.keys()) dirty.add(key);
        else if (typeof event.path[0] === "string") dirty.add(event.path[0]);
      }
    });
  }

  protected afterUpdate(_update: Uint8Array, origin: unknown) {
    if (origin === "init") return;
    const edit = !NOT_EDITS.has(origin);
    if (edit) {
      // Written at once when there were none, then at most once a second (sync-room.ts setMetaSoon): a drag's
      // pointer moves don't each cost a meta write before the room can send anything.
      const userId = editorOf(origin);
      this.setMetaSoon("edits", JSON.stringify(countEdit(JSON.parse(this.meta("edits") ?? "{}"), userId)));
      if (userId) this.setMetaSoon("lastEdit", JSON.stringify({ userId, at: Date.now() }));
    }
    this.queuePublish();
    if (edit && this.meta("firstPage") === "1" && roomDrawsThumbnailFor(origin, origin instanceof WebSocket))
      this.queueThumbnail();
  }

  protected relaysPresence(): boolean {
    return false;
  }

  /** The last socket left: the doc goes a minute later unless someone comes back. */
  protected afterLeave(socket: WebSocket) {
    const others = this.ctx.getWebSockets().some((open) => open !== socket && open.readyState === WebSocket.OPEN);
    if (others) return;
    this.setMeta("lastLeftAt", String(Date.now()));
    this.schedule("unload", Date.now() + IDLE_UNLOAD_MS);
  }

  protected async runTask(task: string) {
    this.busy++;
    try {
      if (task === "publish") await this.publishNow();
      else if (task === "thumbnail") await this.drawThumbnail();
    } finally {
      this.busy--;
    }
    await this.settle();
  }

  // ---- Sockets and the Worker's requests ----

  async fetch(request: Request): Promise<Response> {
    const fileId = request.headers.get("X-Room-File") ?? "";
    const pageId = request.headers.get("X-Room-Page") ?? "";
    const path = new URL(request.url).pathname;
    if (path === "/purge" && request.method === "POST") {
      await this.purge();
      return Response.json({ ok: true });
    }
    if (path === "/close-visitors" && request.method === "POST")
      return Response.json({ ok: true, closed: await this.closeVisitors() });
    if (this.purged) return new Response("This file was deleted.", { status: 410 });
    if (!fileId || !pageId) return new Response("Which page?", { status: 400 });
    this.remember({ fileId, pageId });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket", { status: 426 });
    }
    const response = this.acceptSocket(request, this.socketIdentity(request));
    // Someone opened the page: it catches up on renames and the shell gets its full index, a second from now.
    this.queuePublish();
    return response;
  }

  // ---- The shell copy and the page doc ----

  /** The page doc, opened on a copy of the shell that is current as of now. */
  private async pageDoc(ref: PageRef): Promise<CanvasDoc> {
    const namespace = this.env.FILE_SHELL;
    if (!namespace) throw new Error("PageRoom: FILE_SHELL is missing.");
    const doc = this.ensureDoc();
    const state = await shellStub(namespace, ref.fileId).shellState(ref.fileId, this.copy?.version);
    if (this.loaded !== doc) throw new Error("PageRoom: the page's doc was let go during a call.");
    if (state.snapshot) {
      if (this.copy) {
        refreshShell(this.copy.shell, state.snapshot);
        this.copy.version = state.version;
      } else this.copy = { shell: shellFromSnapshot(state.snapshot), version: state.version };
    }
    const copy = this.copy;
    if (!copy) throw new Error("PageRoom: the shell sent nothing.");
    this.setMeta("firstPage", copy.shell.pages()[0]?.id === ref.pageId ? "1" : null);
    if (this.canvas?.ydoc !== doc || this.canvas.shell !== copy.shell) {
      this.canvas?.dispose();
      this.canvas = new CanvasDoc(doc, { shell: copy.shell, pageId: ref.pageId, origin: "renames" });
    }
    return this.canvas;
  }

  /** Lets go of the doc, the page doc on it and the shell copy. */
  private dropDoc() {
    this.canvas?.dispose();
    this.canvas = null;
    this.copy?.shell.ydoc.destroy();
    this.copy = null;
    this.dirty = "all";
    this.unloadDoc();
  }

  /** Runs an RPC with the doc kept for it, then lets the doc go if nobody is on the page. */
  private async rpc<T>(ref: PageRef, run: () => Promise<T>): Promise<T> {
    this.remember(ref);
    this.busy++;
    try {
      return await run();
    } finally {
      this.busy--;
      await this.settle();
    }
  }

  /** Unloads the doc when idleAction says so, publishing first anything still waiting. Never throws. */
  private async settle() {
    try {
      const decide = () =>
        idleAction({
          loaded: !!this.loaded,
          sockets: this.ctx.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN).length,
          busy: this.busy,
          lastLeftAt: Number(this.meta("lastLeftAt")) || null,
          now: Date.now(),
        });
      let action = decide();
      if (action.kind === "later") this.schedule("unload", action.at);
      if (action.kind !== "unload") return;
      if (this.meta("due:publish")) {
        this.busy++;
        try {
          await this.publishNow();
        } finally {
          this.busy--;
        }
        action = decide();
        if (action.kind !== "unload") return;
      }
      this.dropDoc();
    } catch (error) {
      console.warn("PageRoom: keeping the doc, its last publish failed.", error);
    }
  }

  // ---- Publishing to the shell ----

  private queuePublish() {
    const now = Date.now();
    const since = Number(this.meta("publishSince")) || null;
    if (!since) this.setMeta("publishSince", String(now));
    this.reschedule("publish", publishDueAt({ now, pendingSince: since }));
  }

  /**
   * Tells the shell about the page: first the renames it owes are applied, then its meta, its mains that differ from
   * the shell's, its index rows (every node after a load, else the changed ones), and the edits since last time.
   */
  private async publishNow() {
    const ref = this.ref();
    const namespace = this.env.FILE_SHELL;
    if (!ref || !namespace) return;
    const page = await this.pageDoc(ref);
    catchUpRenames(page);
    const copy = this.copy as { shell: ShellDoc };
    const dirty = this.dirty;
    this.dirty = new Set();
    const index = indexDiff(dirty, {
      pageId: ref.pageId,
      read: (id) => page.rawNode(id),
      ids: () => page.nodesMap.keys(),
    });
    const edits = this.meta("edits");
    const lastEdit = this.meta("lastEdit");
    // Cleared before the call: edits that land meanwhile book the next publish.
    this.setMeta("publishSince", null);
    this.setMeta("due:publish", null);
    try {
      await shellStub(namespace, ref.fileId).publishPage(ref.fileId, ref.pageId, {
        publication: pagePublication(copy.shell, page, ref.pageId),
        index,
        edits: JSON.parse(edits ?? "{}") as Record<string, number>,
        lastEdit: lastEdit ? (JSON.parse(lastEdit) as { userId: string; at: number }) : null,
      });
    } catch (error) {
      // Edits during the call were tracked meanwhile; the ones sent go back with them.
      const since = this.dirty as Set<string> | "all";
      this.dirty = dirty === "all" || since === "all" ? "all" : new Set([...dirty, ...since]);
      this.reschedule("publish", Date.now() + PUBLISH_RETRY_MS);
      throw error;
    }
    const left = JSON.parse(this.meta("edits") ?? "{}") as Record<string, number>;
    for (const [userId, count] of Object.entries(JSON.parse(edits ?? "{}") as Record<string, number>)) {
      left[userId] = (left[userId] ?? 0) - count;
      if ((left[userId] ?? 0) <= 0) delete left[userId];
    }
    this.setMeta("edits", Object.keys(left).length ? JSON.stringify(left) : null);
    if (this.meta("lastEdit") === lastEdit) this.setMeta("lastEdit", null);
  }

  // ---- RPCs ----

  /**
   * Fills a page that has no nodes yet from its snapshot, when cloning a file. Its nodes
   * use today's token names, so it owes no renames. False when the page already has nodes, so this never overwrites.
   */
  async import(ref: PageRef, snapshot: PageSnapshot): Promise<boolean> {
    return this.rpc(ref, async () => {
      if (snapshot.pageId !== ref.pageId) throw new Error("That snapshot is another page's.");
      const doc = this.ensureDoc();
      if (doc.getMap("nodes").size > 0) return false;
      const source = docFromNodes(snapshot.nodes);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(source), "import");
      source.destroy();
      markRenamesCaughtUp(await this.pageDoc(ref));
      await this.publishNow();
      return true;
    });
  }

  /** The page's nodes as stored, renames caught up: for cloning, and for versions. */
  async exportSnapshot(ref: PageRef): Promise<PageSnapshot> {
    return this.rpc(ref, async () => {
      const page = await this.pageDoc(ref);
      catchUpRenames(page);
      return toPageSnapshot(page, ref.pageId);
    });
  }

  /** Stores the page's part of a version, by content hash (version-manifest.ts savePageVersion). */
  async saveVersionPage(ref: PageRef): Promise<PageVersion> {
    return this.rpc(ref, async () => {
      const bucket = this.env.FILES;
      if (!bucket) throw new Error("PageRoom: FILES is missing.");
      const page = await this.pageDoc(ref);
      catchUpRenames(page);
      const saved = await savePageVersion(ref.fileId, toPageSnapshot(page, ref.pageId), {
        lastKey: this.meta("versionKey"),
        exists: async (key) => (await bucket.head(key)) !== null,
        put: async (key, body) => {
          await bucket.put(key, body, {
            httpMetadata: { contentType: "application/json" },
            customMetadata: { fileId: ref.fileId, pageId: ref.pageId },
          });
        },
      });
      this.setMeta("versionKey", saved.key);
      return saved;
    });
  }

  /** The render page for screenshots, exports and this page's thumbnail: the artboards holding these nodes. */
  async renderHtml(ref: PageRef, nodeIds: string[], origin: string, teamFonts: RenderFont[] = []): Promise<string> {
    return this.rpc(ref, async () => renderRoomHtml(await this.pageDoc(ref), nodeIds, origin, teamFonts));
  }

  /**
   * An MCP tool on this page, as the agent (page-ops.ts runPageMcp), once the page has caught up on token renames.
   * The Worker routes calls here (paged-mcp.ts); shell tools go to the FileShell, so the shell copy stays read-only.
   */
  async mcp(ref: PageRef, call: McpRoomCall): Promise<RoomOutcome> {
    return this.rpc(ref, async () => {
      const page = await this.pageDoc(ref);
      catchUpRenames(page);
      this.setMeta("origin", call.origin);
      const shell = page.shell as ShellDoc;
      let wroteShell = false;
      const noteShell = () => {
        wroteShell = true;
      };
      shell.ydoc.on("update", noteShell);
      const bucket = this.env.FILES;
      try {
        return await runPageMcp(page, call, {
          storeDataUrl: bucket ? (dataUrl) => storeDataUrl(bucket, ref.fileId, call.agent.keyId, dataUrl) : undefined,
          outlineText: (doc, id) => outlineTextWithTeamFonts(this.env, ref.fileId, doc, id),
        });
      } finally {
        shell.ydoc.off("update", noteShell);
        // Shell writes belong to the FileShell; one made here only reached this copy, which is read afresh next time.
        if (wroteShell && this.copy) {
          console.warn(`PageRoom: ${call.tool} wrote to the shell copy; it is read again from the shell.`);
          this.copy.version = "";
        }
      }
    });
  }

  // ---- Moves and duplicates between pages (page-ops.ts) ----

  async takeForMove(ref: PageRef, nodeId: string): Promise<NodeData[]> {
    return this.rpc(ref, async () => takeForMove(await this.pageDoc(ref), nodeId));
  }

  async receiveMove(ref: PageRef, nodes: NodeData[], target: MoveTarget, origin: ChangeOrigin): Promise<Received> {
    return this.rpc(ref, async () => {
      const page = await this.pageDoc(ref);
      catchUpRenames(page);
      return receiveMove(page, nodes, target, origin);
    });
  }

  async releaseMove(ref: PageRef, ids: string[], origin: ChangeOrigin) {
    return this.rpc(ref, async () => releaseMove(await this.pageDoc(ref), ids, origin));
  }

  async copyForDuplicate(ref: PageRef, nodeId: string): Promise<{ spec: NodeSpec; subtree: string[] }> {
    return this.rpc(ref, async () => {
      const page = await this.pageDoc(ref);
      catchUpRenames(page);
      return copyForDuplicate(page, nodeId);
    });
  }

  async receiveDuplicate(
    ref: PageRef,
    opId: string,
    copy: { spec: NodeSpec; sourceId: string },
    parentId: string | null,
    origin: ChangeOrigin,
  ): Promise<DuplicateCopy> {
    return this.rpc(ref, async () => {
      const page = await this.pageDoc(ref);
      catchUpRenames(page);
      return receiveDuplicate(page, opId, copy, parentId, origin, {
        get: (id) => {
          const stored = this.meta(`dup:${id}`);
          return stored ? (JSON.parse(stored) as DuplicateCopy) : null;
        },
        set: (id, made) => this.setMeta(`dup:${id}`, JSON.stringify(made)),
      });
    });
  }

  // ---- Comments, sites, libraries and restoring versions ----

  async commentContext(ref: PageRef, nodeIds: string[]): Promise<CommentRead> {
    return this.rpc(ref, async () => {
      const read = pageCommentContext(await this.pageDoc(ref), nodeIds);
      return { nodes: read.nodes, touched: read.touched };
    });
  }

  async restorePage(ref: PageRef, nodes: NodeData[], origin: ChangeOrigin): Promise<number> {
    return this.rpc(ref, async () => {
      const count = restorePageNodes(await this.pageDoc(ref), nodes, origin);
      // Its meta, mains and index go to the shell before the doc is let go (settle publishes what is due).
      await this.publishNow();
      return count;
    });
  }

  async detachRefs(ref: PageRef, refs: string[], origin: ChangeOrigin): Promise<number> {
    return this.rpc(ref, async () => {
      const page = await this.pageDoc(ref);
      catchUpRenames(page);
      const detached = detachRefs(page, refs, origin);
      if (detached) await this.publishNow();
      return detached;
    });
  }

  async closeVisitors(): Promise<number> {
    return this.closeVisitorSockets();
  }

  /** The file was deleted for good (its shell asks, one page at a time). */
  async purge(): Promise<void> {
    this.canvas?.dispose();
    this.canvas = null;
    this.copy = null;
    await this.wipe();
  }

  // ---- The file's thumbnail, when this is its first page (room-thumbnail.ts) ----

  private queueThumbnail() {
    const now = Date.now();
    const queued = this.meta("thumbnailQueuedAt");
    if (!queued) this.setMeta("thumbnailQueuedAt", String(now));
    const due = thumbnailDueAt({
      now,
      lastAt: Number(this.meta("thumbnailAt") ?? 0),
      queuedAt: queued ? Number(queued) : now,
    });
    this.reschedule("thumbnail", due);
  }

  private async drawThumbnail() {
    const ref = this.ref();
    const origin = this.meta("origin");
    if (!ref || !origin) {
      this.setMeta("thumbnailQueuedAt", null);
      return;
    }
    const result = await this.capture(ref, origin);
    if (result.ok || result.skipped) return;
    const failures = Number(this.meta("thumbnailFailures") ?? 0) + 1;
    console.warn(`PageRoom: thumbnail failed (${failures} of 3): ${result.error}`);
    if (failures >= 3) {
      this.setMeta("thumbnailFailures", null);
      return;
    }
    this.setMeta("thumbnailFailures", String(failures));
    this.schedule("thumbnail", Date.now() + THUMBNAIL_GAP_MS);
  }

  /** The Worker's backfill (POST /api/internal/files/thumbnail): this page, the file's first, draws the thumbnail now. */
  async captureThumbnail(ref: PageRef, origin: string): Promise<ThumbnailResult> {
    return this.rpc(ref, () => this.capture(ref, origin));
  }

  private async capture(ref: PageRef, origin: string): Promise<ThumbnailResult> {
    this.setMeta("origin", origin);
    this.setMeta("thumbnailQueuedAt", null);
    const target = thumbnailPage(await this.pageDoc(ref));
    if (!target || this.meta("firstPage") !== "1") return { ok: false, skipped: "this isn't the file's first page" };
    const { BROWSER, ROOM_TOKEN_SECRET, FILES } = this.env;
    const secret = ROOM_TOKEN_SECRET?.trim();
    if (!BROWSER || !secret || !FILES) return { ok: false, skipped: "BROWSER, ROOM_TOKEN_SECRET or FILES is not set" };
    const startedAt = Date.now();
    try {
      const token = await signRenderToken(
        { fileId: ref.fileId, pageId: ref.pageId, nodeIds: target.nodeIds, exp: startedAt + RENDER_TOKEN_TTL_MS },
        secret,
      );
      const url = `${origin.replace(/\/$/, "")}/api/render/${ref.fileId}?token=${encodeURIComponent(token)}`;
      const bytes = await thumbnailImage({ BROWSER }, url, target.nodeIds, target.background);
      const saved = await saveThumbnail(
        { FILES, CONVEX_SITE_URL: this.env.CONVEX_SITE_URL, INTERNAL_API_SECRET: this.env.INTERNAL_API_SECRET },
        ref.fileId,
        bytes,
        "image/webp",
        THUMBNAIL_FORMAT,
      );
      if (!saved.ok) return { ok: false, error: saved.error };
      this.setMeta("thumbnailAt", String(startedAt));
      this.setMeta("thumbnailFailures", null);
      return { ok: true, key: saved.key };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
}
