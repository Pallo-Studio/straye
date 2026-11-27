import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";

// Stored blobs by key (versions, page snapshots), behind one interface (lib/blobStore.ts). Self-hosted Straye keeps
// them in Convex file storage, recorded here by key; hosted Straye adds R2 behind the same interface.

export const find = internalQuery({
  args: { key: v.string() },
  returns: v.union(
    v.null(),
    v.object({ storageId: v.id("_storage"), size: v.number(), meta: v.record(v.string(), v.string()) }),
  ),
  handler: async (ctx, { key }) => {
    const row = await ctx.db
      .query("blobs")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    return row ? { storageId: row.storageId, size: row.size, meta: row.meta } : null;
  },
});

/** Records a stored blob under its key. A key written twice keeps its first blob (keys are content addressed). */
export const record = internalMutation({
  args: { key: v.string(), storageId: v.id("_storage"), size: v.number(), meta: v.record(v.string(), v.string()) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("blobs")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .unique();
    if (existing) {
      await ctx.storage.delete(args.storageId);
      return false;
    }
    await ctx.db.insert("blobs", args);
    return true;
  },
});

export const remove = internalMutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, { key }) => {
    const row = await ctx.db
      .query("blobs")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (!row) return null;
    await ctx.storage.delete(row.storageId);
    await ctx.db.delete(row._id);
    return null;
  },
});

/** Deletes every blob under a prefix, a batch at a time (a deleted file's versions). */
export const removePrefix = internalMutation({
  args: { prefix: v.string() },
  returns: v.number(),
  handler: async (ctx, { prefix }) => {
    const rows = await ctx.db
      .query("blobs")
      .withIndex("by_key", (q) => q.gte("key", prefix).lt("key", `${prefix}￿`))
      .take(100);
    for (const row of rows) {
      await ctx.storage.delete(row.storageId);
      await ctx.db.delete(row._id);
    }
    return rows.length;
  },
});
