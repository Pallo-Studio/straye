import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { deleteFileComments } from "./comments";
import { callGateway } from "./lib/gateway";
import { deleteFileLibrary } from "./libraries";
import { deleteFileHistory } from "./versions";

// Permanently deleting a file removes everything it owns. Convex rows go in the same mutation: favorites, Recents
// entries, where people were looking in it (MCP focus), versions, comment threads, comments and reads, and the file
// row with its share slug. What lives on Cloudflare (R2 objects under assets/, thumbnails/, exports/ and
// libraries/<fileId>/) goes through the Worker's
// /api/internal/files/purge, from an action with retries. Each purge is recorded in `purges`.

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

/** A deleted team's uploaded fonts live in R2 under fonts/<teamId>/; the Worker deletes them the same way. */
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
    const result =
      purge.kind === "teamFonts"
        ? await callGateway("/api/internal/teams/purge-fonts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ teamId: purge.fileId }),
          })
        : await callGateway("/api/internal/files/purge", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fileId: purge.fileId }),
          });
    if (result.kind === "ok") {
      const body = (await result.response.json().catch(() => ({}))) as { objects?: number; room?: boolean };
      await ctx.runMutation(internal.purge.finish, {
        purgeId,
        status: "done",
        removed: { objects: body.objects ?? 0, room: body.room ?? false },
      });
      return null;
    }
    if (result.kind === "misconfigured") {
      // Nothing to retry against yet: `replay` runs these once the gateway is reachable.
      console.warn(`[purge] file ${purge.fileId} waits: ${result.reason}`);
      await ctx.runMutation(internal.purge.finish, { purgeId, status: "waiting", error: result.reason });
      return null;
    }
    const attempts = purge.attempts + 1;
    const giveUp = result.kind === "fatal" || attempts >= MAX_ATTEMPTS;
    console.error(`[purge] file ${purge.fileId} attempt ${attempts} failed: ${result.reason}`);
    await ctx.runMutation(internal.purge.finish, {
      purgeId,
      status: giveUp ? "failed" : "pending",
      error: result.reason,
      attempts,
    });
    if (!giveUp)
      await ctx.scheduler.runAfter(Math.min(3_600_000, 5_000 * 2 ** attempts), internal.purge.run, { purgeId });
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

/** Runs every purge that hasn't finished, for when the gateway was unreachable: `bunx convex run purge:replay`. */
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
