import type { LibraryCopy } from "@straye/doc";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { guestQuery, publicFunction } from "./lib/access";
import { randomPart } from "./lib/assets";
import { blobStore } from "./lib/blobStore";
import { countComponents, isStoredLibrary, MAX_LIBRARY_BYTES, type StoredLibrary } from "./lib/libraryData";
import { peopleOf } from "./lib/people";

// Team libraries: a file's components and tokens published for the rest of the team. The editor builds the version
// from its doc and hands it to `publish` with its room pass (editors only), which stores the JSON as a blob under
// libraries/<fileId>/ and records it here. `latest` reads a library's newest version for another file of the team
// (or the file's own, for Publish to compare against). Files that use a library hold their own copy in their doc, so
// they only change when someone there accepts an update; `list` tells them when one is waiting.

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

/** Called by `publish` once a new version is stored. Numbers it and makes it the library's latest. */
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
 * Where a library's latest version is, for a file on the same team (`latest` asks before serving it to that file's
 * room pass). A Scratchpad library only reads from its owner's own files.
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

/** Forgets a deleted file's library. Its stored versions go with the file's other blobs (purge.ts). */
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

const fail = (message: string, code = "invalid"): never => {
  throw new ConvexError({ code, message });
};

/**
 * Publishes this file's components and tokens as the library's next version. `library` is the JSON of the version
 * the editor built from its doc (buildLibrary's nodes and tokens). Editors only.
 */
export const publish = publicFunction(
  action({
    args: { pass: v.string(), library: v.string(), note: v.optional(v.string()) },
    returns: v.object({ version: v.number(), name: v.string(), publishedAt: v.number() }),
    handler: async (ctx, args): Promise<{ version: number; name: string; publishedAt: number }> => {
      const access = await ctx.runQuery(internal.docOpsData.access, { pass: args.pass });
      if (!access.editor) fail("Viewers can open files but not change them.", "not_allowed");
      if (args.library.length > MAX_LIBRARY_BYTES) fail("This library is too big to publish (8 MB at most).");
      let parsed: unknown;
      try {
        parsed = JSON.parse(args.library);
      } catch {
        parsed = null;
      }
      if (!isStoredLibrary(parsed)) return fail("That isn't a library.");
      const library: StoredLibrary = { nodes: parsed.nodes, tokens: parsed.tokens };
      const componentCount = countComponents(library.nodes);
      if (!componentCount) fail("Make a component first: a library needs at least one.");
      const key = `libraries/${access.fileId}/${randomPart()}.json`;
      const blobs = blobStore(ctx);
      await blobs.put(key, new TextEncoder().encode(JSON.stringify(library)), {
        contentType: "application/json",
        meta: { fileId: access.fileId, publishedBy: access.userId },
      });
      const result = await ctx.runMutation(internal.libraries.record, {
        fileId: access.fileId,
        key,
        userId: access.userId,
        componentCount,
        tokenCount: library.tokens.length,
        ...(args.note !== undefined ? { note: args.note } : {}),
      });
      if (!result) {
        await blobs.delete(key);
        return fail("This file no longer exists.", "not_allowed");
      }
      return result;
    },
  }),
);

/**
 * A library's latest version as a LibraryCopy ready for applyLibrary, for the file the pass is for, if its team has
 * it. Without `libraryFileId`, the file's own last published version (editors), so Publish can say which components
 * the next one removes. The copy comes back as JSON text.
 */
export const latest = publicFunction(
  action({
    args: { pass: v.string(), libraryFileId: v.optional(v.string()) },
    returns: v.string(),
    handler: async (ctx, args): Promise<string> => {
      const access = await ctx.runQuery(internal.docOpsData.access, { pass: args.pass });
      const own = args.libraryFileId === undefined;
      if (own && !access.editor) fail("Viewers can open files but not change them.", "not_allowed");
      const libraryFileId = args.libraryFileId ?? access.fileId;
      if (!own && libraryFileId === access.fileId) fail("A file can't use itself as a library.");
      const meta = await ctx.runQuery(internal.libraries.readable, {
        fileId: access.fileId,
        libraryFileId,
        userId: access.userId,
      });
      if (!meta) return fail("That library isn't published to your team anymore.", "not_found");
      const stored = await blobStore(ctx).get(meta.key);
      if (!stored) return fail("That library version is gone.", "not_found");
      const library = JSON.parse(new TextDecoder().decode(await stored.bytes())) as StoredLibrary;
      const copy: LibraryCopy = {
        fileId: libraryFileId,
        name: meta.name,
        version: meta.version,
        publishedAt: meta.publishedAt,
        nodes: library.nodes,
        tokens: library.tokens,
      };
      return JSON.stringify(copy);
    },
  }),
);
