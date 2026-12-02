"use node";

import { ActionRetrier, type RunId } from "@convex-dev/action-retrier";
import { RIVE_RUNTIME_PATH, SPLINE_RUNTIME_PATH } from "@straye/doc";
import { installDocEngines } from "@straye/doc/engines";
import { v } from "convex/values";
import { THUMBNAIL_FORMAT } from "../src/lib/page-thumbnail";
import { thumbnailImage } from "../src/lib/server/mcp/browser";
import type { RenderFont } from "../src/lib/server/mcp/room-rpc";
import {
  type CloudflareAction,
  type CloudflareAnswer,
  type CloudflareCall,
  type CloudflareConfig,
  cloudflareRenderer,
  sendCloudflare,
} from "../src/lib/server/render/cloudflare";
import { type Renderer, rendererConfig } from "../src/lib/server/render/page";
import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction } from "./_generated/server";
import { storeThumbnail } from "./assets";
import { runDocOp } from "./docOps";
import { assetBases } from "./lib/assets";
import type { DrawResult } from "./thumbnailWork";

// Booleans (paper.js) and shader fills load up front here; the editor loads them only when a file needs them.
installDocEngines();

// The deployment's renderer, for the MCP tools (mcpTools.ts) and server-drawn thumbnails, in Node
// (src/lib/server/render/page.ts has the choice of backend):
//   CHROMIUM_URL                               a self-hosted Chromium over the DevTools protocol (puppeteer-core)
//   CF_ACCOUNT_ID, CF_BROWSER_RENDERING_TOKEN  Cloudflare Browser Rendering's REST API, each call through the action
//                                              retrier, so a 429 or a 5xx is tried again with backoff
//   neither                                    no renderer: screenshots and exports say what to set up
//
// A REST call's request and answer go through file storage rather than the retrier's arguments and result, which
// are documents (1 MB at most); a render page with its scripts, or a 2x PNG, can be more.

const retrier = new ActionRetrier(components.actionRetrier, { initialBackoffMs: 1_000, base: 2, maxFailures: 4 });

/** How long one REST call may take with its retries before the tool gives up on it. */
const CALL_BUDGET_MS = 150_000;
/** The longest a Retry-After makes a retry wait, on top of the retrier's backoff. */
const MAX_RETRY_AFTER_MS = 10_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function cloudflareConfig(): CloudflareConfig {
  const config = rendererConfig(process.env);
  if (config?.kind !== "cloudflare") throw new Error("Cloudflare Browser Rendering isn't set up on this deployment.");
  return config;
}

/**
 * One Browser Rendering REST call, run by the retrier. A transient failure (429, 5xx, no answer) throws, so the
 * retrier tries again, after the Retry-After the API asked for; anything else is the answer, stored for the caller.
 */
export const cloudflareCall = internalAction({
  args: { action: v.union(v.literal("content"), v.literal("screenshot"), v.literal("pdf")), bodyId: v.id("_storage") },
  returns: v.union(
    v.object({ answerId: v.id("_storage"), contentType: v.string() }),
    v.object({ status: v.number(), error: v.string() }),
  ),
  handler: async (ctx, { action, bodyId }) => {
    const blob = await ctx.storage.get(bodyId);
    if (!blob) return { status: 400, error: "The render request is gone." };
    const body = JSON.parse(await blob.text()) as Record<string, unknown>;
    const answer = await sendCloudflare(cloudflareConfig(), { action, body });
    if (answer.ok) {
      const answerId = await ctx.storage.store(
        new Blob([answer.bytes.slice().buffer as ArrayBuffer], { type: answer.contentType }),
      );
      return { answerId, contentType: answer.contentType };
    }
    if (answer.transient) {
      if (answer.retryAfterMs) await sleep(Math.min(answer.retryAfterMs, MAX_RETRY_AFTER_MS));
      throw new Error(answer.error);
    }
    return { status: answer.status, error: answer.error };
  },
});

/** Sends a call through the retrier and waits for its answer. */
async function sendRetried(ctx: ActionCtx, call: CloudflareCall): Promise<CloudflareAnswer> {
  const bodyId = await ctx.storage.store(new Blob([JSON.stringify(call.body)], { type: "application/json" }));
  let runId: RunId | null = null;
  try {
    runId = await retrier.run(ctx, internal.render.cloudflareCall, {
      action: call.action as CloudflareAction,
      bodyId,
    });
    const started = Date.now();
    for (let wait = 100; ; wait = Math.min(wait * 1.5, 1_000)) {
      const status = await retrier.status(ctx, runId);
      if (status.type === "completed") {
        const result = status.result;
        if (result.type !== "success")
          return {
            ok: false,
            status: 503,
            error: result.type === "failed" ? result.error : "The render call was canceled.",
            transient: false,
          };
        const value = result.returnValue as {
          answerId?: Id<"_storage">;
          contentType?: string;
          status?: number;
          error?: string;
        };
        if (!value.answerId)
          return { ok: false, status: value.status ?? 500, error: value.error ?? "No answer.", transient: false };
        const answer = await ctx.storage.get(value.answerId);
        await ctx.storage.delete(value.answerId);
        if (!answer) return { ok: false, status: 500, error: "The render answer is gone.", transient: false };
        return { ok: true, bytes: new Uint8Array(await answer.arrayBuffer()), contentType: value.contentType ?? "" };
      }
      if (Date.now() - started > CALL_BUDGET_MS) {
        await retrier.cancel(ctx, runId);
        return { ok: false, status: 504, error: "Browser Rendering didn't answer in time.", transient: false };
      }
      await sleep(wait);
    }
  } finally {
    await ctx.storage.delete(bodyId).catch(() => {});
    if (runId) await retrier.cleanup(ctx, runId).catch(() => {});
  }
}

/** The deployment's renderer, or null when it has none. Release it when the action is done. */
export async function makeRenderer(ctx: ActionCtx): Promise<Renderer | null> {
  const config = rendererConfig(process.env);
  if (!config) return null;
  if (config.kind === "cloudflare") return cloudflareRenderer((call) => sendRetried(ctx, call));
  // Loaded only here: puppeteer-core is Node only and heavy, and most actions never draw.
  const { chromiumRenderer } = await import("../src/lib/server/render/chromium");
  // The deployment's own origins may sit inside the renderer's network (a self-hosted stack); everything else a page
  // asks for must be on the public internet (render/network.ts).
  // The app (SITE_URL) too, but only under the paths it serves the Rive and Spline runtimes at, which render pages
  // with embeds load: nothing else the app answers is a page's business. Spline's runtime is a script the page
  // loads by URL (src/lib/server/mcp/spline-embeds.ts), so its path is where page scripts may come from.
  const runtime = appOrigin() ? `${appOrigin()}${RIVE_RUNTIME_PATH}` : "";
  const spline = appOrigin() ? `${appOrigin()}${SPLINE_RUNTIME_PATH}/` : "";
  return chromiumRenderer(
    config.url,
    [siteOrigin(), runtime, ...assetBases()].filter(Boolean),
    [spline].filter(Boolean),
  );
}

/** The app (SITE_URL), which serves the pinned Rive and Spline runtimes (scripts/rive-runtime.ts, spline-runtime.ts). */
export const appOrigin = () => (process.env.SITE_URL ?? "").replace(/\/+$/, "");

/** The Convex site, where render pages resolve relative URLs (uploads are absolute already). */
export const siteOrigin = () => (process.env.CONVEX_SITE_URL ?? "").replace(/\/+$/, "");

/**
 * Draws a file's dashboard thumbnail after agents' edits (booked by thumbnailWork.ts), as an editor's browser draws
 * it (src/lib/page-thumbnail.ts): its first page's top-level nodes fit to the card. Only edits to the first page or
 * the shell change the picture; anything else is skipped, as is a file with no renderer or nothing to draw.
 */
export const drawThumbnail = internalAction({
  args: { fileId: v.id("files"), docs: v.array(v.string()) },
  returns: v.any(),
  handler: async (ctx, { fileId, docs }): Promise<DrawResult> => {
    const renderer = await makeRenderer(ctx);
    if (!renderer) return { ok: false, skipped: "no renderer" };
    try {
      const file = await ctx.runQuery(internal.thumbnailWork.fileExists, { fileId });
      if (!file) return { ok: false, skipped: "the file is gone" };
      const target = await runDocOp<{ pageId: string; nodeIds: string[]; background: string } | null>(
        ctx,
        fileId,
        "thumbnailTarget",
        {},
      );
      if (!target) return { ok: false, skipped: "the first page is empty" };
      if (docs.length && !docs.includes(target.pageId) && !docs.includes("shell"))
        return { ok: false, skipped: "the edits weren't on the first page" };
      const fonts: RenderFont[] = await ctx.runQuery(internal.mcp.fileFonts, { fileId });
      const html = await runDocOp<string>(ctx, fileId, "renderHtml", {
        pageId: target.pageId,
        nodeIds: target.nodeIds,
        origin: siteOrigin(),
        fonts,
      });
      const bytes = await thumbnailImage({ renderer }, html, target.nodeIds, target.background);
      const key = await storeThumbnail(ctx, fileId, bytes, "image/webp", THUMBNAIL_FORMAT);
      return { ok: true, key };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      await renderer.release();
    }
  },
});
