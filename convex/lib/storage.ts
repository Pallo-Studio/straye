import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { billedTeam, PLAN_LIMITS, planOf, seatsOf } from "./plans";

// Storage against the plan (lib/plans.ts storageBytesPerSeat, pooled across a workspace's editor seats): the bytes
// of what people and agents upload (assets/<fileId>/) and team fonts (fonts/<teamId>/), counted for the workspace
// that pays (an agency, for its clients). Everything else the service keeps for a file (its docs, versions,
// thumbnails, exports) isn't counted. Every blob is recorded and deleted in blobs.ts, which keeps the count.

const COUNTED = new Set(["assets", "fonts"]);

/** The paying workspace a stored key counts against, or null for keys that don't count. */
export async function chargeFor(ctx: QueryCtx, key: string): Promise<Id<"teams"> | null> {
  const [kind, owner] = key.split("/");
  if (!kind || !owner || !COUNTED.has(kind)) return null;
  let teamId: Id<"teams"> | null = null;
  if (kind === "assets") {
    const fileId = ctx.db.normalizeId("files", owner);
    teamId = fileId ? ((await ctx.db.get(fileId))?.teamId ?? null) : null;
  } else {
    teamId = ctx.db.normalizeId("teams", owner);
  }
  const team = teamId ? await ctx.db.get(teamId) : null;
  return team ? (await billedTeam(ctx, team))._id : null;
}

export async function addUsage(ctx: MutationCtx, teamId: Id<"teams">, delta: number): Promise<void> {
  if (!delta) return;
  const row = await ctx.db
    .query("storageUsage")
    .withIndex("by_team", (q) => q.eq("teamId", teamId))
    .unique();
  if (row) await ctx.db.patch(row._id, { bytes: Math.max(0, row.bytes + delta) });
  else if (delta > 0) await ctx.db.insert("storageUsage", { teamId, bytes: delta });
}

export type StorageRoom = { used: number; limit: number };

/** What a paying workspace keeps and may keep (limit Infinity where billing is off). */
export async function storageOf(ctx: QueryCtx, teamId: Id<"teams">): Promise<StorageRoom> {
  const team = await ctx.db.get(teamId);
  const row = await ctx.db
    .query("storageUsage")
    .withIndex("by_team", (q) => q.eq("teamId", teamId))
    .unique();
  const plan = team ? planOf(team) : "unlimited";
  const limit = team ? PLAN_LIMITS[plan].storageBytesPerSeat * seatsOf(team) : Number.POSITIVE_INFINITY;
  // Room held for copies still being made counts as used until it is drawn down or released.
  const now = Date.now();
  let held = 0;
  const holds = ctx.db.query("storageHolds").withIndex("by_team", (q) => q.eq("teamId", teamId));
  for await (const hold of holds) if (hold.expiresAt > now) held += hold.bytes;
  return { used: (row?.bytes ?? 0) + held, limit };
}

const GB = 1024 ** 3;

export function formatBytes(bytes: number): string {
  if (bytes >= GB) return `${Number((bytes / GB).toFixed(1))} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
}

/** How long room held for a copy lasts if the copy never finishes (a crashed action). */
export const HOLD_MS = 60 * 60_000;

/** Bytes of uploads a file keeps (assets/<fileId>/): what a copy of it copies, at most. */
async function uploadBytes(ctx: QueryCtx, fileId: Id<"files">): Promise<number> {
  const prefix = `assets/${fileId}/`;
  let bytes = 0;
  const rows = ctx.db.query("blobs").withIndex("by_key", (q) => q.gte("key", prefix).lt("key", `${prefix}\uffff`));
  for await (const row of rows) bytes += row.size;
  return bytes;
}

/**
 * Holds room for copies just made in `team` (each owns copies of its original's images, docClone.ts), in the same
 * transaction that made them: refused when they don't fit, which undoes the copies. Holds count as used until each
 * copy's images are recorded against it and the copy releases what's left (blobs.releaseHold).
 */
export async function holdRoomForCopies(
  ctx: MutationCtx,
  copies: { id: Id<"files">; from: Id<"files"> }[],
  team: Doc<"teams">,
): Promise<void> {
  const billed = await billedTeam(ctx, team);
  const room = await storageOf(ctx, billed._id);
  if (!Number.isFinite(room.limit)) return;
  const sizes = await Promise.all(copies.map((copy) => uploadBytes(ctx, copy.from)));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (!total) return;
  if (room.used + total > room.limit) storageFull(room, planOf(billed));
  const expiresAt = Date.now() + HOLD_MS;
  for (const [index, copy] of copies.entries()) {
    const bytes = sizes[index] ?? 0;
    if (bytes) await ctx.db.insert("storageHolds", { teamId: billed._id, fileId: copy.id, bytes, expiresAt });
  }
}

/**
 * Takes `bytes` recorded for a copy off its hold, as far as it goes, and answers how many it covered: those are
 * counted as used now. Anything past the hold (images the original gained after the copy was made) isn't held.
 */
export async function drawHold(ctx: MutationCtx, fileId: Id<"files">, bytes: number): Promise<number> {
  const hold = await ctx.db
    .query("storageHolds")
    .withIndex("by_file", (q) => q.eq("fileId", fileId))
    .first();
  if (!hold || hold.expiresAt <= Date.now()) return 0;
  const covered = Math.min(bytes, hold.bytes);
  await ctx.db.patch(hold._id, { bytes: hold.bytes - covered });
  return covered;
}

/** The refusal for an upload that won't fit, with the way forward. */
export function storageFull(room: StorageRoom, plan: string): never {
  throw new ConvexError({
    code: "quota",
    message:
      plan === "free"
        ? `This workspace has used its ${formatBytes(room.limit)} of storage. Delete uploads you don't need, or upgrade to Pro for 50 GB per editor.`
        : `This workspace has used its ${formatBytes(room.limit)} of storage. Add editor seats for more, or delete uploads you don't need.`,
  });
}
