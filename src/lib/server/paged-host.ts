import type { NodeData, NodeSpec } from "@straye/doc";
import type { ConvexEnv } from "./mcp/convex";
import { ToolError } from "./mcp/results";
import type { McpRoomCall, RenderFont } from "./mcp/room-rpc";
import { DATA_URL, type RoomOutcome } from "./mcp/room-tools";
import { agentUserId } from "./mcp/working";
import type { DuplicateCopy, MoveTarget, Received } from "./page-ops";
import type { CommentRead, PagedHost, ShellOutline } from "./paged-mcp";

// The Worker's PagedHost (paged-mcp.ts): a file's docs live in Convex, and every operation on them runs there, in
// Node (convex/docOps.ts), through one route, POST /docs/op on the deployment's site URL, with the INTERNAL_API_SECRET
// both sides hold. The Worker has already checked the agent's key and the file.
//
// Images in data: URLs are the one thing done here: uploads still live in R2, which only the Worker can write, so a
// page tool's data: URLs are stored first and the call goes to Convex with their /api/assets URLs instead.

export type DocsEnv = ConvexEnv & { FILES?: Pick<R2Bucket, "put"> };

/** One operation on a file's docs, in Convex. Its refusals (not found, can't move that) come back as ToolErrors. */
export async function docOp<T>(env: ConvexEnv, fileId: string, op: string, args: Record<string, unknown>): Promise<T> {
  const base = env.CONVEX_SITE_URL?.trim().replace(/\/+$/, "");
  const secret = env.INTERNAL_API_SECRET?.trim();
  if (!base || !secret) throw new Error("CONVEX_SITE_URL or INTERNAL_API_SECRET is not set on the Worker.");
  const response = await fetch(`${base}/docs/op`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fileId, op, args }),
  });
  if (!response.ok) throw new Error(`Convex answered ${response.status} for ${op}.`);
  const body = (await response.json()) as { ok: boolean; result?: T; code?: string; error?: string };
  if (body.ok) return body.result as T;
  if (body.code === "tool") throw new ToolError(body.error ?? "Straye couldn't finish that.");
  throw new Error(body.error ?? `${op} failed.`);
}

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};
const MAX_BYTES = 25 * 1024 * 1024;

function randomKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Stores a data: URL image with the file, like an upload from the editor, and returns its URL. */
export async function storeDataUrl(
  bucket: Pick<R2Bucket, "put">,
  fileId: string,
  keyId: string,
  dataUrl: string,
): Promise<string> {
  const match = /^data:([\w/+.-]+)(?:;[\w=-]+)*;base64,(.*)$/s.exec(dataUrl);
  const type = match?.[1]?.toLowerCase() ?? "";
  const extension = EXTENSIONS[type];
  if (!match || !extension)
    throw new ToolError("That data: URL isn't an image Straye can place (PNG, JPG, WebP, GIF, AVIF or SVG).");
  let binary: string;
  try {
    binary = atob(match[2] ?? "");
  } catch {
    throw new ToolError("That data: URL isn't valid base64.");
  }
  if (binary.length > MAX_BYTES) throw new ToolError("Images can be up to 25 MB.");
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const key = `assets/${fileId}/${randomKey()}.${extension}`;
  await bucket.put(key, bytes, {
    httpMetadata: {
      contentType: type === "image/jpg" ? "image/jpeg" : type,
      cacheControl: "public, max-age=31536000, immutable",
    },
    customMetadata: { fileId, uploadedBy: agentUserId(keyId) },
  });
  return `/api/assets/${key}`;
}

/**
 * A call's arguments with every data: URL image (in markup, styles, wherever) swapped for the URL it is stored at.
 * `stored` remembers each, so a call that runs on several pages stores an image once.
 */
export async function storeDataUrls(
  value: unknown,
  store: (dataUrl: string) => Promise<string>,
  stored = new Map<string, Promise<string>>(),
): Promise<unknown> {
  if (typeof value === "string") {
    const found = value.match(DATA_URL);
    if (!found) return value;
    let out = value;
    for (const dataUrl of new Set(found)) {
      const clean = dataUrl.replace(/\s+/g, "");
      let url = stored.get(clean);
      if (!url) {
        url = store(clean);
        stored.set(clean, url);
      }
      out = out.split(dataUrl).join(await url);
    }
    return out;
  }
  if (Array.isArray(value)) return Promise.all(value.map((item) => storeDataUrls(item, store, stored)));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = await storeDataUrls(item, store, stored);
    return out;
  }
  return value;
}

export type DocsHost = PagedHost & {
  commentContext(pageId: string, nodeIds: string[]): Promise<CommentRead>;
};

export function pagedHost(env: DocsEnv, fileId: string, call?: Pick<McpRoomCall, "agent">): DocsHost {
  const op = <T>(name: string, args: Record<string, unknown> = {}) => docOp<T>(env, fileId, name, args);
  const agent = call?.agent;
  const stored = new Map<string, Promise<string>>();
  const withImages = async (each: McpRoomCall): Promise<McpRoomCall> => {
    const bucket = env.FILES;
    if (!bucket || !JSON.stringify(each.args).includes("data:image")) return each;
    const args = (await storeDataUrls(
      each.args,
      (dataUrl) => storeDataUrl(bucket, fileId, each.agent.keyId, dataUrl),
      stored,
    )) as Record<string, unknown>;
    return { ...each, args };
  };
  return {
    shell: {
      outline: () => op<ShellOutline>("outline"),
      locate: async (nodeIds) => new Map(Object.entries(await op<Record<string, string>>("locate", { nodeIds }))),
      textPages: (prefix) => op<string[]>("textPages", { prefix }),
      mcp: (each) => op<RoomOutcome>("shellMcp", { call: each }),
      working: (who, pageId, touched, release) =>
        op<void>("working", { agent: who, pageId, touched, ...(release ? { release } : {}) }),
      pendingMoves: async (nodeIds) => {
        const rows = await op<{ nodeId: string; from: string; to: string }[]>("pendingMoves", { nodeIds });
        return new Map(rows.map((row) => [row.nodeId, { from: row.from, to: row.to }]));
      },
      noteMoves: (nodeIds, from, to) => op<void>("noteMoves", { nodeIds, from, to }),
      clearMoves: (nodeIds) => op<void>("clearMoves", { nodeIds }),
    },
    page(pageId) {
      return {
        mcp: async (each) => op<RoomOutcome>("pageMcp", { pageId, call: await withImages(each) }),
        takeForMove: (nodeId) => op<NodeData[]>("takeForMove", { pageId, nodeId }),
        receiveMove: (nodes, target: MoveTarget) => op<Received>("receiveMove", { pageId, nodes, target, agent }),
        releaseMove: (ids) =>
          op<{ released: string[]; parents: { parentId: string; childIds: string[] }[] }>("releaseMove", {
            pageId,
            ids,
            agent,
          }),
        copyForDuplicate: (nodeId) => op<{ spec: NodeSpec; subtree: string[] }>("copyForDuplicate", { pageId, nodeId }),
        receiveDuplicate: (opId, copy, parentId) =>
          op<DuplicateCopy>("receiveDuplicate", { pageId, opId, copy, parentId, agent }),
      };
    },
    commentContext: (pageId, nodeIds) => op<CommentRead>("commentContext", { pageId, nodeIds }),
  };
}

/** The render page's HTML for nodes on one page (mcp/render-route.ts). */
export function renderPageHtml(
  env: ConvexEnv,
  fileId: string,
  pageId: string,
  nodeIds: string[],
  origin: string,
  fonts: RenderFont[],
): Promise<string> {
  return docOp<string>(env, fileId, "renderHtml", { pageId, nodeIds, origin, fonts });
}

/** What a file's thumbnail draws: its first page's top-level nodes, or null for an empty file. */
export function thumbnailTarget(
  env: ConvexEnv,
  fileId: string,
): Promise<{ pageId: string; nodeIds: string[]; background: string } | null> {
  return docOp(env, fileId, "thumbnailTarget", {});
}
