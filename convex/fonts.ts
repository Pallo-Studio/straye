import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, type QueryCtx, query } from "./_generated/server";
import { guestQuery, publicFunction, requireRole } from "./lib/access";
import { requireFeature } from "./lib/features";
import { clampWeight, cleanFamily } from "./lib/fontMeta";
import { FONT_TOKEN_TTL_MS, type FontClaims, signFontToken } from "./lib/fontToken";
import { linkSharedFile } from "./sharing";

// Team fonts. Files go to R2 through the Worker (src/lib/server/fonts.ts) with a short font pass; the Worker then
// registers them here over the internal route. Anyone on the team sees and uses them; editors and admins upload
// and remove them.

const style = v.union(v.literal("normal"), v.literal("italic"));
const format = v.union(v.literal("woff2"), v.literal("woff"), v.literal("ttf"), v.literal("otf"));

export const fontView = v.object({
  _id: v.id("fonts"),
  family: v.string(),
  weight: v.number(),
  style,
  format,
  url: v.string(),
  fileName: v.string(),
  size: v.number(),
  /** A Straye family shared into this workspace (schema.ts teamShares): used here, removed only by the controller. */
  shared: v.boolean(),
});

/**
 * Every font a team can use, grouped by family then weight, with the URL it loads from: its own uploads, then the
 * families its controller shared into it. A family it uploaded itself wins over a shared one of the same name.
 */
export async function teamFontList(ctx: QueryCtx, teamId: Id<"teams">) {
  const own = await ctx.db
    .query("fonts")
    .withIndex("by_team", (q) => q.eq("teamId", teamId))
    .collect();
  const ownFamilies = new Set(own.map((row) => row.family));
  const shares = await ctx.db
    .query("teamShares")
    .withIndex("by_to", (q) => q.eq("toTeamId", teamId))
    .collect();
  const sharedRows = [];
  for (const share of shares) {
    const family = share.fontFamily;
    if (!family || ownFamilies.has(family)) continue;
    const faces = await ctx.db
      .query("fonts")
      .withIndex("by_team_face", (q) => q.eq("teamId", share.fromTeamId).eq("family", family))
      .collect();
    sharedRows.push(...faces);
  }
  const sharedIds = new Set(sharedRows.map((row) => row._id));
  return [...own, ...sharedRows]
    .sort(
      (a, b) =>
        a.family.localeCompare(b.family) ||
        a.weight - b.weight ||
        (a.style === b.style ? 0 : a.style === "normal" ? -1 : 1),
    )
    .map((row) => ({
      _id: row._id,
      family: row.family,
      weight: row.weight,
      style: row.style,
      format: row.format,
      url: `/api/assets/${row.key}`,
      fileName: row.fileName,
      size: row.size,
      shared: sharedIds.has(row._id),
    }));
}

/** Every team font, grouped by family then weight, with the URL the editor loads it from. */
export const list = guestQuery({
  args: {},
  returns: v.array(fontView),
  handler: async (ctx) => teamFontList(ctx, ctx.access.team._id),
});

/**
 * The fonts a file shared by link draws with, for someone opening the link signed out: a design set in a team font
 * has to look the same to them. Empty once the link stops working.
 */
export const shared = publicFunction(
  query({
    args: { slug: v.string() },
    returns: v.array(fontView),
    handler: async (ctx, { slug }) => {
      const found = await linkSharedFile(ctx, slug);
      return found ? teamFontList(ctx, found.teamId) : [];
    },
  }),
);

/** A five-minute pass for the Worker's font routes. Editors and admins only. */
export const pass = publicFunction(
  action({
    args: {},
    returns: v.object({ token: v.string(), expiresAt: v.number() }),
    handler: async (ctx): Promise<{ token: string; expiresAt: number }> => {
      const claims: Omit<FontClaims, "exp"> = await ctx.runQuery(internal.fonts.claims, {});
      const secret = process.env.ROOM_TOKEN_SECRET?.trim();
      if (!secret)
        throw new ConvexError({ code: "misconfigured", message: "Uploads aren't set up on this deployment." });
      const expiresAt = Date.now() + FONT_TOKEN_TTL_MS;
      return { token: await signFontToken({ ...claims, exp: expiresAt }, secret), expiresAt };
    },
  }),
);

export const claims = internalQuery({
  args: {},
  returns: v.object({
    kind: v.literal("fonts"),
    teamId: v.string(),
    userId: v.string(),
    role: v.union(v.literal("admin"), v.literal("editor")),
  }),
  handler: async (ctx) => {
    const access = await requireRole(ctx, "editor");
    requireFeature(access.team, access.member, "fontUploads");
    const role: "admin" | "editor" = access.member.role === "admin" ? "admin" : "editor";
    return { kind: "fonts" as const, teamId: access.team._id, userId: access.userId, role };
  },
});

// ---- Called by the Worker (http.ts), which has already checked INTERNAL_API_SECRET ----

/**
 * Records an uploaded file. A second upload of the same family, weight and style replaces the first, and the old
 * key comes back so the Worker can delete that file from R2.
 */
export const register = internalMutation({
  args: {
    teamId: v.string(),
    userId: v.string(),
    family: v.string(),
    weight: v.number(),
    style,
    key: v.string(),
    format,
    fileName: v.string(),
    size: v.number(),
  },
  returns: v.object({ id: v.union(v.null(), v.id("fonts")), previous: v.union(v.null(), v.string()) }),
  handler: async (ctx, args) => {
    const teamId = ctx.db.normalizeId("teams", args.teamId);
    const team = teamId ? await ctx.db.get(teamId) : null;
    // The team is gone, or the key isn't this team's: nothing to keep, so the Worker drops the file.
    if (!team || !args.key.startsWith(`fonts/${team._id}/`)) return { id: null, previous: args.key };
    const family = cleanFamily(args.family) || "Untitled font";
    const weight = clampWeight(args.weight);
    const existing = await ctx.db
      .query("fonts")
      .withIndex("by_team_face", (q) =>
        q.eq("teamId", team._id).eq("family", family).eq("weight", weight).eq("style", args.style),
      )
      .first();
    const row = {
      teamId: team._id,
      family,
      weight,
      style: args.style,
      key: args.key,
      format: args.format,
      fileName: args.fileName.slice(0, 120),
      size: args.size,
      uploadedBy: args.userId,
    };
    if (existing) {
      await ctx.db.replace(existing._id, row);
      return { id: existing._id, previous: existing.key === args.key ? null : existing.key };
    }
    return { id: await ctx.db.insert("fonts", row), previous: null };
  },
});

/** Removes a team font (every row of `family`, or just one row) and hands back the R2 keys to delete. */
export const unregister = internalMutation({
  args: { teamId: v.string(), family: v.optional(v.string()), fontId: v.optional(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, { teamId, family, fontId }) => {
    const team = ctx.db.normalizeId("teams", teamId);
    if (!team) return [];
    const rows = await ctx.db
      .query("fonts")
      .withIndex("by_team", (q) => q.eq("teamId", team))
      .collect();
    const doomed = rows.filter((row) => (fontId ? row._id === fontId : row.family === family));
    for (const row of doomed) await ctx.db.delete(row._id);
    // A family with no faces left stops being shared into client workspaces.
    const left = new Set(rows.filter((row) => !doomed.includes(row)).map((row) => row.family));
    for (const share of await ctx.db
      .query("teamShares")
      .withIndex("by_from", (q) => q.eq("fromTeamId", team))
      .collect()) {
      if (share.fontFamily && !left.has(share.fontFamily)) await ctx.db.delete(share._id);
    }
    return doomed.map((row) => row.key);
  },
});
