import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { r2, r2Configured } from "./lib/r2";

// Uploads from the browser, made safe to finish (uploadsNode.ts). Handing out a target records a pending upload bound
// to who asked and for what (a file's asset or thumbnail, a team's font), with an expiry. Finishing authenticates
// first, then claims that one upload: once, so its bytes can't be recorded twice or under another file, and a retry
// gets the same answer. Only the claimed upload's own staging object or storage blob is ever deleted on refusal.
//
// R2 uploads land under a staging key the browser can write to for a while; the server copies the checked bytes
// under the serving key, which nobody else can write, so a reused upload URL can't change what is served.

export const UPLOAD_TTL_MS = 30 * 60_000;
/** A claim nobody finished within this long (the finishing action failed or was cut off) can be taken again. */
export const CLAIM_LEASE_MS = 5 * 60_000;

const kind = v.union(v.literal("asset"), v.literal("thumbnail"), v.literal("font"));
export type UploadKind = typeof kind.type;

const randomToken = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Records a pending upload and returns where the browser sends the bytes. */
export async function createUpload(
  ctx: MutationCtx,
  args: { kind: UploadKind; fileId?: Id<"files">; teamId?: Id<"teams">; by: string },
): Promise<{ uploadId: Id<"pendingUploads">; url: string; method: "POST" | "PUT" }> {
  const expiresAt = Date.now() + UPLOAD_TTL_MS;
  if (r2Configured()) {
    const stagingKey = `staging/${randomToken()}`;
    const uploadId = await ctx.db.insert("pendingUploads", { ...args, backend: "r2", stagingKey, expiresAt });
    const { url } = await r2().generateUploadUrl(stagingKey);
    return { uploadId, url, method: "PUT" };
  }
  const uploadId = await ctx.db.insert("pendingUploads", { ...args, backend: "convex", expiresAt });
  return { uploadId, url: await ctx.storage.generateUploadUrl(), method: "POST" };
}

const refuse = (message: string, code = "invalid"): never => {
  throw new ConvexError({ code, message });
};

const result = v.object({ key: v.string(), url: v.string(), fontId: v.optional(v.id("fonts")) });

/**
 * Claims a pending upload for the caller who started it, for the same file or team and kind. A finished one returns
 * its result; one being finished, expired, or someone else's is refused. A Convex storage blob is bound here, once,
 * and only if nothing else (a recorded blob, another upload) has it.
 */
export const claim = internalMutation({
  args: {
    uploadId: v.id("pendingUploads"),
    by: v.string(),
    kind,
    fileId: v.optional(v.id("files")),
    teamId: v.optional(v.id("teams")),
    storageId: v.optional(v.id("_storage")),
  },
  returns: v.union(
    v.object({ done: result }),
    v.object({
      backend: v.union(v.literal("convex"), v.literal("r2")),
      stagingKey: v.optional(v.string()),
      storageId: v.optional(v.id("_storage")),
      /** The key an interrupted finish recorded the bytes under: the finish resumes after storing. */
      recoveredKey: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.uploadId);
    const mine =
      row && row.by === args.by && row.kind === args.kind && row.fileId === args.fileId && row.teamId === args.teamId;
    if (!row || !mine) return refuse("That upload isn't yours to finish.", "not_allowed");
    if (row.result) return { done: row.result };
    const now = Date.now();
    if (row.claimedAt && now - row.claimedAt < CLAIM_LEASE_MS) return refuse("That upload is already being finished.");
    if (row.expiresAt < now && !row.claimedAt) return refuse("That upload took too long. Try again.");
    if (row.backend === "convex" && row.claimedAt && row.storageId) {
      // A finish that was cut off: if it recorded the bytes, that is the result; otherwise take the claim again.
      if (args.storageId !== row.storageId) return refuse("That upload isn't yours to finish.", "not_allowed");
      const recorded = await ctx.db
        .query("blobs")
        .withIndex("by_storage", (q) => q.eq("storageId", row.storageId))
        .first();
      await ctx.db.patch(row._id, { claimedAt: now });
      // Its bytes were recorded already: the finish carries on from there (a thumbnail set, a font registered).
      if (recorded) return { backend: "convex" as const, storageId: row.storageId, recoveredKey: recorded.key };
      return { backend: "convex" as const, storageId: row.storageId };
    }
    if (row.backend === "convex") {
      if (!args.storageId) return refuse("Nothing was uploaded.");
      const taken =
        (await ctx.db
          .query("blobs")
          .withIndex("by_storage", (q) => q.eq("storageId", args.storageId))
          .first()) ??
        (await ctx.db
          .query("pendingUploads")
          .withIndex("by_storage", (q) => q.eq("storageId", args.storageId))
          .first());
      if (taken) return refuse("That upload was already used.");
      await ctx.db.patch(row._id, { storageId: args.storageId, claimedAt: Date.now() });
      return { backend: "convex" as const, storageId: args.storageId };
    }
    await ctx.db.patch(row._id, { claimedAt: Date.now() });
    return { backend: "r2" as const, ...(row.stagingKey ? { stagingKey: row.stagingKey } : {}) };
  },
});

/** Records what a claimed upload became, so finishing it again returns the same. */
export const complete = internalMutation({
  args: { uploadId: v.id("pendingUploads"), result },
  returns: v.null(),
  handler: async (ctx, { uploadId, result }) => {
    const row = await ctx.db.get(uploadId);
    if (row) await ctx.db.patch(uploadId, { result, expiresAt: Date.now() + UPLOAD_TTL_MS });
    return null;
  },
});

/** Deletes a refused upload's own bytes (its staging object or its bound storage blob) and the record. */
async function abandonRow(ctx: MutationCtx, uploadId: Id<"pendingUploads">) {
  const row = await ctx.db.get(uploadId);
  if (!row || row.result) return;
  if (row.storageId) {
    // Only if no recorded blob took it meanwhile.
    const recorded = await ctx.db
      .query("blobs")
      .withIndex("by_storage", (q) => q.eq("storageId", row.storageId))
      .first();
    if (!recorded) await ctx.storage.delete(row.storageId).catch(() => {});
  }
  if (row.stagingKey && r2Configured()) await r2().deleteObject(ctx, row.stagingKey);
  await ctx.db.delete(uploadId);
}

export const abandon = internalMutation({
  args: { uploadId: v.id("pendingUploads") },
  returns: v.null(),
  handler: async (ctx, { uploadId }) => {
    await abandonRow(ctx, uploadId);
    return null;
  },
});

/** Clears expired uploads: unfinished ones lose their bytes, finished ones just their record (crons.ts). */
export const expire = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const old = await ctx.db
      .query("pendingUploads")
      .withIndex("by_expiry", (q) => q.lt("expiresAt", Date.now()))
      .take(100);
    for (const row of old) {
      // A staged R2 upload is kept while R2 isn't configured: its row is the only record of the staging key.
      if (row.stagingKey && !r2Configured()) continue;
      // One being finished right now is left to finish.
      if (!row.result && row.claimedAt && Date.now() - row.claimedAt < CLAIM_LEASE_MS) continue;
      if (!row.result) {
        await abandonRow(ctx, row._id);
        continue;
      }
      // A finished upload's staging key could have been written again with its old URL: clear it too.
      if (row.stagingKey && r2Configured()) await r2().deleteObject(ctx, row.stagingKey);
      await ctx.db.delete(row._id);
    }
    return null;
  },
});
