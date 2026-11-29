import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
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
  return { used: row?.bytes ?? 0, limit };
}

const GB = 1024 ** 3;

export function formatBytes(bytes: number): string {
  if (bytes >= GB) return `${Number((bytes / GB).toFixed(1))} GB`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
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
