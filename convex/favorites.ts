import { v } from "convex/values";
import { memberMutation, memberQuery } from "./lib/access";
import { requireFile } from "./lib/files";

/** The caller's favorites for the sidebar, oldest first, archived and deleted files left out. */
export const list = memberQuery({
  args: {},
  returns: v.array(v.object({ fileId: v.id("files"), name: v.string() })),
  handler: async (ctx) => {
    const favorites = await ctx.db
      .query("favorites")
      .withIndex("by_user", (q) => q.eq("userId", ctx.access.userId))
      .collect();
    const rows: { fileId: (typeof favorites)[number]["fileId"]; name: string }[] = [];
    for (const favorite of favorites) {
      const file = await ctx.db.get(favorite.fileId);
      if (file && file.teamId === ctx.access.team._id && file.archivedAt === undefined) {
        rows.push({ fileId: file._id, name: file.name });
      }
    }
    return rows;
  },
});

export const toggle = memberMutation({
  args: { fileId: v.id("files") },
  returns: v.boolean(),
  handler: async (ctx, { fileId }) => {
    await requireFile(ctx, ctx.access, fileId);
    const existing = await ctx.db
      .query("favorites")
      .withIndex("by_user_file", (q) => q.eq("userId", ctx.access.userId).eq("fileId", fileId))
      .first();
    if (existing) {
      await ctx.db.delete(existing._id);
      return false;
    }
    await ctx.db.insert("favorites", { userId: ctx.access.userId, fileId });
    return true;
  },
});
