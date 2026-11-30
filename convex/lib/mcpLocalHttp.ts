import { ShellDoc } from "@straye/doc";
import { ConvexError } from "convex/values";
import * as Y from "yjs";
import { KeyRefused } from "../../src/lib/server/mcp/convex";
import type { DocIO } from "../../src/lib/server/mcp/doc-host";
import { ToolError } from "../../src/lib/server/mcp/results";
import type { RenderFont } from "../../src/lib/server/mcp/room-rpc";
import type { McpOp } from "../../src/lib/server/mcp/tools";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { storeDataUrlImage } from "../assets";
import { assetKeyFromUrl, CONTENT_TYPES } from "./assets";
import { blobStore } from "./blobStore";
import { sha256Hex } from "./crypto";
import { appendUpdates, type LoadedDoc, loadDoc } from "./docLoad";
import { mcpOp } from "./mcpOps";
import { publishLoaded } from "./publish";
import { checkDocName, SHELL } from "./syncAccess";

// POST <CONVEX_SITE_URL>/mcp/local: what the local MCP server (`straye mcp`, packages/cli) needs from the service.
// The tools run on the person's machine: their docs load here, change there, and come back as one Yjs update, so a
// call costs the service a read and a write instead of a Node action holding the whole file. Authorization is the
// same bearer as /mcp (an access key or an OAuth token), checked by hash on every request.
//
// Bodies are JSON with a `type`:
//   op         a convex/mcp.ts op (lib/mcpOps.ts) with the caller's hash; begin counts the call as local
//   read       a doc's whole state, as one base64 Yjs update
//   push       appends one base64 Yjs update to a doc (editors, in a workspace that isn't read only)
//   docOp      a doc op that stays on the service (docOps.ts run): moves and copies across pages, render pages;
//              charged like a cloud call, and the ones that write need a key that may write
//   publish    publishes a page the local server changed into its shell and the node index (lib/publish.ts)
//   storeImage a data: URL image an agent passed, stored with the file
//   readAsset  a stored upload's bytes, by the URL a fill names
//   fonts      the file's team fonts, for outlining text

const OPS = new Set<McpOp>([
  "identify",
  "begin",
  "listFiles",
  "file",
  "openFile",
  "createFile",
  "listCommentThreads",
  "getCommentThread",
  "listCommentThreadAuthors",
  "setCommentThreadStatus",
  "teamFonts",
]);

/**
 * Doc ops the local server may ask the service to run in a Node action, the ones it can't run itself: moving and
 * copying layers between pages, and render pages. Each is charged like a cloud call.
 */
const CLOUD_READ_OPS = new Set(["takeForMove", "copyForDuplicate", "renderHtml"]);
const CLOUD_WRITE_OPS = new Set(["receiveMove", "releaseMove", "receiveDuplicate"]);

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/**
 * The small doc ops every tool call makes (routing a node to its page, the working indicator, the move journal),
 * answered here without Node, as cheap as the reads and writes around them, and not charged.
 */
async function bookkeeping(
  ctx: ActionCtx,
  access: { fileId: Id<"files">; write: boolean; keyId: string; agentName: string },
  op: string,
  args: Record<string, unknown>,
  shell: () => Promise<Y.Doc> = async () => (await loadDoc(ctx, access.fileId, SHELL)).ydoc,
): Promise<{ result: unknown } | null> {
  const { fileId } = access;
  const livePages = async () => new Set(new ShellDoc(await shell()).pages().map((page) => page.id));
  switch (op) {
    case "locate": {
      const nodeIds = strings(args.nodeIds);
      if (!nodeIds.length) return { result: {} };
      const live = await livePages();
      const out: Record<string, string> = {};
      for (let at = 0; at < nodeIds.length; at += 2000) {
        const { rows } = await ctx.runQuery(internal.docStore.readIndex, {
          fileId,
          nodeIds: nodeIds.slice(at, at + 2000),
        });
        for (const row of rows) if (live.has(row.pageId)) out[row.nodeId] = row.pageId;
      }
      return { result: out };
    }
    case "textPages": {
      const live = [...(await livePages())];
      const prefix = typeof args.prefix === "string" ? args.prefix : "";
      if (!prefix) return { result: [] };
      const hits = await ctx.runQuery(internal.docOpsData.textPages, { fileId, prefix });
      return { result: hits ? live.filter((pageId) => hits.includes(pageId)) : live };
    }
    case "working": {
      const release = args.release === "all" ? "all" : Array.isArray(args.release) ? strings(args.release) : undefined;
      await ctx.runMutation(internal.docOpsData.working, {
        fileId,
        // The key's own agent, whatever the request says.
        agent: { keyId: access.keyId, name: access.agentName },
        pageId: typeof args.pageId === "string" ? args.pageId : null,
        touched: strings(args.touched),
        ...(release ? { release } : {}),
      });
      return { result: null };
    }
    case "pendingMoves":
      return {
        result: await ctx.runQuery(internal.docOpsData.pendingMoves, { fileId, nodeIds: strings(args.nodeIds) }),
      };
    case "noteMoves":
    case "clearMoves": {
      if (!access.write) throw new ToolError(READ_ONLY);
      if (op === "noteMoves")
        await ctx.runMutation(internal.docOpsData.noteMoves, {
          fileId,
          nodeIds: strings(args.nodeIds),
          from: String(args.from),
          to: String(args.to),
        });
      else await ctx.runMutation(internal.docOpsData.clearMoves, { fileId, nodeIds: strings(args.nodeIds) });
      return { result: null };
    }
    default:
      return null;
  }
}
const READ_ONLY = "This agent can read files here but not change them.";

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

const answer = (body: unknown, status = 200) => Response.json(body, { status });

export async function serveLocal(ctx: ActionCtx, request: Request): Promise<Response> {
  const match = /^Bearer\s+(\S+)$/i.exec((request.headers.get("Authorization") ?? "").trim());
  if (!match?.[1]) return answer({ ok: false, error: "Send Authorization: Bearer <access key>." }, 401);
  const hash = await sha256Hex(match[1]);
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return answer({ ok: false, error: "Not JSON." }, 400);
  }
  try {
    return answer({ ok: true, result: await handle(ctx, hash, body) });
  } catch (error) {
    if (error instanceof KeyRefused) return answer({ ok: false, error: error.message }, 401);
    if (error instanceof ToolError) return answer({ ok: false, error: error.message });
    if (error instanceof ConvexError) {
      const data = error.data as { code?: string; message?: string };
      if (data.code === "unauthorized") return answer({ ok: false, error: data.message }, 401);
      return answer({ ok: false, error: data.message ?? "Straye couldn't finish that." });
    }
    console.error("local MCP request failed", body.type, error);
    return answer({ ok: false, error: "Straye couldn't finish that. Try again." }, 500);
  }
}

async function checkFileAccess(ctx: ActionCtx, hash: string, fileId: unknown) {
  if (typeof fileId !== "string") throw new ToolError("Pass a fileId.");
  return ctx.runQuery(internal.mcpLocal.access, { hash, fileId });
}

const fileAccess = checkFileAccess;

async function handle(ctx: ActionCtx, hash: string, body: Record<string, unknown>): Promise<unknown> {
  switch (body.type) {
    case "op": {
      const op = body.op as McpOp;
      if (!OPS.has(op)) throw new ToolError(`Unknown op: ${String(body.op)}`);
      // The caller's own hash, whatever the body says, and begin counts the call as local.
      const args = {
        ...((body.args as Record<string, unknown>) ?? {}),
        hash,
        ...(op === "begin" ? { local: true } : {}),
      };
      return mcpOp(ctx, op, args);
    }
    case "read": {
      const state = await hostIO(ctx, hash, "local").read(String(body.fileId), String(body.doc));
      return { state: toBase64(state) };
    }
    case "push": {
      const data = fromBase64(String(body.update ?? ""));
      if (!data.length) {
        await fileAccess(ctx, hash, body.fileId);
        return { pushed: false };
      }
      await hostIO(ctx, hash, "local").push(String(body.fileId), String(body.doc), data);
      return { pushed: true };
    }
    case "docOp":
      return hostIO(ctx, hash, "local").remote(
        String(body.fileId),
        String(body.op),
        (body.args as Record<string, unknown>) ?? {},
      );
    case "storeImage":
      return hostIO(ctx, hash, "local").storeImage(String(body.fileId), String(body.dataUrl ?? ""));
    case "publish": {
      const published = await hostIO(ctx, hash, "local").publish(String(body.fileId), String(body.pageId));
      return { published };
    }
    case "readAsset": {
      const key = assetKeyFromUrl(String(body.url ?? ""));
      if (!key) return null;
      // Exports are signed, time-limited downloads (exportLinks.ts), never read by key alone.
      if (key.startsWith("exports/")) return null;
      // Uploads are public by URL (http.ts serves /assets/ to anyone), so reading one needs only a working key.
      await mcpOp(ctx, "listFiles", { hash });
      const stored = await blobStore(ctx).get(key);
      if (!stored) return "missing";
      const extension = key.slice(key.lastIndexOf(".") + 1);
      return {
        bytes: toBase64(await stored.bytes()),
        contentType: stored.contentType ?? CONTENT_TYPES[extension] ?? "",
      };
    }
    case "fonts":
      return hostIO(ctx, hash, "local").fonts(String(body.fileId));
    default:
      throw new ToolError(`Unknown request: ${String(body.type)}`);
  }
}

/**
 * Reading and writing a file's docs for a tool host (src/lib/server/mcp/doc-host.ts), checked against the caller's
 * key on every call. Two callers:
 *   local  the local MCP server over POST /mcp/local: doc ops it can't run itself are charged like a cloud call,
 *          and only the ones the local server needs are allowed
 *   cloud  the cloud MCP server running a tool in this runtime (lib/mcpCloud.ts): the call was charged when it
 *          began (mcp.ts begin), and any doc op the tools use goes to the Node action
 */
export function hostIO(
  ctx: ActionCtx,
  hash: string,
  caller: "local" | "cloud",
): Omit<DocIO, "publish"> & {
  publish(fileId: string, pageId: string): Promise<boolean>;
  storeImage(fileId: string, dataUrl: string): Promise<string>;
} {
  // One access check per file for the host's lifetime (a tool call on the cloud, a request on /mcp/local).
  const checked = new Map<string, ReturnType<typeof checkFileAccess>>();
  const fileAccess = (_ctx: ActionCtx, _hash: string, fileId: unknown): ReturnType<typeof checkFileAccess> => {
    const id = String(fileId);
    let access = checked.get(id);
    if (!access) {
      access = checkFileAccess(ctx, hash, fileId);
      checked.set(id, access);
      access.catch(() => checked.delete(id));
    }
    return access;
  };
  // Each doc is read from the store once for the host's lifetime and kept in step with what the host writes, so a
  // tool that reads the shell three times (routing, the page, publishing) pays for it once. Doc ops that change docs
  // elsewhere (the Node action) drop the file's docs, so the next read is fresh.
  const docs = new Map<string, Promise<LoadedDoc>>();
  const cached = (fileId: Id<"files">, doc: string): Promise<LoadedDoc> => {
    const key = `${fileId}/${doc}`;
    let loaded = docs.get(key);
    if (!loaded) {
      // Only the shells and the latest page are kept: a tool that walks every page of a big file holds one page at a
      // time, as the Node action does. A page dropped while in use is fine: its writes are in the store already.
      if (doc !== SHELL) for (const kept of [...docs.keys()]) if (!kept.endsWith(`/${SHELL}`)) docs.delete(kept);
      loaded = loadDoc(ctx, fileId, doc);
      docs.set(key, loaded);
      loaded.catch(() => docs.delete(key));
    }
    return loaded;
  };
  const forget = (fileId: Id<"files">) => {
    for (const key of [...docs.keys()]) if (key.startsWith(`${fileId}/`)) docs.delete(key);
  };
  return {
    async readDoc(fileId, doc) {
      const access = await fileAccess(ctx, hash, fileId);
      // The kept doc itself: the host's changes go into it and are pushed (below), so it stays as the store has it.
      return (await cached(access.fileId, checkDocName(doc))).ydoc;
    },
    async read(fileId, doc) {
      const access = await fileAccess(ctx, hash, fileId);
      return Y.encodeStateAsUpdate((await cached(access.fileId, checkDocName(doc))).ydoc);
    },
    async push(fileId, doc, update) {
      const access = await fileAccess(ctx, hash, fileId);
      if (!access.write) throw new ToolError(READ_ONLY);
      if (!update.length) return;
      const name = checkDocName(doc);
      await appendUpdates(ctx, access.fileId, [{ doc: name, data: update }], { by: access.by });
      // The kept copy takes the update too; it's stored already, so it isn't one of the copy's own changes.
      const kept = docs.get(`${access.fileId}/${name}`);
      if (kept) {
        const loaded = await kept;
        Y.applyUpdate(loaded.ydoc, update);
        loaded.made.length = 0;
      }
    },
    async publish(fileId, pageId) {
      const access = await fileAccess(ctx, hash, fileId);
      if (!access.write) throw new ToolError(READ_ONLY);
      const page = checkDocName(pageId);
      const shell = await cached(access.fileId, SHELL);
      if (!new ShellDoc(shell.ydoc).pages().some((listed) => listed.id === page)) return false;
      // Publishing saves what it changes in the kept docs (lib/publish.ts), so they stay as the store has them.
      const { published } = await publishLoaded(ctx, access.fileId, shell, await cached(access.fileId, page));
      return published;
    },
    async fonts(fileId) {
      const access = await fileAccess(ctx, hash, fileId);
      return (await ctx.runQuery(internal.mcp.fileFonts, { fileId: access.fileId })) as RenderFont[];
    },
    async remote(fileId, op, given) {
      const access = await fileAccess(ctx, hash, fileId);
      const kept = await bookkeeping(ctx, access, op, given, async () => (await cached(access.fileId, SHELL)).ydoc);
      if (kept) return kept.result;
      const writes = CLOUD_WRITE_OPS.has(op);
      if (caller === "local" && !writes && !CLOUD_READ_OPS.has(op))
        throw new ToolError(`That doc op runs on your machine: ${op}`);
      if (writes && !access.write) throw new ToolError(READ_ONLY);
      if (caller === "local") await ctx.runMutation(internal.mcpLocal.chargeCloud, { hash });
      // Credited to the key's own agent, whatever the request says.
      const args = { ...given, agent: { keyId: access.keyId, name: access.agentName } };
      const answered = await ctx.runAction(internal.docOps.run, {
        fileId: access.fileId,
        op,
        args: JSON.stringify(args),
      });
      // The op may have changed the file's docs (a move, a copy): read them afresh from here on.
      forget(access.fileId);
      const parsed = JSON.parse(answered) as { ok: boolean; result?: unknown; error?: string };
      if (!parsed.ok) throw new ToolError(parsed.error ?? "Straye couldn't finish that.");
      return parsed.result ?? null;
    },
    async storeImage(fileId, dataUrl) {
      const access = await fileAccess(ctx, hash, fileId);
      if (!access.write) throw new ToolError(READ_ONLY);
      if (caller === "local") await ctx.runMutation(internal.mcpLocal.chargeCloud, { hash });
      return storeDataUrlImage(ctx, access.fileId, access.keyId, dataUrl);
    },
  };
}
