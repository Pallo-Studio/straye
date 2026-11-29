import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { assetUrlFor } from "./lib/assets";
import { planOf } from "./lib/plans";
import { r2, r2Configured } from "./lib/r2";
import { addUsage, chargeFor, drawHold, storageFull, storageOf } from "./lib/storage";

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
    /**
     * A copy of a file whose images this is: its room was held when the copy was made (lib/storage.ts
     * holdRoomForCopies), so it draws the hold down, and only what the hold doesn't cover is checked.
     */
    hold: v.optional(v.id("files")),
  },
  returns: v.boolean(),
  handler: async (ctx, { hold, ...args }) => {
    const existing = await ctx.db
      .query("blobs")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .unique();
    if (existing) {
      if (args.storageId && args.storageId !== existing.storageId) await ctx.storage.delete(args.storageId);
      return false;
    }
    const chargedTo = await chargeFor(ctx, args.key);
    // Checked and charged in one transaction, so uploads finishing at once can't all fit into the same room. The
    // caller deletes the bytes it stored when this refuses (lib/blobStore.ts put).
    if (chargedTo) {
      // A copy's image is covered by the room held for it; what the hold doesn't cover is checked like any upload.
      const covered = hold ? await drawHold(ctx, hold, args.size) : 0;
      const room = await storageOf(ctx, chargedTo);
      if (covered < args.size && room.used + args.size > room.limit) {
        const team = await ctx.db.get(chargedTo);
        storageFull(room, team ? planOf(team) : "free");
      }
    }
    await ctx.db.insert("blobs", { ...args, ...(chargedTo ? { chargedTo } : {}) });
    if (chargedTo) await addUsage(ctx, chargedTo, args.size);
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
  if (row.chargedTo) await addUsage(ctx, row.chargedTo, -row.size);
}

/** Releases the room still held for a copy once its images are copied (docClone.ts), or it failed. */
export const releaseHold = internalMutation({
  args: { fileId: v.id("files") },
  returns: v.null(),
  handler: async (ctx, { fileId }) => {
    const holds = await ctx.db
      .query("storageHolds")
      .withIndex("by_file", (q) => q.eq("fileId", fileId))
      .collect();
    for (const hold of holds) await ctx.db.delete(hold._id);
    return null;
  },
});

/**
 * Deployment backfill for blobs stored before storage was counted: charges each upload and team font to its paying
 * workspace (lib/storage.ts). Run it from the start until done (`bunx convex run blobs:backfillStorage`, passing back
 * the cursor); a blob already charged is skipped, so running it again changes nothing.
 */
export const backfillStorage = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.object({ cursor: v.string(), done: v.boolean(), charged: v.number() }),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("blobs").paginate({ cursor: cursor ?? null, numItems: 200 });
    let charged = 0;
    for (const row of page.page) {
      if (row.chargedTo) continue;
      const chargedTo = await chargeFor(ctx, row.key);
      if (!chargedTo) continue;
      await ctx.db.patch(row._id, { chargedTo });
      await addUsage(ctx, chargedTo, row.size);
      charged++;
    }
    return { cursor: page.continueCursor, done: page.isDone, charged };
  },
});

/**
 * Refuses keeping `bytes` more under `key` when the workspace it counts against has no room for them (lib/storage.ts).
 * Uploads and agents' images ask before they keep anything. Two at once may both fit and go a little over.
 */
export const requireRoom = internalQuery({
  args: { key: v.string(), bytes: v.number() },
  returns: v.null(),
  handler: async (ctx, { key, bytes }) => {
    const teamId = await chargeFor(ctx, key);
    if (!teamId) return null;
    const room = await storageOf(ctx, teamId);
    if (room.used + bytes > room.limit) {
      const team = await ctx.db.get(teamId);
      storageFull(room, team ? planOf(team) : "free");
    }
    return null;
  },
});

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
