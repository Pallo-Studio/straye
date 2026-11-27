import type { NodeData, NodeSpec, PageMeta, PagePublication, PageSnapshot, ShellSnapshot } from "@straye/doc";
import type { AgentPresenceInput } from "../sync/presence-wire";
import type { McpRoomCall, RenderFont } from "./mcp/room-rpc";
import type { RoomOutcome } from "./mcp/room-tools";
import type { Agent } from "./mcp/working";
import type { IndexDiff } from "./page-index";
import type { ChangeOrigin, DuplicateCopy, MoveTarget, Received } from "./page-ops";
import type { CommentRead, ShellOutline } from "./paged-mcp";
import { pageRoomName, shellRoomName } from "./room-routes";
import type { ThumbnailResult } from "./rooms";
import type { PageVersion } from "./version-manifest";
import type { RestoreResult } from "./version-restore";

// The RPC surfaces of a file's rooms (file-shell.ts, page-room.ts), as the Worker, the MCP server and the rooms
// themselves call them. Typed here so callers don't depend on the classes, which import cloudflare:workers.

/** Which page's room: every PageRoom RPC names it, so a room that was never opened by a socket knows itself. */
export type PageRef = { fileId: string; pageId: string };

/** The shell as a page's room reads it: null `snapshot` when it is still `version` (the room's copy is current). */
export type ShellState = { version: string; snapshot: ShellSnapshot | null };

/** What a page's room sends its shell when it publishes (page-room.ts publish, FileShell.publishPage). */
export type PublishPayload = {
  publication: PagePublication;
  index: IndexDiff;
  /** Edits since the last publish, by person ("" for unsigned), for the next version's credits. */
  edits: Record<string, number>;
  /** The latest signed edit, for Convex's Recents and "edited by". */
  lastEdit: { userId: string; at: number } | null;
};

export type SearchHit = { nodeId: string; pageId: string; name: string; text: string };

export type SavedVersion = { versionId: string; key: string; createdAt: number } | null;

export interface ShellRpc {
  /** The shell for a page room's copy (no page meta), unless `known` is still current. */
  shellState(fileId: string, known?: string): Promise<ShellState>;
  /** A page room's first contact: the shell lists it, so purging the file reaches it. */
  registerPage(fileId: string, pageId: string): Promise<void>;
  publishPage(fileId: string, pageId: string, payload: PublishPayload): Promise<void>;
  /** The page each node is on, for nodes the shell knows. */
  locate(fileId: string, nodeIds: string[]): Promise<Map<string, string>>;
  search(fileId: string, query: string, limit?: number): Promise<SearchHit[]>;
  /** The pages whose indexed text starts with `prefix` (find_nodes over the whole file). */
  textPages(fileId: string, prefix: string): Promise<string[]>;
  /** The pages, and every page's meta. */
  outline(fileId: string): Promise<ShellOutline>;
  /** One page's meta, or every page's (by id) without a page. */
  pageMeta(fileId: string, pageId?: string): Promise<PageMeta | Record<string, PageMeta> | null>;
  pagesUsing(fileId: string, refs: string[]): Promise<string[]>;
  /** An MCP shell tool (tokens, pages, the components index; page-ops.ts SHELL_TOOLS). */
  mcp(fileId: string, call: McpRoomCall): Promise<RoomOutcome>;
  /** What an agent touched on a page, for its working indicators and presence. */
  working(
    fileId: string,
    agent: Agent,
    pageId: string | null,
    touched: string[],
    release: string[] | "all" | undefined,
  ): Promise<void>;
  /** Moves between pages begun and not yet finished (paged-mcp.ts moveNodes), by node. */
  pendingMoves(fileId: string, nodeIds: string[]): Promise<Map<string, { from: string; to: string }>>;
  noteMoves(fileId: string, nodeIds: string[], from: string, to: string): Promise<void>;
  clearMoves(fileId: string, nodeIds: string[]): Promise<void>;
  /** Detaches instances of `refs` on these pages, one page room at a time (a library applied or removed). */
  detachRefs(fileId: string, refs: string[], pageIds: string[], by: ChangeOrigin): Promise<Record<string, number>>;
  /** Restores a saved version (a manifest, or a whole-file snapshot from before the move), page by page. */
  restoreVersion(fileId: string, key: string, by: string): Promise<RestoreResult>;
  /** Fills an empty shell; false when it already holds a file. */
  import(fileId: string, snapshot: ShellSnapshot): Promise<boolean>;
  exportSnapshot(fileId: string): Promise<ShellSnapshot>;
  /** Writes a version manifest now (named, or an autosave skipped when nothing changed). */
  manifestVersion(fileId: string, options?: { name?: string; by?: string }): Promise<SavedVersion>;
  /** Fills an empty file from another file, page by page. */
  cloneFrom(fileId: string, sourceFileId: string): Promise<boolean>;
  setAgentPresence(key: string, state: AgentPresenceInput | null): Promise<void>;
  closeVisitors(): Promise<number>;
  /** Wipes every page room (one at a time), then the shell. */
  purge(): Promise<void>;
}

export interface PageRpc {
  /** Fills an empty page; false when it already has nodes. */
  import(ref: PageRef, snapshot: PageSnapshot): Promise<boolean>;
  exportSnapshot(ref: PageRef): Promise<PageSnapshot>;
  /** The page's whole state as one Yjs update, read from storage (sync-room.ts storedState). */
  storedState(): Uint8Array | Promise<Uint8Array>;
  /** Stores the page's part of a version (reusing its key when unchanged). */
  saveVersionPage(ref: PageRef): Promise<PageVersion>;
  renderHtml(ref: PageRef, nodeIds: string[], origin: string, teamFonts?: RenderFont[]): Promise<string>;
  /** An MCP tool on this page. */
  mcp(ref: PageRef, call: McpRoomCall): Promise<RoomOutcome>;
  takeForMove(ref: PageRef, nodeId: string): Promise<NodeData[]>;
  receiveMove(ref: PageRef, nodes: NodeData[], target: MoveTarget, origin: ChangeOrigin): Promise<Received>;
  releaseMove(
    ref: PageRef,
    ids: string[],
    origin: ChangeOrigin,
  ): Promise<{ released: string[]; parents: { parentId: string; childIds: string[] }[] }>;
  copyForDuplicate(ref: PageRef, nodeId: string): Promise<{ spec: NodeSpec; subtree: string[] }>;
  receiveDuplicate(
    ref: PageRef,
    opId: string,
    copy: { spec: NodeSpec; sourceId: string },
    parentId: string | null,
    origin: ChangeOrigin,
  ): Promise<DuplicateCopy>;
  commentContext(ref: PageRef, nodeIds: string[]): Promise<CommentRead>;
  /** Draws the file's thumbnail from this page (the first) now: the Worker's backfill. */
  captureThumbnail(ref: PageRef, origin: string): Promise<ThumbnailResult>;
  /** Makes the page's nodes a version's, as one change. */
  restorePage(ref: PageRef, nodes: NodeData[], origin: ChangeOrigin): Promise<number>;
  detachRefs(ref: PageRef, refs: string[], origin: ChangeOrigin): Promise<number>;
  closeVisitors(): Promise<number>;
  purge(): Promise<void>;
}

type Namespace = Pick<DurableObjectNamespace, "idFromName" | "get">;

export function shellStub(namespace: Namespace, fileId: string): ShellRpc {
  return namespace.get(namespace.idFromName(shellRoomName(fileId))) as unknown as ShellRpc;
}

export function pageStub(namespace: Namespace, fileId: string, pageId: string): PageRpc {
  return namespace.get(namespace.idFromName(pageRoomName(fileId, pageId))) as unknown as PageRpc;
}
