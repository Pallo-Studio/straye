import { v } from "convex/values";
import type { MutationCtx } from "./_generated/server";
import { memberMutation, memberQuery } from "./lib/access";

// The icon library's recent and favourite icons, per person, so they follow them from file to file and browser to
// browser. Icons are "<set>:<name>" keys; nothing here knows the sets, the editor checks them against its data.

export const RECENT_LIMIT = 24;
export const FAVORITE_LIMIT = 200;

const ICON_KEY = /^(lucide|hugeicons):[a-z0-9-]{1,80}$/;

const prefs = v.object({ recents: v.array(v.string()), favorites: v.array(v.string()) });

/** Newest first, each once, at most `limit`. */
export function remember(list: string[], key: string, limit: number): string[] {
  return [key, ...list.filter((item) => item !== key)].slice(0, limit);
}

async function row(ctx: MutationCtx, userId: string) {
  return ctx.db
    .query("iconPreferences")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
}

export const preferences = memberQuery({
  args: {},
  returns: prefs,
  handler: async (ctx) => {
    const found = await ctx.db
      .query("iconPreferences")
      .withIndex("by_user", (q) => q.eq("userId", ctx.access.userId))
      .first();
    return { recents: found?.recents ?? [], favorites: found?.favorites ?? [] };
  },
});

/** Notes icons just inserted (the last one first). */
export const recordUse = memberMutation({
  args: { icons: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, { icons }) => {
    const keys = icons.filter((key) => ICON_KEY.test(key)).slice(0, RECENT_LIMIT);
    if (!keys.length) return null;
    const existing = await row(ctx, ctx.access.userId);
    let recents = existing?.recents ?? [];
    for (const key of keys) recents = remember(recents, key, RECENT_LIMIT);
    if (existing) await ctx.db.patch(existing._id, { recents });
    else await ctx.db.insert("iconPreferences", { userId: ctx.access.userId, recents, favorites: [] });
    return null;
  },
});

/** Stars or unstars an icon; returns whether it is a favourite now. */
export const toggleFavorite = memberMutation({
  args: { icon: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { icon }) => {
    if (!ICON_KEY.test(icon)) throw new Error("That isn't an icon from the library.");
    const existing = await row(ctx, ctx.access.userId);
    const favorites = existing?.favorites ?? [];
    const on = !favorites.includes(icon);
    const next = on ? [icon, ...favorites].slice(0, FAVORITE_LIMIT) : favorites.filter((item) => item !== icon);
    if (existing) await ctx.db.patch(existing._id, { favorites: next });
    else await ctx.db.insert("iconPreferences", { userId: ctx.access.userId, recents: [], favorites: next });
    return on;
  },
});
