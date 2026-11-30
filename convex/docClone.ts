"use node";

import { ShellDoc } from "@straye/doc";
import { installDocEngines } from "@straye/doc/engines";
import { ConvexError, v } from "convex/values";
import * as Y from "yjs";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction } from "./_generated/server";
import { newAssetKey } from "./lib/assets";
import { blobStore } from "./lib/blobStore";
import { moveDocAssets } from "./lib/cloneAssets";
import { appendUpdates, loadDoc } from "./lib/docLoad";
import { SHELL } from "./lib/syncAccess";

// Booleans (paper.js) and shader fills load up front here; the editor loads them only when a file needs them.
installDocEngines();

// Fills a just-made copy of a file (files.duplicate, Copy to organisation, MCP create_file with a clone) from its
// original: the shell and every page it lists, each written as the copy's first update. The copy owns its images:
// every upload the docs point at is copied under the copy's prefix and the copied docs point there
// (lib/cloneAssets.ts), and the dashboard picture it started out sharing becomes its own, so deleting the original
// for good (which purges its blobs) leaves the copy whole.

/** Copies blobs under new keys, a file at a time; missing ones are skipped. Answers how many were copied. */
async function copyBlobs(ctx: ActionCtx, to: Id<"files">, moves: [string, string][]): Promise<number> {
  const blobs = blobStore(ctx);
  let copied = 0;
  for (const [from, key] of moves) {
    if (await blobs.exists(key)) continue;
    const source = await blobs.get(from);
    if (!source) continue;
    try {
      await blobs.put(key, await source.bytes(), {
        ...(source.contentType ? { contentType: source.contentType } : {}),
        meta: { ...source.meta, fileId: to },
        cacheControl: "public, max-age=31536000, immutable",
        // The copy's mutation held room for its images (lib/storage.ts holdRoomForCopies).
        hold: to,
      });
    } catch (error) {
      // An image the original gained after the copy was made, with no room left for it: the copy goes ahead
      // without it rather than not at all.
      if (error instanceof ConvexError && (error.data as { code?: string })?.code === "quota") continue;
      throw error;
    }
    copied++;
  }
  return copied;
}

export const cloneFile = internalAction({
  args: { from: v.id("files"), to: v.id("files") },
  returns: v.object({ docs: v.number(), assets: v.number() }),
  handler: async (ctx, { from, to }) => {
    try {
      return await cloneDocs(ctx, from, to);
    } finally {
      // Whatever room the copy didn't use goes back, whether it finished or not.
      await ctx.runMutation(internal.blobs.releaseHold, { fileId: to });
    }
  },
});

async function cloneDocs(ctx: ActionCtx, from: Id<"files">, to: Id<"files">) {
  {
    const shell = await loadDoc(ctx, from, SHELL);
    const pageIds = new ShellDoc(shell.ydoc).pages().map((page) => page.id);
    const docs = [{ doc: SHELL, ydoc: shell.ydoc }];
    for (const pageId of pageIds) docs.push({ doc: pageId, ydoc: (await loadDoc(ctx, from, pageId)).ydoc });
    // The loaded docs are this action's own copies: rewritten in memory, never saved back to the original.
    const keys = new Set<string>();
    for (const { ydoc } of docs) for (const key of moveDocAssets(ydoc, from, to)) keys.add(key);
    // The images first, so the copy never points at something that isn't there yet.
    const assets = await copyBlobs(
      ctx,
      to,
      [...keys].map((key) => [key, `assets/${to}/${key.slice(key.lastIndexOf("/") + 1)}`]),
    );
    // Split across calls as needed: a big page is more than one mutation may carry.
    await appendUpdates(
      ctx,
      to,
      docs.map(({ doc, ydoc }) => ({ doc, data: Y.encodeStateAsUpdate(ydoc) })),
      { by: "system", quiet: true },
    );
    // The copy's pages are published into its shell as any edited page would be.
    for (const pageId of pageIds) await ctx.runAction(internal.docWork.publish, { fileId: to, pageId });
    await ownThumbnail(ctx, to);
    return { docs: docs.length, assets };
  }
}

/** The copy's card starts out on its original's picture; it gets its own copy of it under thumbnails/<copyId>/. */
async function ownThumbnail(ctx: ActionCtx, to: Id<"files">) {
  const shared: string | null = await ctx.runQuery(internal.rooms.thumbnailKeyOf, { fileId: to });
  if (!shared || shared.startsWith(`thumbnails/${to}/`)) return;
  const key = newAssetKey("thumbnails", to, shared.slice(shared.lastIndexOf(".") + 1));
  const copied = await copyBlobs(ctx, to, [[shared, key]]);
  const adopted: boolean = await ctx.runMutation(internal.rooms.adoptThumbnail, {
    fileId: to,
    shared,
    key: copied ? key : null,
  });
  if (copied && !adopted) await blobStore(ctx).delete(key);
}
