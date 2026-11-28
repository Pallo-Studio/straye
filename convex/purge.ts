import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { deleteFileComments } from "./comments";
import { deleteFileLibrary } from "./libraries";
import { deleteFileHistory } from "./versions";

// Permanently deleting a file removes everything it owns. Convex rows go in the same mutation: favorites, Recents
// entries, where people were looking in it (MCP focus), versions, comment threads, comments and reads, and the file
// row with its share slug. Its stored blobs (assets/, thumbnails/, exports/ and libraries/<fileId>/, in Convex
// storage or R2, whichever holds each) go from an action with retries, a batch at a time; a deleted team's fonts
// (fonts/<teamId>/) the same way. Each purge is recorded in `purges`.

const MAX_ATTEMPTS = 8;

/** Deletes a file and everything it owns. Every permanent delete goes through here. */
export async function deleteFileForGood(ctx: MutationCtx, file: Doc<"files">) {
  const favorites = await ctx.db
    .query("favorites")
    .withIndex("by_file", (q) => q.eq("fileId", file._id))
    .collect();
  for (const favorite of favorites) await ctx.db.delete(favorite._id);
  const opens = await ctx.db
    .query("opens")
    .withIndex("by_file", (q) => q.eq("fileId", file._id))
    .collect();
  for (const open of opens) await ctx.db.delete(open._id);
  // Nobody is looking at a file that is gone, so MCP tools stop defaulting to it.
  const focus = await ctx.db
    .query("editorFocus")
    .withIndex("by_file", (q) => q.eq("fileId", file._id))
    .collect();
  for (const row of focus) await ctx.db.delete(row._id);
  await deleteFileHistory(ctx, file._id);
  await deleteFileLibrary(ctx, file._id);
  await deleteFileComments(ctx, file._id);
  await ctx.db.delete(file._id);
  // Its docs, sync state and versions' blobs in Convex go too, a batch at a time.
  await ctx.scheduler.runAfter(0, internal.docStore.purgeFile, { fileId: file._id });
  await ctx.scheduler.runAfter(0, internal.purge.purgeBlobs, { prefix: `snapshots/${file._id}/` });
  const purgeId = await ctx.db.insert("purges", {
    fileId: file._id,
    status: "pending",
    attempts: 0,
  });
  await ctx.scheduler.runAfter(0, internal.purge.run, { purgeId });
}

/** Everything a file owns in blob storage, by prefix. Versions (snapshots/) go with its docs, in deleteFileForGood. */
export const FILE_PREFIXES = ["assets", "thumbnails", "exports", "libraries"] as const;

/** The blob prefixes a purge deletes. */
export function purgePrefixes(purge: { fileId: string; kind: "teamFonts" | null }): string[] {
  return purge.kind === "teamFonts"
    ? [`fonts/${purge.fileId}/`]
    : FILE_PREFIXES.map((prefix) => `${prefix}/${purge.fileId}/`);
}

/** A deleted team's uploaded fonts are blobs under fonts/<teamId>/, deleted the same way. */
export async function purgeTeamFonts(ctx: MutationCtx, teamId: string) {
  const purgeId = await ctx.db.insert("purges", { fileId: teamId, kind: "teamFonts", status: "pending", attempts: 0 });
  await ctx.scheduler.runAfter(0, internal.purge.run, { purgeId });
}

export const run = internalAction({
  args: { purgeId: v.id("purges") },
  returns: v.null(),
  handler: async (ctx, { purgeId }) => {
    const purge = await ctx.runQuery(internal.purge.read, { purgeId });
    if (!purge || purge.status === "done") return null;
    try {
      let objects = 0;
      for (const prefix of purgePrefixes(purge)) {
        for (;;) {
          const removed: number = await ctx.runMutation(internal.blobs.removePrefix, { prefix });
          objects += removed;
          if (removed < 100) break;
        }
      }
      await ctx.runMutation(internal.purge.finish, { purgeId, status: "done", removed: { objects, room: false } });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const attempts = purge.attempts + 1;
      const giveUp = attempts >= MAX_ATTEMPTS;
      console.error(`[purge] ${purge.fileId} attempt ${attempts} failed: ${reason}`);
      await ctx.runMutation(internal.purge.finish, {
        purgeId,
        status: giveUp ? "failed" : "pending",
        error: reason,
        attempts,
      });
      if (!giveUp)
        await ctx.scheduler.runAfter(Math.min(3_600_000, 5_000 * 2 ** attempts), internal.purge.run, { purgeId });
    }
    return null;
  },
});

export const read = internalQuery({
  args: { purgeId: v.id("purges") },
  returns: v.union(
    v.null(),
    v.object({
      fileId: v.string(),
      kind: v.union(v.null(), v.literal("teamFonts")),
      status: v.string(),
      attempts: v.number(),
    }),
  ),
  handler: async (ctx, { purgeId }) => {
    const purge = await ctx.db.get(purgeId);
    return purge
      ? {
          fileId: purge.fileId,
          kind: purge.kind ?? null,
          status: purge.status,
          attempts: purge.attempts,
        }
      : null;
  },
});

export const finish = internalMutation({
  args: {
    purgeId: v.id("purges"),
    status: v.union(v.literal("pending"), v.literal("done"), v.literal("waiting"), v.literal("failed")),
    error: v.optional(v.string()),
    attempts: v.optional(v.number()),
    removed: v.optional(v.object({ objects: v.number(), room: v.boolean() })),
  },
  returns: v.null(),
  handler: async (ctx, { purgeId, status, error, attempts, removed }) => {
    await ctx.db.patch(purgeId, {
      status,
      ...(error !== undefined ? { lastError: error.slice(0, 500) } : {}),
      ...(attempts !== undefined ? { attempts } : {}),
      ...(removed ? { removed, doneAt: Date.now(), lastError: undefined } : {}),
    });
    return null;
  },
});

/** Runs every purge that hasn't finished (one that gave up, say): `bunx convex run purge:replay`. */
export const replay = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const unfinished = [];
    for (const status of ["waiting", "failed", "pending"] as const) {
      unfinished.push(
        ...(await ctx.db
          .query("purges")
          .withIndex("by_status", (q) => q.eq("status", status))
          .collect()),
      );
    }
    for (const purge of unfinished) {
      await ctx.db.patch(purge._id, { status: "pending", attempts: 0 });
      await ctx.scheduler.runAfter(0, internal.purge.run, { purgeId: purge._id });
    }
    return unfinished.length;
  },
});

/** Deletes a deleted file's stored blobs (versions), a batch at a time. */
export const purgeBlobs = internalAction({
  args: { prefix: v.string() },
  returns: v.null(),
  handler: async (ctx, { prefix }) => {
    for (;;) {
      const removed: number = await ctx.runMutation(internal.blobs.removePrefix, { prefix });
      if (removed < 100) return null;
    }
  },
});
