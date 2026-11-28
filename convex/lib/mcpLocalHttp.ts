import { ShellDoc } from "@straye/doc";
import { ConvexError } from "convex/values";
import * as Y from "yjs";
import { KeyRefused } from "../../src/lib/server/mcp/convex";
import { ToolError } from "../../src/lib/server/mcp/results";
import type { McpOp } from "../../src/lib/server/mcp/tools";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { storeDataUrlImage } from "../assets";
import { assetKeyFromUrl, CONTENT_TYPES } from "./assets";
import { blobStore } from "./blobStore";
import { sha256Hex } from "./crypto";
import { appendUpdates, loadDoc } from "./docLoad";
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
): Promise<{ result: unknown } | null> {
  const { fileId } = access;
  const livePages = async () =>
    new Set(new ShellDoc((await loadDoc(ctx, fileId, SHELL)).ydoc).pages().map((page) => page.id));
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

async function fileAccess(ctx: ActionCtx, hash: string, fileId: unknown) {
  if (typeof fileId !== "string") throw new ToolError("Pass a fileId.");
  return ctx.runQuery(internal.mcpLocal.access, { hash, fileId });
}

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
      const access = await fileAccess(ctx, hash, body.fileId);
      const loaded = await loadDoc(ctx, access.fileId, checkDocName(String(body.doc)));
      return { state: toBase64(Y.encodeStateAsUpdate(loaded.ydoc)) };
    }
    case "push": {
      const access = await fileAccess(ctx, hash, body.fileId);
      if (!access.write) throw new ToolError(READ_ONLY);
      const data = fromBase64(String(body.update ?? ""));
      if (!data.length) return { pushed: false };
      await appendUpdates(ctx, access.fileId, [{ doc: checkDocName(String(body.doc)), data }], { by: access.by });
      return { pushed: true };
    }
    case "docOp": {
      const op = String(body.op);
      const access = await fileAccess(ctx, hash, body.fileId);
      const kept = await bookkeeping(ctx, access, op, (body.args as Record<string, unknown>) ?? {});
      if (kept) return kept.result;
      const writes = CLOUD_WRITE_OPS.has(op);
      if (!writes && !CLOUD_READ_OPS.has(op)) throw new ToolError(`That doc op runs on your machine: ${op}`);
      if (writes && !access.write) throw new ToolError(READ_ONLY);
      await ctx.runMutation(internal.mcpLocal.chargeCloud, { hash });
      // Credited to the key's own agent, whatever the request says.
      const args = {
        ...((body.args as Record<string, unknown>) ?? {}),
        agent: { keyId: access.keyId, name: access.agentName },
      };
      const answered = await ctx.runAction(internal.docOps.run, {
        fileId: access.fileId,
        op,
        args: JSON.stringify(args),
      });
      const parsed = JSON.parse(answered) as { ok: boolean; result?: unknown; error?: string };
      if (!parsed.ok) throw new ToolError(parsed.error ?? "Straye couldn't finish that.");
      return parsed.result ?? null;
    }
    case "storeImage": {
      const access = await fileAccess(ctx, hash, body.fileId);
      if (!access.write) throw new ToolError(READ_ONLY);
      await ctx.runMutation(internal.mcpLocal.chargeCloud, { hash });
      return storeDataUrlImage(ctx, access.fileId, access.keyId, String(body.dataUrl ?? ""));
    }
    case "publish": {
      const access = await fileAccess(ctx, hash, body.fileId);
      if (!access.write) throw new ToolError(READ_ONLY);
      const shell = await loadDoc(ctx, access.fileId, SHELL);
      const pageId = checkDocName(String(body.pageId));
      if (!new ShellDoc(shell.ydoc).pages().some((page) => page.id === pageId)) return { published: false };
      const { published } = await publishLoaded(ctx, access.fileId, shell, await loadDoc(ctx, access.fileId, pageId));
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
    case "fonts": {
      const access = await fileAccess(ctx, hash, body.fileId);
      return ctx.runQuery(internal.mcp.fileFonts, { fileId: access.fileId });
    }
    default:
      throw new ToolError(`Unknown request: ${String(body.type)}`);
  }
}
