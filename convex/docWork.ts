"use node";

import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { ShellDoc, toPageSnapshot, toShellSnapshot } from "@straye/doc";
import { installDocEngines } from "@straye/doc/engines";
import { v } from "convex/values";
import * as Y from "yjs";
import { buildManifest, MANIFEST_FORMAT, manifestHash, savePageVersion } from "../src/lib/server/version-manifest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, internalAction } from "./_generated/server";
import { blobStore } from "./lib/blobStore";
import { loadDoc } from "./lib/docLoad";
import { openPage, publishLoaded } from "./lib/publish";
import { SHELL } from "./lib/syncAccess";
import { SNAPSHOT_CHUNK_BYTES } from "./lib/syncWire";

// Booleans (paper.js) and shader fills load up front here; the editor loads them only when a file needs them.
installDocEngines();

const gzipAsync = promisify(gzip);
/** The most folded updates listed on a snapshot's head. */
const FOLDED_KEPT = 4_000;

// The work on docs the sweep starts (syncWork.ts), in Node: compaction, publishing a page into its shell, and
// versions. Each loads the docs it needs from Convex (lib/docLoad.ts), changes them with the same code the editor
// and the old rooms use, and appends what changed.

/**
 * Folds a doc's settled updates into a new snapshot generation: chunks first, then the head moves to them in one
 * mutation, then the old chunks and folded updates are deleted. Readers part way through the old generation see its
 * chunks disappear and start over. `pack`: also when nothing was folded, to store an older snapshot gzipped.
 */
export const compact = internalAction({
  args: {
    fileId: v.id("files"),
    doc: v.string(),
    pack: v.optional(v.boolean()),
    /** The booking the sweep made for it (docStore.ts holdBooking). */
    booked: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { fileId, doc, pack, booked: given }) => {
    const booked = await ctx.runMutation(internal.docStore.bookCompaction, { fileId, doc, held: given });
    if (booked === null) return null;
    try {
      const loaded = await loadDoc(ctx, fileId, doc, { until: Date.now() - 30_000 });
      if (!loaded.updates && !(pack && !loaded.packed)) {
        await ctx.runMutation(internal.docStore.releaseCompaction, { fileId, doc, booked });
        return null;
      }
      const state = Y.encodeStateAsUpdate(loaded.ydoc);
      const stored = new Uint8Array(await gzipAsync(state));
      const gen = loaded.gen + 1;
      while (await ctx.runMutation(internal.docStore.clearChunks, { fileId, doc, from: gen, booked }));
      let chunks = 0;
      for (let offset = 0; offset < stored.byteLength || chunks === 0; offset += SNAPSHOT_CHUNK_BYTES) {
        const data = stored.slice(offset, offset + SNAPSHOT_CHUNK_BYTES);
        await ctx.runMutation(internal.docStore.writeChunk, {
          fileId,
          doc,
          gen,
          seq: chunks,
          data: data.buffer as ArrayBuffer,
          booked,
        });
        chunks += 1;
      }
      await ctx.runMutation(internal.docStore.commitCompaction, {
        fileId,
        doc,
        gen,
        chunks,
        bytes: state.byteLength,
        upTo: loaded.newest,
        folded: loaded.updates,
        ...(loaded.updates <= FOLDED_KEPT ? { foldedRows: loaded.folded } : {}),
        packed: true,
        booked,
        foldedBytes: loaded.updateBytes,
      });
    } catch (error) {
      // One only being packed keeps its booking, so a doc that can't be is tried again minutes later, not every sweep.
      if (!pack) await ctx.runMutation(internal.docStore.releaseCompaction, { fileId, doc, booked });
      throw error;
    }
    return null;
  },
});

/** Every index row the file has on a page. */

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/**
 * Saves a version: each page's snapshot (stored once per content, so unchanged pages cost nothing) and a manifest,
 * recorded in Convex's versions table. An autosave of exactly what the last version holds is skipped. Returns the
 * version, or null when skipped.
 */
export const saveVersion = internalAction({
  args: {
    fileId: v.id("files"),
    editors: v.array(v.object({ userId: v.string(), edits: v.number() })),
    name: v.union(v.null(), v.string()),
    namedBy: v.union(v.null(), v.string()),
  },
  returns: v.union(v.null(), v.object({ versionId: v.id("versions"), key: v.string(), createdAt: v.number() })),
  handler: (ctx, args): Promise<SavedVersion | null> => saveVersionNow(ctx, args),
});

export type SavedVersion = { versionId: Id<"versions">; key: string; createdAt: number };

/** saveVersion's work, for other Node actions (naming a version, "Before restore", docOps.ts). */
export async function saveVersionNow(
  ctx: ActionCtx,
  {
    fileId,
    editors,
    name,
    namedBy,
  }: {
    fileId: Id<"files">;
    editors: { userId: string; edits: number }[];
    name: string | null;
    namedBy: string | null;
  },
): Promise<SavedVersion | null> {
  const blobs = blobStore(ctx);
  const shell = await loadDoc(ctx, fileId, SHELL);
  const shellDoc = new ShellDoc(shell.ydoc);
  const { manifest, bytes } = await buildManifest(toShellSnapshot(shellDoc), async (pageId) => {
    const page = openPage(shell, await loadDoc(ctx, fileId, pageId));
    try {
      return await savePageVersion(fileId, toPageSnapshot(page, pageId), {
        lastKey: null,
        exists: (key) => blobs.exists(key),
        put: (key, body) => blobs.put(key, body, { contentType: "application/json" }),
      });
    } finally {
      page.dispose();
    }
  });
  const body = new TextEncoder().encode(JSON.stringify(manifest));
  const hash = await manifestHash(body);
  const last: string | null = await ctx.runQuery(internal.versionState.lastHash, { fileId });
  if (!name && hash === last) return null;
  const createdAt = Date.now();
  const key = `snapshots/${fileId}/${createdAt}-${randomHex(8)}.json`;
  await blobs.put(key, body, { contentType: "application/json", meta: { format: MANIFEST_FORMAT } });
  const versionId: Id<"versions"> | null = await ctx.runMutation(internal.versions.record, {
    fileId,
    key,
    createdAt,
    editors,
    name,
    namedBy,
    bytes: body.byteLength + bytes,
  });
  if (!versionId) {
    await blobs.delete(key);
    return null;
  }
  await ctx.runMutation(internal.versionState.setLastHash, { fileId, hash });
  return { versionId, key, createdAt };
}

export { openPage, publishLoaded };

/**
 * Publishes a page into its shell: token renames the page owes are applied to it, its meta (frames, fonts, usage)
 * and mains go into the shell doc, which every open browser has, and its nodes' index rows are brought in line,
 * writing only rows that changed. A page the shell no longer lists is left alone.
 */
export const publish = internalAction({
  args: { fileId: v.id("files"), pageId: v.string() },
  returns: v.object({ published: v.boolean(), indexWrites: v.number() }),
  handler: async (ctx, { fileId, pageId }) => {
    const shell = await loadDoc(ctx, fileId, SHELL);
    if (!new ShellDoc(shell.ydoc).pages().some((page) => page.id === pageId))
      return { published: false, indexWrites: 0 };
    return publishLoaded(ctx, fileId, shell, await loadDoc(ctx, fileId, pageId));
  },
});
