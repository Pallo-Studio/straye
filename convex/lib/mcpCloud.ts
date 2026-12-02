import { installDocEngines } from "@straye/doc/engines";
import { ConvexError } from "convex/values";
import { KeyRefused } from "../../src/lib/server/mcp/convex";
import { hostDocOp } from "../../src/lib/server/mcp/doc-host";
import { errorResult, ToolError, type ToolResult } from "../../src/lib/server/mcp/results";
import { callTool, type McpOp, type ToolHost } from "../../src/lib/server/mcp/tools";
import { NO_RENDERER } from "../../src/lib/server/render/page";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { storeBytes, storeExportFile } from "../assets";
import { assetKeyFromUrl, CONTENT_TYPES } from "./assets";
import { blobStore } from "./blobStore";
import { siteUrl } from "./env";
import { hostIO } from "./mcpLocalHttp";
import { mcpOp } from "./mcpOps";

// The cloud MCP server's tool calls, run in Convex's default runtime inside the /mcp HTTP action (lib/mcpHttp.ts)
// instead of a Node action each. The doc ops agents call most run here as the local MCP server runs them
// (src/lib/server/mcp/doc-host.ts), reading and writing the file's docs directly; the rest go to the Node action as
// before (docOps.ts). A tool that draws needs the renderer, which only Node has: it answers NEEDS_NODE and the call
// runs in the Node action (mcpTools.ts) instead. A call costs a fraction of a 512 MB Node action this way.

// Booleans (paper.js) and shader fills, as in the Node action.
installDocEngines();

export const NEEDS_NODE = Symbol("needs node");

/**
 * Tools that draw with the renderer, which only the Node action has. place_rive and place_spline read their file
 * with it (and fetch URLs, which only Node can check).
 */
const DRAWING_TOOLS = new Set([
  "get_screenshot",
  "get_fill_image",
  "export",
  "export_combined_pdf",
  "place_rive",
  "place_spline",
]);

/**
 * Whether a call goes straight to the Node action: a tool that draws, decided before it runs, since some write first
 * and draw after (set_page_seo writes the page's SEO, then renders the frame given as its social image), and running
 * them again in Node would write twice.
 */
export function drawsWith(name: string, args: Record<string, unknown>): boolean {
  if (DRAWING_TOOLS.has(name)) return true;
  if (name === "set_page_seo") {
    const image = (args.seo as { socialImage?: unknown } | undefined)?.socialImage;
    return Boolean(image && typeof image === "object" && !(image as { url?: unknown }).url);
  }
  return false;
}

/**
 * A file whose largest doc is stored at more than this runs in the Node action: an opened page takes 10 to 20 times
 * its stored size in memory, and the default runtime has 64 MB for everything.
 */
export const LARGEST_DOC_HERE = 1024 * 1024;

/** Set MCP_TOOLS_RUNTIME=node on the deployment to run every tool call in the Node action, as before. */
export function cloudToolsOn(): boolean {
  return process.env.MCP_TOOLS_RUNTIME?.trim().toLowerCase() !== "node";
}

/** A refusal from one of Convex's own helpers (assets.ts), as the agent reads it. */
async function asTool<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ConvexError) throw new ToolError(String((error.data as { message?: string }).message));
    throw error;
  }
}

function cloudHost(ctx: ActionCtx, hash: string): ToolHost {
  const io = hostIO(ctx, hash, "cloud");
  const fileIdOf = (fileId: string) => fileId as Id<"files">;
  return {
    async op<T>(op: McpOp, args: Record<string, unknown>): Promise<T> {
      const answer = await mcpOp<T>(ctx, op, args);
      // Every tool resolves its file here first (a URL, a path, or none for the one the person has open), before it
      // reads any doc: a file too big to open in this runtime stops the call, which then runs in the Node action.
      if (op === "file") {
        const { id } = answer as { id: string };
        if ((await ctx.runQuery(internal.mcpLocal.largestDoc, { fileId: id })) > LARGEST_DOC_HERE)
          throw new ToolError(TOO_BIG_HERE);
      }
      return answer;
    },
    docOp: hostDocOp(io),
    storeImage: (fileId, _keyId, dataUrl) => asTool(() => io.storeImage(fileId, dataUrl)),
    storeAsset: (fileId, keyId, bytes, contentType) =>
      asTool(() => storeBytes(ctx, fileIdOf(fileId), `agent:${keyId}`, bytes, contentType)),
    storeExport: (fileId, keyId, name, extension, contentType, bytes) =>
      asTool(() =>
        storeExportFile(ctx, { fileId: fileIdOf(fileId), agentKeyId: keyId, name, extension, contentType, bytes }),
      ),
    async deleteAsset(url) {
      const key = assetKeyFromUrl(url);
      if (key) await blobStore(ctx).delete(key);
    },
    async readAsset(url) {
      const key = assetKeyFromUrl(url);
      if (!key) return null;
      const stored = await blobStore(ctx).get(key);
      if (!stored) return "missing";
      const extension = key.slice(key.lastIndexOf(".") + 1);
      return { bytes: await stored.bytes(), contentType: stored.contentType ?? CONTENT_TYPES[extension] ?? "" };
    },
    renderer: null,
    appOrigin: siteUrl(),
    siteOrigin: (process.env.CONVEX_SITE_URL ?? "").replace(/\/+$/, ""),
  };
}

/** The refusal that hands a call on a file too big for this runtime to the Node action; agents never see it. */
const TOO_BIG_HERE = "This file is too big to open here.";

/** A result (or error) that means the call has to run in the Node action instead. */
const NODE_ANSWERS = new Set([NO_RENDERER, TOO_BIG_HERE]);
const needsNode = (result: ToolResult) =>
  result.isError === true &&
  result.content.some((block) => block.type === "text" && NODE_ANSWERS.has(block.text ?? ""));

/** Runs one tool call here, or answers NEEDS_NODE for a tool that draws. Errors come back as the agent reads them. */
export async function callToolHere(
  ctx: ActionCtx,
  input: { hash: string; identity: unknown; name: string; args: Record<string, unknown>; deadline: number },
): Promise<ToolResult | typeof NEEDS_NODE> {
  const host = cloudHost(ctx, input.hash);
  try {
    const result = await callTool(
      { host, identity: input.identity as never, hash: input.hash, origin: host.appOrigin, deadline: input.deadline },
      input.name,
      input.args,
    );
    return needsNode(result) ? NEEDS_NODE : result;
  } catch (error) {
    if (error instanceof ToolError && NODE_ANSWERS.has(error.message)) return NEEDS_NODE;
    if (error instanceof ToolError || error instanceof KeyRefused) return errorResult(error.message);
    console.error("MCP tool failed", input.name, error);
    return errorResult(`${input.name} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
