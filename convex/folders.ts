import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type QueryCtx } from "./_generated/server";
import { type Access, editorMutation, memberQuery, refuse } from "./lib/access";
import { cleanFileName, requireFolder } from "./lib/files";
import { projectDomain, projectIdentity } from "./lib/projectIdentity";

const projectSummary = v.object({
  _id: v.id("folders"),
  name: v.string(),
  isProject: v.boolean(),
  domain: v.union(v.null(), v.string()),
  imageUrl: v.union(v.null(), v.string()),
  parentId: v.union(v.null(), v.id("folders")),
  createdAt: v.number(),
});
const folderView = v.object({ ...projectSummary.fields, fileCount: v.number() });

async function summary(ctx: QueryCtx, folder: Doc<"folders">) {
  return {
    _id: folder._id,
    name: folder.name,
    isProject: folder.isProject ?? false,
    domain: folder.domain ?? null,
    imageUrl: folder.imageStorageId ? await ctx.storage.getUrl(folder.imageStorageId) : null,
    parentId: folder.parentId ?? null,
    createdAt: folder._creationTime,
  };
}

/** Names and hierarchy for move menus and location labels, without scanning file contents. */
export const catalog = memberQuery({
  args: {},
  returns: v.array(projectSummary),
  handler: async (ctx) =>
    Promise.all(
      (
        await ctx.db
          .query("folders")
          .withIndex("by_team", (q) => q.eq("teamId", ctx.access.team._id))
          .take(2000)
      ).map((folder) => summary(ctx, folder)),
    ),
});

export const projectShortlist = memberQuery({
  args: { search: v.string(), activeId: v.optional(v.string()) },
  returns: v.object({ projects: v.array(projectSummary), hasMore: v.boolean() }),
  handler: async (ctx, { search, activeId }) => {
    const term = search.trim().slice(0, 120);
    const rows = term
      ? await ctx.db
          .query("folders")
          .withSearchIndex("search_project_text", (q) =>
            q.search("searchText", term).eq("teamId", ctx.access.team._id).eq("isProject", true),
          )
          .take(9)
      : await ctx.db
          .query("folders")
          .withIndex("by_team_project", (q) => q.eq("teamId", ctx.access.team._id).eq("isProject", true))
          .order("desc")
          .take(9);
    const shown = rows.slice(0, 8);
    const id = activeId ? ctx.db.normalizeId("folders", activeId) : null;
    if (!term && id && !shown.some((row) => row._id === id)) {
      const active = await ctx.db.get(id);
      if (active?.teamId === ctx.access.team._id && active.isProject) {
        if (shown.length === 8) shown.pop();
        shown.unshift(active);
      }
    }
    return { projects: await Promise.all(shown.map((folder) => summary(ctx, folder))), hasMore: rows.length > 8 };
  },
});

export const projects = memberQuery({
  args: { search: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(projectSummary),
  handler: async (ctx, { search, paginationOpts }) => {
    const term = search.trim().slice(0, 120);
    const query = term
      ? ctx.db
          .query("folders")
          .withSearchIndex("search_project_text", (q) =>
            q.search("searchText", term).eq("teamId", ctx.access.team._id).eq("isProject", true),
          )
      : ctx.db
          .query("folders")
          .withIndex("by_team_project_name", (q) => q.eq("teamId", ctx.access.team._id).eq("isProject", true));
    const page = await query.paginate({ ...paginationOpts, numItems: Math.min(paginationOpts.numItems, 60) });
    return { ...page, page: await Promise.all(page.page.map((folder) => summary(ctx, folder))) };
  },
});

async function allFolders(ctx: QueryCtx, access: Access) {
  return ctx.db
    .query("folders")
    .withIndex("by_team", (q) => q.eq("teamId", access.team._id))
    .collect();
}

/** Every folder with its count of live files, for the Files grid, breadcrumbs and the Move to menu. */
export const all = memberQuery({
  args: {},
  returns: v.array(folderView),
  handler: async (ctx) => {
    const folders = await allFolders(ctx, ctx.access);
    // Each folder counts its own files through the team-and-folder index, so the files at the top of Files (and
    // Scratchpads) are never read, and editing one of them doesn't re-run this for everyone looking at Files.
    const countIn = async (folderId: Id<"folders">) => {
      const files = await ctx.db
        .query("files")
        .withIndex("by_team_folder", (q) => q.eq("teamId", ctx.access.team._id).eq("folderId", folderId))
        .collect();
      return files.filter((file) => file.archivedAt === undefined && !file.isScratchpad).length;
    };
    return Promise.all(
      folders
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(async (folder) => ({
          ...(await summary(ctx, folder)),
          fileCount: await countIn(folder._id),
        })),
    );
  },
});

export const createProject = editorMutation({
  args: { identity: v.string(), parentId: v.optional(v.id("folders")) },
  returns: v.id("folders"),
  handler: async (ctx, { identity, parentId }) => {
    if (parentId) await requireFolder(ctx, ctx.access, parentId);
    let details: ReturnType<typeof projectIdentity>;
    try {
      details = projectIdentity(identity);
    } catch {
      refuse("Enter a project name or a public website domain.");
    }
    return ctx.db.insert("folders", {
      teamId: ctx.access.team._id,
      name: cleanFileName(details.name),
      domain: details.domain,
      searchText: `${cleanFileName(details.name)} ${details.domain ?? ""}`,
      isProject: true,
      parentId,
      createdBy: ctx.access.userId,
    });
  },
});

export const updateProject = editorMutation({
  args: { folderId: v.id("folders"), name: v.string(), domain: v.string() },
  returns: v.null(),
  handler: async (ctx, { folderId, name, domain }) => {
    await requireFolder(ctx, ctx.access, folderId);
    let normalized: string | undefined;
    try {
      normalized = projectDomain(domain);
    } catch {
      refuse("Enter a public website domain, like example.com.");
    }
    await ctx.db.patch(folderId, {
      name: cleanFileName(name),
      domain: normalized,
      isProject: true,
      searchText: `${cleanFileName(name)} ${normalized ?? ""}`,
    });
    return null;
  },
});

export const create = editorMutation({
  args: { name: v.string(), parentId: v.optional(v.id("folders")) },
  returns: v.id("folders"),
  handler: async (ctx, { name, parentId }) => {
    if (parentId) await requireFolder(ctx, ctx.access, parentId);
    return ctx.db.insert("folders", {
      teamId: ctx.access.team._id,
      name: cleanFileName(name),
      parentId,
      createdBy: ctx.access.userId,
    });
  },
});

export const rename = editorMutation({
  args: { folderId: v.id("folders"), name: v.string() },
  returns: v.null(),
  handler: async (ctx, { folderId, name }) => {
    const folder = await requireFolder(ctx, ctx.access, folderId);
    await ctx.db.patch(folderId, {
      name: cleanFileName(name),
      ...(folder.isProject ? { searchText: `${cleanFileName(name)} ${folder.domain ?? ""}` } : {}),
    });
    return null;
  },
});

/** Deployment backfill, continued by the caller until done. */
export const backfillProjectSearch = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({ cursor: v.string(), done: v.boolean(), updated: v.number() }),
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("folders").paginate({ cursor, numItems: 100 });
    let updated = 0;
    for (const folder of page.page) {
      if (!folder.isProject) continue;
      const searchText = `${folder.name} ${folder.domain ?? ""}`;
      if (folder.searchText === searchText) continue;
      await ctx.db.patch(folder._id, { searchText });
      updated++;
    }
    return { cursor: page.continueCursor, done: page.isDone, updated };
  },
});

/**
 * Moves a folder, with everything in it, under another folder (or to the top of Files). A folder can't go inside
 * itself or anything it holds.
 */
export const move = editorMutation({
  args: { folderId: v.id("folders"), parentId: v.optional(v.id("folders")) },
  returns: v.null(),
  handler: async (ctx, { folderId, parentId }) => {
    const folder = await requireFolder(ctx, ctx.access, folderId);
    if (parentId) {
      await requireFolder(ctx, ctx.access, parentId);
      const folders = await allFolders(ctx, ctx.access);
      const parents = new Map(folders.map((row) => [row._id, row.parentId]));
      for (let at: Id<"folders"> | undefined = parentId; at; at = parents.get(at)) {
        if (at === folder._id) refuse("A folder can't move inside itself.");
      }
    }
    await ctx.db.patch(folder._id, { parentId });
    return null;
  },
});

/**
 * Only an empty folder can be deleted, so nothing is lost by accident. Archived files that still point at it come
 * back to the top of Files when unarchived.
 */
export const remove = editorMutation({
  args: { folderId: v.id("folders") },
  returns: v.null(),
  handler: async (ctx, { folderId }) => {
    const folder: Doc<"folders"> = await requireFolder(ctx, ctx.access, folderId);
    const child = await ctx.db
      .query("folders")
      .withIndex("by_team_parent", (q) => q.eq("teamId", folder.teamId).eq("parentId", folder._id))
      .first();
    const files = await ctx.db
      .query("files")
      .withIndex("by_team_folder", (q) => q.eq("teamId", folder.teamId).eq("folderId", folder._id))
      .collect();
    if (child || files.some((file) => file.archivedAt === undefined))
      refuse("Move everything out of the folder first.");
    if (folder.imageStorageId) await ctx.storage.delete(folder.imageStorageId);
    await ctx.db.delete(folder._id);
    return null;
  },
});
