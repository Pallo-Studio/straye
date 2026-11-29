import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { editorMutation, guestQuery, isGuest, refuse } from "./lib/access";
import { requireFile } from "./lib/files";
import { peopleOf, personRef as person } from "./lib/people";
import { billedTeam, historyStart, versionSavedAt } from "./lib/plans";

// Version history. The server saves a version 10 minutes after the first edit since the last one, and when someone
// names one (docWork.ts saveVersion, docOps.ts nameVersion): its manifest and page snapshots go to the blob store,
// and each lands here through `record`. The browser reads them with its room pass (http.ts GET /docs/version), to
// preview or restore them (docOps.ts restore).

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
    // The plan's history window (Free: 7 days); older versions stay stored, and show again after an upgrade.
    const team = await ctx.db.get(file.teamId);
    const start = team ? historyStart(await billedTeam(ctx, team)) : 0;
    const rows = await ctx.db
      .query("versions")
      .withIndex("by_file", (q) => q.eq("fileId", file._id).gte("createdAt", start))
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

/** Refuses a version older than the plan's history window (preview in http.ts, restore in docOps.ts). */
export const inWindow = internalQuery({
  args: { fileId: v.string(), key: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { fileId, key }) => {
    const id = ctx.db.normalizeId("files", fileId);
    const file = id ? await ctx.db.get(id) : null;
    const team = file ? await ctx.db.get(file.teamId) : null;
    const savedAt = versionSavedAt(key);
    if (!team || savedAt === null) return true;
    return savedAt >= historyStart(await billedTeam(ctx, team));
  },
});

/** Called by docWork.ts saveVersion once the manifest is stored. */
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
 * Forgets a deleted file's versions. Their blobs under snapshots/<fileId>/ are deleted separately, a batch at a
 * time (purge.ts purgeBlobs).
 */
export async function deleteFileHistory(ctx: MutationCtx, fileId: Id<"files">) {
  const versions = await ctx.db
    .query("versions")
    .withIndex("by_file", (q) => q.eq("fileId", fileId))
    .collect();
  for (const version of versions) await ctx.db.delete(version._id);
}
