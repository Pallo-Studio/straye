"use node";
import { installDocEngines } from "@straye/doc/engines";

import { ConvexError, v } from "convex/values";
import { KeyRefused } from "../src/lib/server/mcp/convex";
import { errorResult, ToolError } from "../src/lib/server/mcp/results";
import { callTool, type ToolHost } from "../src/lib/server/mcp/tools";
import { mayLoad, publicFetch } from "../src/lib/server/render/network";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction } from "./_generated/server";
import { storeBytes, storeDataUrlImage, storeExportFile } from "./assets";
import { runDocOp } from "./docOps";
import { assetKeyFromUrl, CONTENT_TYPES } from "./lib/assets";
import { blobStore } from "./lib/blobStore";
import { siteUrl } from "./lib/env";
import { mcpOp } from "./lib/mcpOps";
import { makeRenderer, siteOrigin } from "./render";

// Booleans (paper.js) and shader fills load up front here; the editor loads them only when a file needs them.
installDocEngines();

// One MCP tool call, in Node: the /mcp HTTP action (http.ts, src/lib/server/mcp/handler.ts) has checked the bearer
// and counted the call, and hands the tool here with who it acts as. Everything the tool needs is called in this
// action directly: convex/mcp.ts for file and team data, docOps ops on the live docs, assets.ts for images and
// exports, and the deployment's renderer (render.ts). The result goes back as JSON text.

/** A refusal from one of Convex's own helpers (assets.ts), as the agent reads it. */
async function asTool<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ConvexError) throw new ToolError(String((error.data as { message?: string }).message));
    throw error;
  }
}

function hostFor(ctx: ActionCtx, renderer: ToolHost["renderer"]): ToolHost {
  const fileIdOf = (fileId: string) => fileId as Id<"files">;
  return {
    op: (op, args) => mcpOp(ctx, op, args),
    docOp: (fileId, op, args) => runDocOp(ctx, fileIdOf(fileId), op, args),
    storeImage: (fileId, keyId, dataUrl) => asTool(() => storeDataUrlImage(ctx, fileIdOf(fileId), keyId, dataUrl)),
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
    renderer,
    // URLs agents hand over (place_rive's url) are fetched only from the public internet.
    mayFetch: (url) => mayLoad(url, new Set()),
    // And fetched through connections that check each address they dial, so a name can't rebind between the two.
    fetcher: publicFetch,
    appOrigin: siteUrl(),
    siteOrigin: siteOrigin(),
  };
}

export const call = internalAction({
  args: {
    hash: v.string(),
    // convex/mcp.ts identity's shape, as begin answered it a moment ago.
    identity: v.any(),
    name: v.string(),
    /** The tool's arguments as JSON text: they carry keys Convex values don't allow everywhere. */
    args: v.string(),
    deadline: v.number(),
  },
  returns: v.string(),
  handler: async (ctx, input): Promise<string> => {
    const renderer = await makeRenderer(ctx);
    const host = hostFor(ctx, renderer);
    try {
      const result = await callTool(
        { host, identity: input.identity, hash: input.hash, origin: host.appOrigin, deadline: input.deadline },
        input.name,
        JSON.parse(input.args) as Record<string, unknown>,
      );
      return JSON.stringify(result);
    } catch (error) {
      if (error instanceof ToolError || error instanceof KeyRefused) return JSON.stringify(errorResult(error.message));
      console.error("MCP tool failed", input.name, error);
      return JSON.stringify(
        errorResult(`${input.name} failed: ${error instanceof Error ? error.message : String(error)}`),
      );
    } finally {
      await renderer?.release();
    }
  },
});
