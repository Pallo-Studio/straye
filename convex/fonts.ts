import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, mutation, type QueryCtx, query } from "./_generated/server";
import { deleteBlob, servedUrl } from "./blobs";
import { guestQuery, publicFunction, requireRole } from "./lib/access";
import { requireFeature } from "./lib/features";
import { clampWeight, cleanFamily } from "./lib/fontMeta";
import { linkSharedFile } from "./sharing";
import { createUpload } from "./uploads";

// Team fonts. The editor asks `uploadUrl` for a target, sends the file there itself, then `finishUpload` checks it
// is a font (by its first bytes) within 10 MB and registers it, as a blob under fonts/<teamId>/ served at its asset
// URL like images. Anyone on the team sees and uses them; editors and admins upload and remove them (`remove`).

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
  const urls = new Map<string, string>();
  for (const row of [...own, ...sharedRows]) urls.set(row.key, await servedUrl(ctx, row.key));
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
      url: urls.get(row.key) ?? "",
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

/** Where the editor sends a font file's bytes (finished by uploadsNode.finishFont). Editors and admins with font uploads. */
export const uploadUrl = publicFunction(
  mutation({
    args: {},
    returns: v.object({
      uploadId: v.id("pendingUploads"),
      url: v.string(),
      method: v.union(v.literal("POST"), v.literal("PUT")),
    }),
    handler: async (ctx) => {
      const access = await requireRole(ctx, "editor");
      requireFeature(access.team, access.member, "fontUploads");
      return createUpload(ctx, { kind: "font", teamId: access.team._id, by: access.userId });
    },
  }),
);

/** Removes a team font: every face of `family`, or one face by `fontId`. Editors and admins. */
export const remove = publicFunction(
  mutation({
    args: { family: v.optional(v.string()), fontId: v.optional(v.string()) },
    returns: v.number(),
    handler: async (ctx, { family, fontId }) => {
      const access = await requireRole(ctx, "editor");
      requireFeature(access.team, access.member, "fontUploads");
      if (!family && !fontId) throw new ConvexError({ code: "invalid", message: "Say which font to remove." });
      return (await unregisterFonts(ctx, access.team._id, { family, fontId })).length;
    },
  }),
);

/** Who is uploading: an editor or admin on a team with font uploads. */
export const claims = internalQuery({
  args: {},
  returns: v.object({ teamId: v.id("teams"), userId: v.string() }),
  handler: async (ctx) => {
    const access = await requireRole(ctx, "editor");
    requireFeature(access.team, access.member, "fontUploads");
    return { teamId: access.team._id, userId: access.userId };
  },
});

/**
 * Records an uploaded file (stored by finishUpload). A second upload of the same family, weight and style replaces
 * the first, whose file is deleted; its key comes back as `previous`.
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
    // The team is gone, or the key isn't this team's: nothing to keep, so the file goes.
    if (!team || !args.key.startsWith(`fonts/${team._id}/`)) {
      await deleteBlob(ctx, args.key);
      return { id: null, previous: args.key };
    }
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
      if (existing.key === args.key) return { id: existing._id, previous: null };
      await deleteBlob(ctx, existing.key);
      return { id: existing._id, previous: existing.key };
    }
    return { id: await ctx.db.insert("fonts", row), previous: null };
  },
});

/** Removes a team's fonts (every face of `family`, or one face) and their files. Hands back the keys it freed. */
async function unregisterFonts(
  ctx: MutationCtx,
  team: Id<"teams">,
  { family, fontId }: { family?: string; fontId?: string },
): Promise<string[]> {
  const rows = await ctx.db
    .query("fonts")
    .withIndex("by_team", (q) => q.eq("teamId", team))
    .collect();
  const doomed = rows.filter((row) => (fontId ? row._id === fontId : row.family === family));
  for (const row of doomed) {
    await ctx.db.delete(row._id);
    await deleteBlob(ctx, row.key);
  }
  // A family with no faces left stops being shared into client workspaces.
  const left = new Set(rows.filter((row) => !doomed.includes(row)).map((row) => row.family));
  for (const share of await ctx.db
    .query("teamShares")
    .withIndex("by_from", (q) => q.eq("fromTeamId", team))
    .collect()) {
    if (share.fontFamily && !left.has(share.fontFamily)) await ctx.db.delete(share._id);
  }
  return doomed.map((row) => row.key);
}

export const unregister = internalMutation({
  args: { teamId: v.string(), family: v.optional(v.string()), fontId: v.optional(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, { teamId, family, fontId }) => {
    const team = ctx.db.normalizeId("teams", teamId);
    return team ? unregisterFonts(ctx, team, { family, fontId }) : [];
  },
});
