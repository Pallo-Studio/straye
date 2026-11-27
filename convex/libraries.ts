import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { guestQuery } from "./lib/access";
import { peopleOf } from "./lib/people";

// Team libraries: a file's components and tokens published for the rest of the team. The editor builds the version
// from its doc and posts it to the Worker with its room pass (editors only, src/lib/server/libraries.ts), which
// stores the JSON in R2 and records it here through `record`. Files that use a library hold their own copy in their
// doc, so they only change when someone there accepts an update; `list` tells them when one is waiting.

const NOTE_LIMIT = 500;

export const libraryView = v.object({
  fileId: v.id("files"),
  name: v.string(),
  version: v.number(),
  publishedAt: v.number(),
  publishedBy: v.string(),
  componentCount: v.number(),
  tokenCount: v.number(),
  note: v.union(v.null(), v.string()),
  /** Set for a controller library shared into this workspace, by the controller's name: read only here. */
  sharedFrom: v.union(v.null(), v.string()),
});

/** The controller libraries shared into a workspace (schema.ts teamShares), as their library rows. */
async function sharedLibraries(ctx: QueryCtx, teamId: Id<"teams">) {
  const shares = await ctx.db
    .query("teamShares")
    .withIndex("by_to", (q) => q.eq("toTeamId", teamId))
    .collect();
  const out: { row: Doc<"libraries">; from: Doc<"teams"> }[] = [];
  for (const share of shares) {
    const libraryFileId = share.libraryFileId;
    if (!libraryFileId) continue;
    const row = await ctx.db
      .query("libraries")
      .withIndex("by_file", (q) => q.eq("fileId", libraryFileId))
      .unique();
    const from = await ctx.db.get(share.fromTeamId);
    if (row && from && row.teamId === from._id) out.push({ row, from });
  }
  return out;
}

/**
 * Every library on the caller's team, by name, then the ones the controller shared into it. Anyone on the team can use
 * them, viewers can see them.
 */
export const list = guestQuery({
  args: {},
  returns: v.array(libraryView),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("libraries")
      .withIndex("by_team", (q) => q.eq("teamId", ctx.access.team._id))
      .collect();
    const who = await peopleOf(ctx, ctx.access.team._id);
    const out = [];
    for (const row of rows) {
      const file = await ctx.db.get(row.fileId);
      // Someone else's Scratchpad stays private, even published.
      if (!file || (file.isScratchpad && file.ownerId !== ctx.access.userId)) continue;
      out.push({
        fileId: row.fileId,
        name: file.name,
        version: row.version,
        publishedAt: row.publishedAt,
        publishedBy: (await who(row.publishedBy)).name,
        componentCount: row.componentCount,
        tokenCount: row.tokenCount,
        note: row.note ?? null,
        sharedFrom: null,
      });
    }
    for (const { row, from } of await sharedLibraries(ctx, ctx.access.team._id)) {
      const file = await ctx.db.get(row.fileId);
      if (!file || file.isScratchpad) continue;
      out.push({
        fileId: row.fileId,
        name: file.name,
        version: row.version,
        publishedAt: row.publishedAt,
        // The controller's people aren't named to the client: the library comes from the controller.
        publishedBy: from.name,
        componentCount: row.componentCount,
        tokenCount: row.tokenCount,
        note: row.note ?? null,
        sharedFrom: from.name,
      });
    }
    return out.sort(
      (a, b) => Number(a.sharedFrom !== null) - Number(b.sharedFrom !== null) || a.name.localeCompare(b.name),
    );
  },
});

async function fileById(ctx: QueryCtx, fileId: string): Promise<Doc<"files"> | null> {
  const id = ctx.db.normalizeId("files", fileId);
  return id ? ctx.db.get(id) : null;
}

/** Called by the Worker once a new version is in R2. Numbers it and makes it the library's latest. */
export const record = internalMutation({
  args: {
    fileId: v.string(),
    key: v.string(),
    userId: v.string(),
    componentCount: v.number(),
    tokenCount: v.number(),
    note: v.optional(v.string()),
  },
  returns: v.union(v.null(), v.object({ version: v.number(), name: v.string(), publishedAt: v.number() })),
  handler: async (ctx, args) => {
    const file = await fileById(ctx, args.fileId);
    if (!file || !args.key.startsWith(`libraries/${file._id}/`)) return null;
    const current = await ctx.db
      .query("libraries")
      .withIndex("by_file", (q) => q.eq("fileId", file._id))
      .unique();
    const version = (current?.version ?? 0) + 1;
    const publishedAt = Date.now();
    const note = args.note?.trim().slice(0, NOTE_LIMIT) || undefined;
    const row = {
      fileId: file._id,
      teamId: file.teamId,
      version,
      key: args.key,
      publishedAt,
      publishedBy: args.userId,
      componentCount: args.componentCount,
      tokenCount: args.tokenCount,
      ...(note ? { note } : {}),
    };
    await ctx.db.insert("libraryVersions", row);
    if (current) await ctx.db.replace(current._id, row);
    else await ctx.db.insert("libraries", row);
    return { version, name: file.name, publishedAt };
  },
});

/**
 * Where a library's latest version is, for a file on the same team (the Worker asks before serving it to that
 * file's room pass). A Scratchpad library only reads from its owner's own files.
 */
export const readable = internalQuery({
  args: { fileId: v.string(), libraryFileId: v.string(), userId: v.string() },
  returns: v.union(
    v.null(),
    v.object({ key: v.string(), version: v.number(), name: v.string(), publishedAt: v.number() }),
  ),
  handler: async (ctx, args) => {
    const file = await fileById(ctx, args.fileId);
    const library = await fileById(ctx, args.libraryFileId);
    if (!file || !library) return null;
    if (file.teamId !== library.teamId) {
      // A controller library shared into the reading file's workspace reads too; nothing else across teams.
      const shared = await ctx.db
        .query("teamShares")
        .withIndex("by_library", (q) => q.eq("libraryFileId", library._id))
        .collect();
      if (!shared.some((share) => share.toTeamId === file.teamId && share.fromTeamId === library.teamId)) return null;
      if (library.isScratchpad) return null;
    }
    if (library.isScratchpad && library.ownerId !== args.userId) return null;
    const row = await ctx.db
      .query("libraries")
      .withIndex("by_file", (q) => q.eq("fileId", library._id))
      .unique();
    if (!row) return null;
    return { key: row.key, version: row.version, name: library.name, publishedAt: row.publishedAt };
  },
});

/** Forgets a deleted file's library. Its versions in R2 go with the file's other objects (purge.ts). */
export async function deleteFileLibrary(ctx: MutationCtx, fileId: Id<"files">) {
  // Workspaces it was shared into stop seeing it.
  for (const share of await ctx.db
    .query("teamShares")
    .withIndex("by_library", (q) => q.eq("libraryFileId", fileId))
    .collect())
    await ctx.db.delete(share._id);
  const row = await ctx.db
    .query("libraries")
    .withIndex("by_file", (q) => q.eq("fileId", fileId))
    .unique();
  if (row) await ctx.db.delete(row._id);
  const versions = await ctx.db
    .query("libraryVersions")
    .withIndex("by_file", (q) => q.eq("fileId", fileId))
    .collect();
  for (const version of versions) await ctx.db.delete(version._id);
}
