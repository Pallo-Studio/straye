"use node";

import {
  type CanvasDoc,
  catchUpRenames,
  type NodeData,
  type NodeSpec,
  type PageMeta,
  type PageSnapshot,
  ShellDoc,
  setKeyframeAssetBases,
} from "@straye/doc";
import { installDocEngines } from "@straye/doc/engines";
import { ConvexError, v } from "convex/values";
import { ToolError } from "../src/lib/server/mcp/results";
import { type McpRoomCall, type RenderFont, renderRoomHtml } from "../src/lib/server/mcp/room-rpc";
import { outlineTextInWorker } from "../src/lib/server/mcp/text-fonts";
import { type Agent, agentUserId } from "../src/lib/server/mcp/working";
import {
  copyForDuplicate,
  type DuplicateCopy,
  detachRefs,
  type MoveTarget,
  pageCommentContext,
  receiveDuplicate,
  receiveMove,
  releaseMove,
  restorePageNodes,
  runPageMcp,
  runShellMcp,
  takeForMove,
} from "../src/lib/server/page-ops";
import { thumbnailPage } from "../src/lib/server/room-thumbnail";
import { MANIFEST_FORMAT } from "../src/lib/server/version-manifest";
import {
  RestoreRefused,
  type RestoreResult,
  restoreShellParts,
  restoreVersion,
} from "../src/lib/server/version-restore";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, action, internalAction } from "./_generated/server";
import { openPage, publishLoaded, type SavedVersion, saveVersionNow } from "./docWork";
import { publicFunction } from "./lib/access";
import { assetBases } from "./lib/assets";
import { blobStore } from "./lib/blobStore";
import { type LoadedDoc, loadDoc, saveDocs } from "./lib/docLoad";
import { HISTORY_MESSAGE } from "./lib/plans";
import { SHELL } from "./lib/syncAccess";

// Booleans (paper.js) and shader fills load up front here; the editor loads them only when a file needs them.
installDocEngines();

// What the MCP server (src/lib/server/paged-host.ts) and the editor ask of a file's docs on the server, in Node:
// each operation loads the docs it needs from Convex (lib/docLoad.ts), runs the same pure functions the rooms ran
// (src/lib/server/page-ops.ts), and appends what changed. Agents' changes are saved as `agent:<keyId>`, people's as
// their user id, and the server's own (catching up on token renames, publishing) as quiet system changes.
//
// The MCP tool call's Node action (mcpTools.ts) runs ops in process through `runDocOp`, after it checked the
// agent's key and the file; the editor calls the public actions below with its room pass.

const ROOM_ID = /^[\w-]{1,64}$/;

/**
 * Lets keyframes' url() reach this deployment's assets (@straye/doc keyframes.ts): set_keyframes checks against them,
 * and so does the render page's keyframes block. Read from env on each op, as env is read everywhere else here.
 */
function allowKeyframeAssets() {
  setKeyframeAssetBases(assetBases());
}

function pageName(pageId: unknown): string {
  if (typeof pageId !== "string" || !ROOM_ID.test(pageId))
    throw new ToolError(`That isn't a page of this file: ${String(pageId)}`);
  return pageId;
}

/** The shell's pages, by id. */
function livePages(shell: LoadedDoc): Set<string> {
  return new Set(new ShellDoc(shell.ydoc).pages().map((page) => page.id));
}

/**
 * Runs `work` on one page opened on the file's shell, once the page has caught up on token renames (saved quietly
 * first), then saves what `work` changed in both docs as `by`. A page that changed is published into the shell at
 * once, so the node index and page meta are current for the next call.
 */
async function onPage<T>(
  ctx: ActionCtx,
  fileId: Id<"files">,
  pageId: string,
  by: string | null,
  work: (page: CanvasDoc) => T | Promise<T>,
): Promise<T> {
  const shell = await loadDoc(ctx, fileId, SHELL);
  const loaded = await loadDoc(ctx, fileId, pageName(pageId));
  const page = openPage(shell, loaded);
  try {
    catchUpRenames(page);
    await saveDocs(ctx, fileId, [shell, loaded], { by: "system", quiet: true });
    const result = await work(page);
    if (by) {
      const wrote = await saveDocs(ctx, fileId, [shell, loaded], { by });
      if (wrote) await publishLoaded(ctx, fileId, shell, loaded);
    }
    return result;
  } finally {
    page.dispose();
  }
}

/** Who a call's changes are credited to. */
const byOf = (agent: Agent | undefined) => (agent ? agentUserId(agent.keyId) : "system");

/** A team font upload (fonts/<teamId>/...), read from blob storage, for outlining text. */
async function readAsset(ctx: ActionCtx, key: string): Promise<ArrayBuffer | null> {
  if (!key.startsWith("fonts/")) return null;
  const stored = await blobStore(ctx).get(key);
  return stored ? ((await stored.bytes()).slice().buffer as ArrayBuffer) : null;
}

type OpArgs = Record<string, unknown>;
type Op = (ctx: ActionCtx, fileId: Id<"files">, args: OpArgs) => Promise<unknown>;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

const OPS: Record<string, Op> = {
  /** The pages, and every page's meta: what the MCP server reads of the file before opening a page. */
  async outline(ctx, fileId) {
    const shell = new ShellDoc((await loadDoc(ctx, fileId, SHELL)).ydoc);
    const pageMeta: Record<string, PageMeta> = {};
    for (const page of shell.pages()) {
      const meta = shell.pageMeta(page.id);
      if (meta) pageMeta[page.id] = meta;
    }
    return { pages: shell.pages(), pageMeta };
  },

  /** The page each node is on, for nodes on a page the file still has (the node index, by node). */
  async locate(ctx, fileId, args) {
    const nodeIds = strings(args.nodeIds);
    if (!nodeIds.length) return {};
    const live = livePages(await loadDoc(ctx, fileId, SHELL));
    const out: Record<string, string> = {};
    for (let at = 0; at < nodeIds.length; at += 2000) {
      const { rows } = await ctx.runQuery(internal.docStore.readIndex, {
        fileId,
        nodeIds: nodeIds.slice(at, at + 2000),
      });
      for (const row of rows) if (live.has(row.pageId)) out[row.nodeId] = row.pageId;
    }
    return out;
  },

  /** Pages whose indexed text starts with `prefix`; every page when the index can't tell. */
  async textPages(ctx, fileId, args) {
    const live = [...livePages(await loadDoc(ctx, fileId, SHELL))];
    const prefix = typeof args.prefix === "string" ? args.prefix : "";
    if (!prefix) return [];
    const hits = await ctx.runQuery(internal.docOpsData.textPages, { fileId, prefix });
    return hits ? live.filter((pageId) => hits.includes(pageId)) : live;
  },

  /** A shell tool (tokens, pages, the components index; page-ops.ts SHELL_TOOLS) on the shell doc, as the agent. */
  async shellMcp(ctx, fileId, args) {
    const call = args.call as McpRoomCall;
    const shell = await loadDoc(ctx, fileId, SHELL);
    const outcome = await runShellMcp(new ShellDoc(shell.ydoc), call);
    await saveDocs(ctx, fileId, [shell], { by: agentUserId(call.agent.keyId) });
    return outcome;
  },

  /** A tool on one page, as the agent. Data: URL images were stored before the call came here (paged-host.ts). */
  async pageMcp(ctx, fileId, args) {
    const call = args.call as McpRoomCall;
    return onPage(ctx, fileId, String(args.pageId), agentUserId(call.agent.keyId), (page) =>
      runPageMcp(page, call, {
        outlineText: async (doc, id) =>
          outlineTextInWorker(doc, id, {
            teamFonts: await ctx.runQuery(internal.mcp.fileFonts, { fileId }),
            readAsset: (key) => readAsset(ctx, key),
          }),
      }),
    );
  },

  async takeForMove(ctx, fileId, args) {
    return onPage(ctx, fileId, String(args.pageId), null, (page) => takeForMove(page, String(args.nodeId)));
  },

  async receiveMove(ctx, fileId, args) {
    const by = byOf(args.agent as Agent | undefined);
    return onPage(ctx, fileId, String(args.pageId), by, (page) =>
      receiveMove(page, args.nodes as NodeData[], args.target as MoveTarget, { userId: by, agent: true }),
    );
  },

  async releaseMove(ctx, fileId, args) {
    const by = byOf(args.agent as Agent | undefined);
    return onPage(ctx, fileId, String(args.pageId), by, (page) =>
      releaseMove(page, strings(args.ids), { userId: by, agent: true }),
    );
  },

  async copyForDuplicate(ctx, fileId, args) {
    return onPage(ctx, fileId, String(args.pageId), null, (page) => copyForDuplicate(page, String(args.nodeId)));
  },

  /** Writes a copy of another page's layer, once per op id (docOnce): a call that runs again gets the same copy. */
  async receiveDuplicate(ctx, fileId, args) {
    const by = byOf(args.agent as Agent | undefined);
    const pageId = pageName(args.pageId);
    const opId = String(args.opId);
    const stored = await ctx.runQuery(internal.docOpsData.once, { fileId, doc: pageId, key: `dup:${opId}` });
    let made: DuplicateCopy | null = null;
    const result = await onPage(ctx, fileId, pageId, by, (page) =>
      receiveDuplicate(
        page,
        opId,
        args.copy as { spec: NodeSpec; sourceId: string },
        typeof args.parentId === "string" ? args.parentId : null,
        { userId: by, agent: true },
        {
          get: () => (stored ? (JSON.parse(stored) as DuplicateCopy) : null),
          set: (_id, copy) => {
            made = copy;
          },
        },
      ),
    );
    if (made)
      await ctx.runMutation(internal.docOpsData.setOnce, {
        fileId,
        doc: pageId,
        key: `dup:${opId}`,
        result: JSON.stringify(made),
      });
    return result;
  },

  /** The comment tools' reading of pinned nodes on one page. */
  async commentContext(ctx, fileId, args) {
    return onPage(ctx, fileId, String(args.pageId), null, (page) => {
      const read = pageCommentContext(page, strings(args.nodeIds));
      return { nodes: read.nodes, touched: read.touched };
    });
  },

  /** The render page for screenshots, exports and thumbnails: the artboards holding these nodes on one page. */
  async renderHtml(ctx, fileId, args) {
    const fonts = Array.isArray(args.fonts) ? (args.fonts as RenderFont[]) : [];
    return onPage(ctx, fileId, String(args.pageId), null, (page) =>
      renderRoomHtml(page, strings(args.nodeIds), String(args.origin), fonts),
    );
  },

  /**
   * What the file's thumbnail shows: the cover layer someone chose, else its first page's visible top-level nodes
   * (room-thumbnail.ts).
   */
  async thumbnailTarget(ctx, fileId) {
    const shell = await loadDoc(ctx, fileId, SHELL);
    const pages = new ShellDoc(shell.ydoc).pages();
    const first = pages[0];
    if (!first) return null;
    const covered = pages.find((candidate) => candidate.cover && candidate.id !== first.id);
    for (const candidate of covered ? [covered, first] : [first]) {
      const page = openPage(shell, await loadDoc(ctx, fileId, candidate.id));
      try {
        const target = thumbnailPage(page, candidate.id);
        if (target) return { pageId: candidate.id, ...target };
      } finally {
        page.dispose();
      }
    }
    return null;
  },

  /** What an agent touched on a page (or released), for its working indicator. */
  async working(ctx, fileId, args) {
    const release = args.release === "all" ? "all" : Array.isArray(args.release) ? strings(args.release) : undefined;
    const agent = args.agent as Agent;
    await ctx.runMutation(internal.docOpsData.working, {
      fileId,
      agent: { keyId: String(agent.keyId), name: String(agent.name) },
      pageId: typeof args.pageId === "string" ? args.pageId : null,
      touched: strings(args.touched),
      ...(release ? { release } : {}),
    });
    return null;
  },

  async pendingMoves(ctx, fileId, args) {
    return ctx.runQuery(internal.docOpsData.pendingMoves, { fileId, nodeIds: strings(args.nodeIds) });
  },

  async noteMoves(ctx, fileId, args) {
    await ctx.runMutation(internal.docOpsData.noteMoves, {
      fileId,
      nodeIds: strings(args.nodeIds),
      from: String(args.from),
      to: String(args.to),
    });
    return null;
  },

  async clearMoves(ctx, fileId, args) {
    await ctx.runMutation(internal.docOpsData.clearMoves, { fileId, nodeIds: strings(args.nodeIds) });
    return null;
  },
};

/** What `run` answers, as JSON: the op's result, or a refusal meant for the agent or person to read. */
export type OpAnswer = { ok: true; result: unknown } | { ok: false; code: "tool" | "internal"; error: string };

/**
 * One operation on a file's docs, in the calling Node action: the MCP tools (convex/mcpTools.ts) and server-drawn
 * thumbnails (convex/render.ts). Arguments and result go through JSON, as they would between functions, so an op
 * never hands back live doc objects. Refusals meant for the agent come back as ToolErrors.
 */
export async function runDocOp<T>(ctx: ActionCtx, fileId: Id<"files">, op: string, args: OpArgs): Promise<T> {
  const fn = OPS[op];
  if (!fn) throw new Error(`Unknown doc op: ${op}`);
  allowKeyframeAssets();
  try {
    const result = await fn(ctx, fileId, JSON.parse(JSON.stringify(args)) as OpArgs);
    return JSON.parse(JSON.stringify(result ?? null)) as T;
  } catch (error) {
    if (error instanceof RestoreRefused) throw new ToolError(error.message);
    throw error;
  }
}

/**
 * One operation on a file's docs as its own action. Arguments and answer are JSON text: results carry node ids and
 * style names as keys, which Convex values don't allow everywhere.
 */
export const run = internalAction({
  args: { fileId: v.id("files"), op: v.string(), args: v.string() },
  returns: v.string(),
  handler: async (ctx, { fileId, op, args }): Promise<string> => {
    const fn = OPS[op];
    if (!fn) return JSON.stringify({ ok: false, code: "internal", error: `Unknown doc op: ${op}` } as OpAnswer);
    allowKeyframeAssets();
    try {
      const result = await fn(ctx, fileId, JSON.parse(args) as OpArgs);
      return JSON.stringify({ ok: true, result: result ?? null } as OpAnswer);
    } catch (error) {
      if (error instanceof ToolError || error instanceof RestoreRefused)
        return JSON.stringify({ ok: false, code: "tool", error: error.message } as OpAnswer);
      console.error(`doc op ${op} failed`, error);
      return JSON.stringify({
        ok: false,
        code: "internal",
        error: error instanceof Error ? error.message : String(error),
      } as OpAnswer);
    }
  },
});

// ---- For the editor, with its room pass ----

type Access = { fileId: Id<"files">; userId: string; editor: boolean };

async function editorAccess(ctx: ActionCtx, pass: string): Promise<Access> {
  const found: Access = await ctx.runQuery(internal.docOpsData.access, { pass });
  if (!found.editor)
    throw new ConvexError({ code: "not_allowed", message: "Viewers can open files but not change them." });
  return found;
}

const savedVersion = v.object({ versionId: v.id("versions"), key: v.string(), createdAt: v.number() });

/** Saves the file as it is now under a name (the editor's "Name this version"). */
export const nameVersion = publicFunction(
  action({
    args: { pass: v.string(), name: v.string() },
    returns: v.union(v.null(), savedVersion),
    handler: async (ctx, { pass, name }): Promise<SavedVersion | null> => {
      const { fileId, userId } = await editorAccess(ctx, pass);
      const clean = name.replace(/\s+/g, " ").trim().slice(0, 80);
      if (!clean) throw new ConvexError({ code: "invalid", message: "Give the version a name." });
      const editors: { userId: string; edits: number }[] = await ctx.runMutation(internal.docOpsData.takeEditors, {
        fileId,
      });
      return saveVersionNow(ctx, { fileId, editors, name: clean, namedBy: userId });
    },
  }),
);

/** A version's key, if it is one of this file's (`snapshots/<fileId>/<time>-<hex>.json`). */
export function isVersionKey(fileId: string, key: string): boolean {
  const prefix = `snapshots/${fileId}/`;
  return key.startsWith(prefix) && /^\d+-[a-f0-9]{16}\.json$/.test(key.slice(prefix.length));
}

/**
 * Restores a saved version, page by page, after saving the file as it is now as "Before restore", so the restore can
 * itself be undone from version history (src/lib/server/version-restore.ts). Credited to the person restoring.
 */
export async function restoreFileVersion(
  ctx: ActionCtx,
  fileId: Id<"files">,
  key: string,
  by: string,
): Promise<RestoreResult> {
  if (!isVersionKey(fileId, key)) throw new RestoreRefused("That isn't one of this file's versions.");
  const blobs = blobStore(ctx);
  const prefix = `snapshots/${fileId}/`;
  return restoreVersion(key, {
    read: async (at) => {
      const blob = await blobs.get(at);
      if (!blob) return null;
      return {
        size: blob.size,
        manifest: blob.meta.format === MANIFEST_FORMAT,
        json: async () => JSON.parse(new TextDecoder().decode(await blob.bytes())) as unknown,
      };
    },
    readPage: async (at) => {
      if (!at.startsWith(`${prefix}pages/`)) return null;
      const blob = await blobs.get(at);
      if (!blob) return null;
      const page = JSON.parse(new TextDecoder().decode(await blob.bytes())) as PageSnapshot | undefined;
      return page && page.format === 2 && Array.isArray(page.nodes) ? page : null;
    },
    saveBefore: async () => {
      const editors: { userId: string; edits: number }[] = await ctx.runMutation(internal.docOpsData.takeEditors, {
        fileId,
      });
      return saveVersionNow(ctx, { fileId, editors, name: "Before restore", namedBy: by });
    },
    restoreShell: async (parts) => {
      const shell = await loadDoc(ctx, fileId, SHELL);
      restoreShellParts(new ShellDoc(shell.ydoc), parts, "restore");
      await saveDocs(ctx, fileId, [shell], { by });
    },
    restorePage: async (pageId, nodes) => {
      const shell = await loadDoc(ctx, fileId, SHELL);
      const loaded = await loadDoc(ctx, fileId, pageName(pageId));
      const page = openPage(shell, loaded);
      try {
        restorePageNodes(page, nodes, "restore");
        await saveDocs(ctx, fileId, [shell, loaded], { by });
        await publishLoaded(ctx, fileId, shell, loaded);
      } finally {
        page.dispose();
      }
    },
  });
}

/** The editor's Restore on a version. */
export const restore = publicFunction(
  action({
    args: { pass: v.string(), key: v.string() },
    returns: v.object({ pages: v.array(v.string()), missing: v.array(v.string()) }),
    handler: async (ctx, { pass, key }) => {
      const { fileId, userId } = await editorAccess(ctx, pass);
      if (!(await ctx.runQuery(internal.versions.inWindow, { fileId, key })))
        throw new ConvexError({ code: "invalid", message: HISTORY_MESSAGE });
      try {
        const result = await restoreFileVersion(ctx, fileId, key, userId);
        return { pages: result.pages, missing: result.missing };
      } catch (error) {
        if (error instanceof RestoreRefused) throw new ConvexError({ code: "invalid", message: error.message });
        throw error;
      }
    },
  }),
);

/**
 * Detaches instances of `refs` (library components) on pages of the file the editor hasn't loaded, one page at a
 * time, before a library is applied or removed there (src/editor/panels/libraries.tsx), so those pages keep what they
 * showed. Says how many each page detached.
 */
export const detach = publicFunction(
  action({
    args: { pass: v.string(), refs: v.array(v.string()), pageIds: v.array(v.string()) },
    returns: v.array(v.object({ pageId: v.string(), detached: v.number() })),
    handler: async (ctx, { pass, refs, pageIds }) => {
      const { fileId, userId } = await editorAccess(ctx, pass);
      const out: { pageId: string; detached: number }[] = [];
      if (!refs.length || !pageIds.length) return out;
      const live = livePages(await loadDoc(ctx, fileId, SHELL));
      for (const pageId of pageIds.slice(0, 500)) {
        if (!ROOM_ID.test(pageId) || !live.has(pageId)) continue;
        const detached = await onPage(ctx, fileId, pageId, userId, (page) =>
          detachRefs(page, refs.slice(0, 5000), "detach"),
        );
        out.push({ pageId, detached });
      }
      return out;
    },
  }),
);
