import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalMutation, internalQuery } from "./_generated/server";
import { deleteBlob } from "./blobs";
import { accessForFile, publicFunction } from "./lib/access";
import { requireFile } from "./lib/files";
import { billedTeam, readOnly } from "./lib/plans";
import { ROOM_TOKEN_TTL_MS, type RoomClaims, type RoomRole, signRoomToken } from "./lib/roomToken";
import { thumbnailOutdated } from "./lib/thumbnails";

const role = v.union(v.literal("admin"), v.literal("editor"), v.literal("viewer"));

/**
 * A short-lived pass into a file's sync room (see lib/roomToken.ts). The role in it decides what the room accepts:
 * viewers read, editors and admins write. Asked for again on every reconnect, so a role change or removal from the
 * team applies by the next connection at the latest.
 */
export const token = publicFunction(
  action({
    args: { fileId: v.id("files") },
    returns: v.object({ token: v.string(), role, expiresAt: v.number() }),
    // Annotated: the handler calls a query in this same module, which TypeScript cannot infer through.
    handler: async (ctx, { fileId }): Promise<{ token: string; role: RoomRole; expiresAt: number }> => {
      const claims: Omit<RoomClaims, "exp"> = await ctx.runQuery(internal.rooms.claims, {
        fileId,
      });
      const secret = process.env.ROOM_TOKEN_SECRET?.trim();
      if (!secret)
        throw new ConvexError({ code: "misconfigured", message: "Live sync isn't set up on this deployment." });
      const expiresAt = Date.now() + ROOM_TOKEN_TTL_MS;
      return {
        token: await signRoomToken({ ...claims, exp: expiresAt }, secret),
        role: claims.role,
        expiresAt,
      };
    },
  }),
);

/** Runs with the action's identity: the membership and file checks happen here. */
export const claims = internalQuery({
  args: { fileId: v.id("files") },
  returns: v.object({ fileId: v.string(), userId: v.string(), name: v.string(), role }),
  handler: async (ctx, { fileId }) => {
    // The pass follows the person's membership of the file's own workspace, not the one they are working in: a
    // link to a file in another of their workspaces opens at once, and Copy to organisation can read one workspace
    // and write another. Paused workspaces and guest grants still apply (lib/access.ts, lib/files.ts).
    const access = await accessForFile(ctx, fileId);
    const file = await requireFile(ctx, access, fileId);
    return {
      fileId: file._id,
      userId: access.userId,
      name: access.member.name,
      // The room knows viewers and editors; a guest is a viewer there (lib/roomToken.ts RoomRole). In a workspace
      // that is read only for an unpaid bill, everyone is (lib/plans.ts).
      role:
        access.member.role === "guest" || readOnly(await billedTeam(ctx, access.team)) ? "viewer" : access.member.role,
    };
  },
});

/** The room saw edits: Recents sort by them and the file says who touched it last. */
export const recordEdit = internalMutation({
  args: { fileId: v.string(), userId: v.string(), at: v.number() },
  returns: v.null(),
  handler: async (ctx, { fileId, userId, at }) => {
    const id = ctx.db.normalizeId("files", fileId);
    const file = id ? await ctx.db.get(id) : null;
    if (!file) return null;
    // Never in the future, never backwards.
    const when = Math.max(Math.min(at, Date.now()), file.lastEditedAt);
    if (when === file.lastEditedAt && file.lastEditedBy === userId) return null;
    await ctx.db.patch(file._id, { lastEditedAt: when, lastEditedBy: userId });
    return null;
  },
});

/**
 * Points the file at a new thumbnail (stored by assets.finishUpload) and deletes the picture it replaces. Hands back
 * the key it freed, if any.
 */
export const setThumbnail = internalMutation({
  args: { fileId: v.string(), key: v.string(), format: v.optional(v.number()) },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { fileId, key, format }) => {
    const id = ctx.db.normalizeId("files", fileId);
    const file = id ? await ctx.db.get(id) : null;
    // The file is gone: the new picture has nothing to belong to.
    if (!file) {
      await deleteBlob(ctx, key);
      return key;
    }
    const previous = file.thumbnailKey ?? null;
    await ctx.db.patch(file._id, { thumbnailKey: key, thumbnailAt: Date.now(), thumbnailFormat: format ?? 1 });
    if (!previous || previous === key) return null;
    // A duplicated file shares its original's thumbnail until it gets its own, so only free a key no one else has.
    const sharing = await ctx.db
      .query("files")
      .withIndex("by_thumbnail", (q) => q.eq("thumbnailKey", previous))
      .first();
    if (sharing) return null;
    await deleteBlob(ctx, previous);
    return previous;
  },
});

/** A file's card picture key, for a copy taking its own (docClone.ts). */
export const thumbnailKeyOf = internalQuery({
  args: { fileId: v.id("files") },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { fileId }) => (await ctx.db.get(fileId))?.thumbnailKey ?? null,
});

/**
 * A copy swaps the picture it shares with its original for its own copy of it (`key`), or drops it when the
 * original's is gone (`key` null), keeping when it was drawn. Only while it still shows the shared one: a picture
 * drawn since wins. Answers whether the copy took `key`.
 */
export const adoptThumbnail = internalMutation({
  args: { fileId: v.id("files"), shared: v.string(), key: v.union(v.null(), v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { fileId, shared, key }) => {
    const file = await ctx.db.get(fileId);
    if (!file || file.thumbnailKey !== shared) return false;
    await ctx.db.patch(fileId, { thumbnailKey: key ?? undefined });
    return key !== null;
  },
});

// ---- Stale thumbnails: cards with no picture, one older than the last edit, or one in an older format ----

/**
 * Files whose card has no picture, one older than their last edit, or one in an older format (lib/thumbnails.ts).
 * Archived files and Scratchpads too.
 */
export const staleThumbnails = internalQuery({
  args: { fileIds: v.optional(v.array(v.string())) },
  returns: v.array(v.string()),
  handler: async (ctx, { fileIds }) => {
    const files = fileIds
      ? await Promise.all(
          fileIds.map(async (fileId) => {
            const id = ctx.db.normalizeId("files", fileId);
            return id ? await ctx.db.get(id) : null;
          }),
        )
      : await ctx.db.query("files").collect();
    return files
      .filter(
        (file) =>
          file &&
          thumbnailOutdated({
            hasThumbnail: !!file.thumbnailKey,
            thumbnailAt: file.thumbnailAt ?? 0,
            thumbnailFormat: file.thumbnailFormat,
            lastEditedAt: file.lastEditedAt,
          }),
      )
      .map((file) => file?._id as string);
  },
});
