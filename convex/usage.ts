import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalQuery, type MutationCtx } from "./_generated/server";

// Write volume, watched. Pallo Canvas once spent $68 in a day on storage writes nobody noticed until the bill, so
// Straye counts what live sync writes each hour (doc updates appended, their bytes, and index rows the publish job
// writes) and raises an alarm the first time an hour passes a limit: an error in the deployment's logs, and a post
// to ALERT_WEBHOOK_URL (Discord or Slack style JSON) when that is set. Limits come from the environment so a
// deployment can tune them without a release.

const HOUR = 60 * 60_000;
const DEFAULT_LIMITS = { updates: 300_000, bytes: 2_000_000_000, indexWrites: 300_000 };

function limits() {
  const read = (name: string, fallback: number) => {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return {
    updates: read("ALERT_UPDATES_PER_HOUR", DEFAULT_LIMITS.updates),
    bytes: read("ALERT_UPDATE_BYTES_PER_HOUR", DEFAULT_LIMITS.bytes),
    indexWrites: read("ALERT_INDEX_WRITES_PER_HOUR", DEFAULT_LIMITS.indexWrites),
  };
}

/** Adds to this hour's counts and starts the alarm the first time a limit is passed. */
export async function countUsage(
  ctx: MutationCtx,
  add: { updates?: number; bytes?: number; indexWrites?: number },
): Promise<void> {
  if (!add.updates && !add.bytes && !add.indexWrites) return;
  const hour = Math.floor(Date.now() / HOUR) * HOUR;
  const row = await ctx.db
    .query("usageHours")
    .withIndex("by_hour", (q) => q.eq("hour", hour))
    .unique();
  const next = {
    updates: (row?.updates ?? 0) + (add.updates ?? 0),
    bytes: (row?.bytes ?? 0) + (add.bytes ?? 0),
    indexWrites: (row?.indexWrites ?? 0) + (add.indexWrites ?? 0),
  };
  const limit = limits();
  const over = (Object.keys(limit) as (keyof typeof limit)[]).filter((key) => next[key] > limit[key]);
  const alert = over.length > 0 && !row?.alerted;
  if (row) await ctx.db.patch(row._id, { ...next, ...(alert ? { alerted: true } : {}) });
  else await ctx.db.insert("usageHours", { hour, ...next, ...(alert ? { alerted: true } : {}) });
  if (alert) {
    const text = `Straye live sync is over its hourly limit (${over.join(", ")}): ${next.updates} updates, ${Math.round(
      next.bytes / 1e6,
    )} MB, ${next.indexWrites} index writes this hour.`;
    console.error(`[usage] ${text}`);
    await ctx.scheduler.runAfter(0, internal.usage.notify, { text });
  }
}

/** Posts an alarm to ALERT_WEBHOOK_URL, when the deployment has one. */
export const notify = internalAction({
  args: { text: v.string() },
  returns: v.null(),
  handler: async (_ctx, { text }) => {
    const url = process.env.ALERT_WEBHOOK_URL?.trim();
    if (!url) return null;
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text, text }),
    });
    if (!response.ok) console.error(`[usage] the alert webhook answered ${response.status}`);
    return null;
  },
});

/** The last day of hourly counts, newest first (for a dashboard, or `bunx convex run usage:recent`). */
export const recent = internalQuery({
  args: {},
  returns: v.array(
    v.object({
      hour: v.number(),
      updates: v.number(),
      bytes: v.number(),
      indexWrites: v.number(),
      alerted: v.boolean(),
    }),
  ),
  handler: async (ctx) => {
    const rows = await ctx.db.query("usageHours").withIndex("by_hour").order("desc").take(24);
    return rows.map((row) => ({
      hour: row.hour,
      updates: row.updates,
      bytes: row.bytes,
      indexWrites: row.indexWrites,
      alerted: row.alerted ?? false,
    }));
  },
});
