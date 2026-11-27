import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";

// The hash of a file's last version manifest (docWork.ts saveVersion), so an autosave of an unchanged file is skipped.

export const lastHash = internalQuery({
  args: { fileId: v.id("files") },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { fileId }) => {
    const row = await ctx.db
      .query("fileActivity")
      .withIndex("by_file", (q) => q.eq("fileId", fileId))
      .unique();
    return row?.lastManifestHash ?? null;
  },
});

export const setLastHash = internalMutation({
  args: { fileId: v.id("files"), hash: v.string() },
  returns: v.null(),
  handler: async (ctx, { fileId, hash }) => {
    const row = await ctx.db
      .query("fileActivity")
      .withIndex("by_file", (q) => q.eq("fileId", fileId))
      .unique();
    if (row) await ctx.db.patch(row._id, { lastManifestHash: hash });
    else await ctx.db.insert("fileActivity", { fileId, editors: {}, lastManifestHash: hash });
    return null;
  },
});
