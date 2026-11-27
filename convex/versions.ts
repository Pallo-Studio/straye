import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { editorMutation, guestQuery, isGuest, refuse } from "./lib/access";
import { requireFile } from "./lib/files";
import { peopleOf, personRef as person } from "./lib/people";

// Version history. The file's room saves a snapshot to R2 every 10 minutes while edits happen, when the last
// person leaves, and when someone names a version; each lands here through `record` (called by the Worker, see
// http.ts). The browser reads snapshots from the Worker with its room pass, to preview or restore them.

const MAX_LISTED = 200;

export const versionView = v.object({
  _id: v.id("versions"),
  key: v.string(),
  createdAt: v.number(),
  name: v.union(v.null(), v.string()),
  namedBy: v.union(v.null(), person),
  createdBy: v.array(person),
  edits: v.number(),
});

/** Newest first. Anyone who can open the file can see its history. */
export const list = guestQuery({
  args: { fileId: v.id("files") },
  returns: v.array(versionView),
  handler: async (ctx, { fileId }) => {
    const file = await requireFile(ctx, ctx.access, fileId);
    const rows = await ctx.db
      .query("versions")
      .withIndex("by_file", (q) => q.eq("fileId", file._id))
      .order("desc")
      .take(MAX_LISTED);
    const who = await peopleOf(ctx, file.teamId, { hideEmails: isGuest(ctx.access) });
    return Promise.all(
      rows.map(async (row) => ({
        _id: row._id,
        key: row.key,
        createdAt: row.createdAt,
        name: row.name ?? null,
        namedBy: row.namedBy ? await who(row.namedBy) : null,
        createdBy: await Promise.all(row.createdBy.map(who)),
        edits: row.edits,
      })),
    );
  },
});

/** Names an autosave, renames a named version, or (with an empty name) makes it an autosave again. */
export const rename = editorMutation({
  args: { versionId: v.id("versions"), name: v.string() },
  returns: v.null(),
  handler: async (ctx, { versionId, name }) => {
    const version = await ctx.db.get(versionId);
    if (!version) refuse("That version no longer exists.");
    await requireFile(ctx, ctx.access, version.fileId);
    const clean = name.replace(/\s+/g, " ").trim().slice(0, 80);
    await ctx.db.patch(
      version._id,
      clean ? { name: clean, namedBy: ctx.access.userId } : { name: undefined, namedBy: undefined },
    );
    return null;
  },
});

/** Called by the Worker with INTERNAL_API_SECRET once the snapshot is in R2. */
export const record = internalMutation({
  args: {
    fileId: v.string(),
    key: v.string(),
    createdAt: v.number(),
    editors: v.array(v.object({ userId: v.string(), edits: v.number() })),
    name: v.union(v.null(), v.string()),
    namedBy: v.union(v.null(), v.string()),
    bytes: v.optional(v.number()),
  },
  returns: v.union(v.null(), v.id("versions")),
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("files", args.fileId);
    const file = id ? await ctx.db.get(id) : null;
    if (!file || !args.key.startsWith(`snapshots/${file._id}/`)) return null;
    const editors = [...args.editors].sort((a, b) => b.edits - a.edits);
    const name = args.name?.replace(/\s+/g, " ").trim().slice(0, 80);
    return ctx.db.insert("versions", {
      fileId: file._id,
      teamId: file.teamId,
      key: args.key,
      createdAt: Math.min(args.createdAt, Date.now()),
      createdBy: editors.map((editor) => editor.userId),
      edits: editors.reduce((sum, editor) => sum + editor.edits, 0),
      ...(name ? { name, ...(args.namedBy ? { namedBy: args.namedBy } : {}) } : {}),
      ...(args.bytes !== undefined ? { bytes: args.bytes } : {}),
    });
  },
});

/**
 * Forgets a deleted file's versions. The snapshots themselves stay in R2 under snapshots/<fileId>/, unreachable:
 * only a room pass for the file can read them, and the file is gone.
 */
export async function deleteFileHistory(ctx: MutationCtx, fileId: Id<"files">) {
  const versions = await ctx.db
    .query("versions")
    .withIndex("by_file", (q) => q.eq("fileId", fileId))
    .collect();
  for (const version of versions) await ctx.db.delete(version._id);
}
