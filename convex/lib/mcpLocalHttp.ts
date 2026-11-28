import { ConvexError } from "convex/values";
import * as Y from "yjs";
import { KeyRefused } from "../../src/lib/server/mcp/convex";
import { ToolError } from "../../src/lib/server/mcp/results";
import type { McpOp } from "../../src/lib/server/mcp/tools";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { storeDataUrlImage } from "../assets";
import { assetKeyFromUrl, CONTENT_TYPES } from "./assets";
import { blobStore } from "./blobStore";
import { sha256Hex } from "./crypto";
import { appendUpdates, loadDoc } from "./docLoad";
import { mcpOp } from "./mcpOps";
import { checkDocName } from "./syncAccess";

// POST <CONVEX_SITE_URL>/mcp/local: what the local MCP server (`straye mcp`, packages/cli) needs from the service.
// The tools run on the person's machine: their docs load here, change there, and come back as one Yjs update, so a
// call costs the service a read and a write instead of a Node action holding the whole file. Authorization is the
// same bearer as /mcp (an access key or an OAuth token), checked by hash on every request.
//
// Bodies are JSON with a `type`:
//   op         a convex/mcp.ts op (lib/mcpOps.ts) with the caller's hash; begin counts the call as local
//   read       a doc's whole state, as one base64 Yjs update
//   push       appends one base64 Yjs update to a doc (editors, in a workspace that isn't read only)
//   docOp      a doc op that stays on the service (docOps.ts run): moves and copies across pages, render pages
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
      if (!access.write) throw new ToolError("This agent can read files here but not change them.");
      const data = fromBase64(String(body.update ?? ""));
      if (!data.length) return { pushed: false };
      await appendUpdates(ctx, access.fileId, [{ doc: checkDocName(String(body.doc)), data }], { by: access.by });
      return { pushed: true };
    }
    case "docOp": {
      const access = await fileAccess(ctx, hash, body.fileId);
      const answered = await ctx.runAction(internal.docOps.run, {
        fileId: access.fileId,
        op: String(body.op),
        args: JSON.stringify(body.args ?? {}),
      });
      const parsed = JSON.parse(answered) as { ok: boolean; result?: unknown; error?: string };
      if (!parsed.ok) throw new ToolError(parsed.error ?? "Straye couldn't finish that.");
      return parsed.result ?? null;
    }
    case "storeImage": {
      const access = await fileAccess(ctx, hash, body.fileId);
      if (!access.write) throw new ToolError("This agent can read files here but not change them.");
      return storeDataUrlImage(ctx, access.fileId, access.keyId, String(body.dataUrl ?? ""));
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
