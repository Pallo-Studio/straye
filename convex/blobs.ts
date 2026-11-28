import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assetUrlFor } from "./lib/assets";
import { r2, r2Configured } from "./lib/r2";

// Stored blobs by key, behind one interface (lib/blobStore.ts): versions and page snapshots, uploads, thumbnails,
// fonts, exports and library versions. The bytes live in Convex file storage or in R2 (`backend: "r2"`); either way
// the row here is how a key is found, listed by prefix and deleted.

const blobView = v.object({
  backend: v.union(v.literal("convex"), v.literal("r2")),
  storageId: v.union(v.null(), v.id("_storage")),
  size: v.number(),
  contentType: v.union(v.null(), v.string()),
  meta: v.record(v.string(), v.string()),
});

export const find = internalQuery({
  args: { key: v.string() },
  returns: v.union(v.null(), blobView),
  handler: async (ctx, { key }) => {
    const row = await ctx.db
      .query("blobs")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    return row
      ? {
          backend: row.backend ?? ("convex" as const),
          storageId: row.storageId ?? null,
          size: row.size,
          contentType: row.contentType ?? null,
          meta: row.meta,
        }
      : null;
  },
});

/** What Convex storage knows of an upload the browser just made: its size and the type it was sent with. */
export const storageInfo = internalQuery({
  args: { storageId: v.id("_storage") },
  returns: v.union(v.null(), v.object({ size: v.number(), contentType: v.union(v.null(), v.string()) })),
  handler: async (ctx, { storageId }) => {
    const row = await ctx.db.system.get(storageId);
    return row ? { size: row.size, contentType: row.contentType ?? null } : null;
  },
});

/**
 * Records a stored blob under its key. A key written twice keeps its first blob (keys are content addressed or
 * random), and the second copy is deleted.
 */
export const record = internalMutation({
  args: {
    key: v.string(),
    backend: v.optional(v.literal("r2")),
    storageId: v.optional(v.id("_storage")),
    size: v.number(),
    contentType: v.optional(v.string()),
    meta: v.record(v.string(), v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("blobs")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .unique();
    if (existing) {
      if (args.storageId && args.storageId !== existing.storageId) await ctx.storage.delete(args.storageId);
      return false;
    }
    await ctx.db.insert("blobs", args);
    return true;
  },
});

/** Deletes a stored blob from wherever it lives, and its row. For mutations; actions use blobStore().delete. */
export async function deleteBlobRow(ctx: MutationCtx, row: Doc<"blobs">) {
  if (row.backend === "r2") {
    // Without R2 config the object can't be reached: the row stays, so the delete can be retried once it is back.
    if (!r2Configured()) throw new Error(`${row.key} is in R2, which isn't configured on this deployment.`);
    await r2().deleteObject(ctx, row.key);
  } else if (row.storageId) {
    await ctx.storage.delete(row.storageId).catch(() => {});
  }
  await ctx.db.delete(row._id);
}

export async function deleteBlob(ctx: MutationCtx, key: string): Promise<boolean> {
  const row = await ctx.db
    .query("blobs")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
  if (!row) return false;
  await deleteBlobRow(ctx, row);
  return true;
}

export const remove = internalMutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, { key }) => {
    await deleteBlob(ctx, key);
    return null;
  },
});

/** Deletes every blob under a prefix, a batch at a time (a deleted file's versions, uploads, exports...). */
export const removePrefix = internalMutation({
  args: { prefix: v.string() },
  returns: v.number(),
  handler: async (ctx, { prefix }) => {
    const rows = await ctx.db
      .query("blobs")
      .withIndex("by_key", (q) => q.gte("key", prefix).lt("key", `${prefix}￿`))
      .take(100);
    for (const row of rows) await deleteBlobRow(ctx, row);
    return rows.length;
  },
});

/**
 * The URL a stored key is served at, by where its blob lives: the public asset origin only for R2 blobs (when one is
 * set), the Convex /assets route for everything else, which serves both backends.
 */
export async function servedUrl(ctx: QueryCtx, key: string): Promise<string> {
  const row = await ctx.db
    .query("blobs")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
  return assetUrlFor(key, row?.backend === "r2" ? "r2" : "convex");
}

export const urlOf = internalQuery({
  args: { key: v.string() },
  returns: v.string(),
  handler: (ctx, { key }) => servedUrl(ctx, key),
});
