import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { servedUrl } from "./blobs";
import { type Access, editorMutation, guestMutation, guestQuery, memberQuery, refuse } from "./lib/access";
import { assertNotScratchpad, cleanFileName, requireFile, requireFolder, visibleFile } from "./lib/files";
import { peopleAmong, personKind } from "./lib/people";
import { seedShell } from "./lib/seed";
import { holdRoomForCopies } from "./lib/storage";
import { deleteFileForGood } from "./purge";

const MAX_BATCH = 100;

export const fileView = v.object({
  _id: v.id("files"),
  name: v.string(),
  folderId: v.union(v.null(), v.id("folders")),
  createdAt: v.number(),
  lastEditedAt: v.number(),
  lastOpenedAt: v.union(v.null(), v.number()),
  createdByName: v.string(),
  archivedAt: v.union(v.null(), v.number()),
  archivedByName: v.union(v.null(), v.string()),
  isScratchpad: v.boolean(),
  isFavorite: v.boolean(),
  /** The first page's picture, or null until the editor (or the room) has drawn one. */
  thumbnailUrl: v.union(v.null(), v.string()),
  /** When the thumbnail was drawn, null if unknown. The editor redraws one older than the last edit. */
  thumbnailAt: v.union(v.null(), v.number()),
  /** The thumbnail's format (lib/thumbnails.ts): the editor also redraws one in an older format. */
  thumbnailFormat: v.number(),
  /** Who edited the file last, for the avatar on its card: a member, or an agent. Null before the first edit. */
  lastEditor: v.union(v.null(), v.object({ name: v.string(), email: v.union(v.null(), v.string()), kind: personKind })),
});
export type FileView = typeof fileView.type;

/** Turns rows into what the dashboard shows, resolving names and the caller's favorites in two reads. */
export async function views(ctx: QueryCtx, access: Access, files: Doc<"files">[]): Promise<FileView[]> {
  const members = await ctx.db
    .query("members")
    .withIndex("by_team", (q) => q.eq("teamId", access.team._id))
    .collect();
  const favorites = await ctx.db
    .query("favorites")
    .withIndex("by_user", (q) => q.eq("userId", access.userId))
    .collect();
  return viewsAmong(ctx, members, new Set(favorites.map((row) => row.fileId)), files);
}

/**
 * The same for one file, reading only what that file names: the memberships of whoever made, archived and last
 * edited it, and whether the caller favorited it. The editor's lookup re-runs only when those rows change, not on
 * every member joining or favorite anyone sets. The answer is identical to views() for the same file.
 */
async function viewOf(ctx: QueryCtx, access: Access, file: Doc<"files">): Promise<FileView> {
  const userIds = new Set([file.createdBy, file.archivedBy, file.lastEditedBy].filter((id): id is string => !!id));
  const members: Doc<"members">[] = [];
  for (const userId of userIds) {
    if (userId.startsWith("agent:")) continue;
    const rows = await ctx.db
      .query("members")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect();
    members.push(...rows.filter((member) => member.teamId === access.team._id));
  }
  const favorite = await ctx.db
    .query("favorites")
    .withIndex("by_user_file", (q) => q.eq("userId", access.userId).eq("fileId", file._id))
    .first();
  const [view] = await viewsAmong(ctx, members, new Set(favorite ? [file._id] : []), [file]);
  return view as FileView;
}

/** Turns rows into views given the members whose names they may show and the caller's favorites among them. */
async function viewsAmong(
  ctx: QueryCtx,
  members: Doc<"members">[],
  favorite: Set<Id<"files">>,
  files: Doc<"files">[],
): Promise<FileView[]> {
  const names = new Map(members.map((member) => [member.userId, member.name.split(" ")[0] ?? member.name]));
  const nameOf = (userId: string) => names.get(userId) ?? "Former member";
  const personOf = peopleAmong(ctx, members);
  const editors = new Map<string, FileView["lastEditor"]>();
  for (const file of files) {
    const userId = file.lastEditedBy;
    if (!userId || editors.has(userId)) continue;
    const person = await personOf(userId);
    editors.set(userId, { name: person.name, email: person.email, kind: person.kind });
  }
  const thumbnails = new Map<string, string>();
  for (const file of files)
    if (file.thumbnailKey) thumbnails.set(file.thumbnailKey, await servedUrl(ctx, file.thumbnailKey));
  return files.map((file) => ({
    _id: file._id,
    name: file.name,
    folderId: file.folderId ?? null,
    createdAt: file._creationTime,
    lastEditedAt: file.lastEditedAt,
    lastOpenedAt: file.lastOpenedAt ?? null,
    createdByName: nameOf(file.createdBy),
    archivedAt: file.archivedAt ?? null,
    archivedByName: file.archivedBy ? nameOf(file.archivedBy) : null,
    isScratchpad: file.isScratchpad,
    isFavorite: favorite.has(file._id),
    thumbnailUrl: file.thumbnailKey ? (thumbnails.get(file.thumbnailKey) ?? null) : null,
    thumbnailAt: file.thumbnailAt ?? null,
    thumbnailFormat: file.thumbnailFormat ?? 1,
    lastEditor: (file.lastEditedBy && editors.get(file.lastEditedBy)) || null,
  }));
}

async function teamFiles(ctx: QueryCtx, access: Access) {
  const files = await ctx.db
    .query("files")
    .withIndex("by_team", (q) => q.eq("teamId", access.team._id))
    .collect();
  // Scratchpads are personal: only the caller's own shows up anywhere.
  return files.filter((file) => !file.isScratchpad || file.ownerId === access.userId);
}

const touchedAt = (file: Doc<"files">) => Math.max(file.lastOpenedAt ?? 0, file.lastEditedAt);

/**
 * Recents are per person: this marks `fileId` as opened by the caller now (making a file counts too). Also
 * used by the MCP tools (convex/mcp.ts), for the person behind the access key or OAuth grant.
 */
export async function recordOpen(
  ctx: MutationCtx,
  access: Pick<Access, "userId"> & { team: Pick<Access["team"], "_id"> },
  fileId: Id<"files">,
  at = Date.now(),
) {
  const row = await ctx.db
    .query("opens")
    .withIndex("by_user_file", (q) => q.eq("userId", access.userId).eq("fileId", fileId))
    .unique();
  if (row) await ctx.db.patch(row._id, { openedAt: at });
  else await ctx.db.insert("opens", { userId: access.userId, teamId: access.team._id, fileId, openedAt: at });
}

const RECENTS = 47;

/** Your Scratchpad first, then the files you opened (or made), the latest first. Recents are yours, not the team's. */
export const recents = memberQuery({
  args: {},
  returns: v.array(fileView),
  handler: async (ctx) => {
    const access = ctx.access;
    const scratchpads = await ctx.db
      .query("files")
      .withIndex("by_owner", (q) => q.eq("ownerId", access.userId))
      .collect();
    const scratchpad = scratchpads.filter((file) => file.teamId === access.team._id && file.isScratchpad);
    const rest: Doc<"files">[] = [];
    const opened = ctx.db
      .query("opens")
      .withIndex("by_user_team_opened", (q) => q.eq("userId", access.userId).eq("teamId", access.team._id))
      .order("desc");
    for await (const row of opened) {
      const file = await ctx.db.get(row.fileId);
      if (!file || file.teamId !== access.team._id || file.isScratchpad || file.archivedAt !== undefined) continue;
      rest.push(file);
      if (rest.length >= RECENTS) break;
    }
    return views(ctx, access, [...scratchpad, ...rest]);
  },
});

/**
 * The caller's Scratchpad on this team, for the sidebar's link to it, or null if they have none yet. Just the id and
 * name: reading Recents for it instead would re-run the sidebar on every file anyone opens or edits.
 */
export const scratchpad = memberQuery({
  args: {},
  returns: v.union(v.null(), v.object({ _id: v.id("files"), name: v.string() })),
  handler: async (ctx) => {
    // A person has one Scratchpad per workspace they are on, so this reads a handful of rows at most.
    const owned = ctx.db.query("files").withIndex("by_owner", (q) => q.eq("ownerId", ctx.access.userId));
    for await (const file of owned) {
      if (file.teamId === ctx.access.team._id && file.isScratchpad) return { _id: file._id, name: file.name };
    }
    return null;
  },
});

/** Live files directly inside a folder, or at the top of Files when `folderId` is absent. */
export const inFolder = memberQuery({
  args: { folderId: v.optional(v.id("folders")) },
  returns: v.array(fileView),
  handler: async (ctx, { folderId }) => {
    if (folderId) await requireFolder(ctx, ctx.access, folderId);
    const files = await ctx.db
      .query("files")
      .withIndex("by_team_folder", (q) => q.eq("teamId", ctx.access.team._id).eq("folderId", folderId))
      .collect();
    return views(
      ctx,
      ctx.access,
      files.filter((file) => file.archivedAt === undefined && !file.isScratchpad),
    );
  },
});

export const archived = memberQuery({
  args: {},
  returns: v.array(fileView),
  handler: async (ctx) => {
    const files = (await teamFiles(ctx, ctx.access))
      .filter((file) => file.archivedAt !== undefined)
      .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
    return views(ctx, ctx.access, files);
  },
});

/** Every file whose name contains the words typed, archived ones included (they say so in the result). */
export const search = memberQuery({
  args: { q: v.string() },
  returns: v.array(fileView),
  handler: async (ctx, { q }) => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    const files = (await teamFiles(ctx, ctx.access))
      .filter((file) => {
        const name = file.name.toLowerCase();
        return words.every((word) => name.includes(word));
      })
      .sort(
        (a, b) =>
          Number(a.archivedAt !== undefined) - Number(b.archivedAt !== undefined) || touchedAt(b) - touchedAt(a),
      )
      .slice(0, 50);
    return views(ctx, ctx.access, files);
  },
});

/** One file for the editor shell, or null when it is gone or not the caller's to see. */
export const get = guestQuery({
  args: { fileId: v.id("files") },
  returns: v.union(v.null(), fileView),
  handler: async (ctx, { fileId }) => {
    const file = await visibleFile(ctx, ctx.access, fileId);
    if (!file) return null;
    return viewOf(ctx, ctx.access, file);
  },
});

// ---- Opening (anyone on the team, viewers included) ----

export const open = guestMutation({
  args: { fileId: v.id("files") },
  returns: v.null(),
  handler: async (ctx, { fileId }) => {
    const file = await requireFile(ctx, ctx.access, fileId);
    const now = Date.now();
    await ctx.db.patch(file._id, { lastOpenedAt: now });
    await recordOpen(ctx, ctx.access, file._id, now);
    return null;
  },
});

// ---- Changes (editors and admins) ----

export const create = editorMutation({
  args: { folderId: v.optional(v.id("folders")), name: v.optional(v.string()) },
  returns: v.id("files"),
  handler: async (ctx, { folderId, name }) => {
    if (folderId) await requireFolder(ctx, ctx.access, folderId);
    const now = Date.now();
    const fileId = await ctx.db.insert("files", {
      teamId: ctx.access.team._id,
      name: name === undefined ? "Untitled" : cleanFileName(name),
      folderId,
      createdBy: ctx.access.userId,
      lastEditedAt: now,
      lastOpenedAt: now,
      isScratchpad: false,
    });
    await seedShell(ctx, fileId);
    await recordOpen(ctx, ctx.access, fileId, now);
    return fileId;
  },
});

export const rename = editorMutation({
  args: { fileId: v.id("files"), name: v.string() },
  returns: v.null(),
  handler: async (ctx, { fileId, name }) => {
    const file = await requireFile(ctx, ctx.access, fileId);
    assertNotScratchpad(file, "renamed");
    await ctx.db.patch(file._id, { name: cleanFileName(name) });
    return null;
  },
});

async function batch(ctx: QueryCtx, access: Access, fileIds: Id<"files">[]) {
  if (fileIds.length === 0) refuse("Pick at least one file.");
  if (fileIds.length > MAX_BATCH) refuse(`Pick up to ${MAX_BATCH} files at a time.`);
  const files: Doc<"files">[] = [];
  for (const fileId of new Set(fileIds)) files.push(await requireFile(ctx, access, fileId));
  return files;
}

/**
 * Copies land next to the original. A Scratchpad copy is an ordinary team file at the top of Files. Each copy's docs
 * are filled from its original's right after (docClone.ts), which is what create_file's clone does too.
 */
export const duplicate = editorMutation({
  args: { fileIds: v.array(v.id("files")) },
  returns: v.array(v.object({ id: v.id("files"), from: v.id("files") })),
  handler: async (ctx, { fileIds }) => {
    const now = Date.now();
    const copies: { id: Id<"files">; from: Id<"files"> }[] = [];
    const originals = await batch(ctx, ctx.access, fileIds);
    for (const file of originals) {
      const id = await ctx.db.insert("files", {
        teamId: file.teamId,
        name: cleanFileName(`${file.name} copy`),
        folderId: file.isScratchpad ? undefined : file.folderId,
        createdBy: ctx.access.userId,
        lastEditedAt: now,
        lastOpenedAt: now,
        isScratchpad: false,
        thumbnailKey: file.thumbnailKey,
      });
      await recordOpen(ctx, ctx.access, id, now);
      await ctx.scheduler.runAfter(0, internal.docClone.cloneFile, { from: file._id, to: id });
      copies.push({ id, from: file._id });
    }
    // Refused when the copies' images don't fit, which undoes them.
    await holdRoomForCopies(ctx, copies, ctx.access.team);
    return copies;
  },
});

export const move = editorMutation({
  args: { fileIds: v.array(v.id("files")), folderId: v.optional(v.id("folders")) },
  returns: v.null(),
  handler: async (ctx, { fileIds, folderId }) => {
    if (folderId) await requireFolder(ctx, ctx.access, folderId);
    const files = await batch(ctx, ctx.access, fileIds);
    for (const file of files) assertNotScratchpad(file, "moved");
    for (const file of files) await ctx.db.patch(file._id, { folderId });
    return null;
  },
});

export const archive = editorMutation({
  args: { fileIds: v.array(v.id("files")) },
  returns: v.null(),
  handler: async (ctx, { fileIds }) => {
    const files = await batch(ctx, ctx.access, fileIds);
    for (const file of files) assertNotScratchpad(file, "archived");
    const now = Date.now();
    for (const file of files) await ctx.db.patch(file._id, { archivedAt: now, archivedBy: ctx.access.userId });
    return null;
  },
});

export const unarchive = editorMutation({
  args: { fileIds: v.array(v.id("files")) },
  returns: v.null(),
  handler: async (ctx, { fileIds }) => {
    for (const file of await batch(ctx, ctx.access, fileIds)) {
      // A file whose folder was deleted while it sat in the archive comes back at the top of Files.
      const folder = file.folderId ? await ctx.db.get(file.folderId) : null;
      await ctx.db.patch(file._id, {
        archivedAt: undefined,
        archivedBy: undefined,
        folderId: folder ? file.folderId : undefined,
      });
    }
    return null;
  },
});

/** Permanent. The dashboard confirms first and offers Archive instead. */
export const remove = editorMutation({
  args: { fileIds: v.array(v.id("files")) },
  returns: v.null(),
  handler: async (ctx, { fileIds }) => {
    const files = await batch(ctx, ctx.access, fileIds);
    for (const file of files) assertNotScratchpad(file, "deleted");
    for (const file of files) await deleteFileForGood(ctx, file);
    return null;
  },
});

/**
 * Seeds per-person Recents for files made before they existed: each file counts as opened by whoever made it and
 * whoever last edited it, when it was last touched. Run once per deployment: `bunx convex run files:backfillOpens`.
 */
export const backfillOpens = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    let added = 0;
    for await (const file of ctx.db.query("files")) {
      if (file.isScratchpad) continue;
      const at = Math.max(file.lastOpenedAt ?? 0, file.lastEditedAt);
      for (const userId of new Set([file.createdBy, file.lastEditedBy].filter((id): id is string => !!id))) {
        if (userId.startsWith("agent:")) continue;
        const row = await ctx.db
          .query("opens")
          .withIndex("by_user_file", (q) => q.eq("userId", userId).eq("fileId", file._id))
          .unique();
        if (row) continue;
        await ctx.db.insert("opens", { userId, teamId: file.teamId, fileId: file._id, openedAt: at });
        added++;
      }
    }
    return added;
  },
});
