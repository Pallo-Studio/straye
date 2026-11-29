import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { type Controller, controllerMutation, controllerQuery, memberOn, refuse, teamKind } from "./lib/access";
import { recordEvent } from "./lib/events";
import { cleanFileName } from "./lib/files";
import { holdRoomForCopies } from "./lib/storage";
import { enterAs } from "./organisations";
import { deleteFileForGood } from "./purge";

// Moving and copying files between workspaces, for controller admins (the controller). A move hands the file itself
// to the other workspace: its doc, images and rooms are keyed by the file, not the workspace, so they stay put,
// and only the rows that name a workspace change. A copy is a new file in the other workspace, filled from the
// original's docs as Duplicate does (docClone.cloneFile), images and card picture copied to its own.

const MAX_BATCH = 50;

/** A workspace the controller may move or copy into or out of: its own team, or a client it manages. */
async function workspaceFor(ctx: QueryCtx, controller: Controller, teamId: Id<"teams">): Promise<Doc<"teams">> {
  const team = await ctx.db.get(teamId);
  const ours =
    team &&
    (team._id === controller.team._id || (teamKind(team) === "client" && team.managedBy === controller.team._id));
  if (!team || !ours) refuse("That workspace isn't one your team manages.");
  if (team.deleteAt !== undefined) refuse(`${team.name} is being deleted, so nothing can move into or out of it.`);
  return team;
}

async function filesToTransfer(ctx: QueryCtx, controller: Controller, fileIds: Id<"files">[], target: Doc<"teams">) {
  const unique = [...new Set(fileIds)];
  if (unique.length === 0) refuse("Pick at least one file.");
  if (unique.length > MAX_BATCH) refuse(`Move or copy up to ${MAX_BATCH} files at a time.`);
  const files: { file: Doc<"files">; from: Doc<"teams"> }[] = [];
  for (const fileId of unique) {
    const file = await ctx.db.get(fileId);
    if (!file) refuse("One of those files no longer exists.");
    const from = await workspaceFor(ctx, controller, file.teamId);
    if (from._id === target._id) refuse(`${file.name} is already in ${target.name}.`);
    // Someone's Scratchpad is theirs alone, wherever it is.
    if (file.isScratchpad && file.ownerId !== controller.userId) refuse("That file no longer exists.");
    files.push({ file, from });
  }
  return files;
}

const actorOf = (controller: Controller) => ({ userId: controller.userId, name: controller.member.name });

export const destinationView = v.object({
  teamId: v.id("teams"),
  name: v.string(),
  kind: v.union(v.literal("controller"), v.literal("client")),
  /** Whether the caller is on it, so the app can offer to open what lands there. */
  member: v.boolean(),
});

/** Every workspace files can go to: the controller's own, then the client organisations, by name. */
export const destinations = controllerQuery({
  args: {},
  returns: v.array(destinationView),
  handler: async (ctx) => {
    const clients = await ctx.db
      .query("teams")
      .withIndex("by_manager", (q) => q.eq("managedBy", ctx.controller.team._id))
      .collect();
    const out: (typeof destinationView.type)[] = [];
    for (const team of [ctx.controller.team, ...clients.sort((a, b) => a.name.localeCompare(b.name))]) {
      if (team.deleteAt !== undefined) continue;
      out.push({
        teamId: team._id,
        name: team.name,
        kind: teamKind(team),
        member: (await memberOn(ctx, ctx.controller.userId, team._id)) !== null,
      });
    }
    return out;
  },
});

/** Hands one file and everything that names its workspace to another workspace. */
async function moveOne(ctx: MutationCtx, file: Doc<"files">, target: Doc<"teams">) {
  const teamId = target._id;
  const targetMembers = new Set(
    (
      await ctx.db
        .query("members")
        .withIndex("by_team", (q) => q.eq("teamId", teamId))
        .collect()
    ).map((member) => member.userId),
  );
  // The file lands at the top of the other workspace's Files: its folder stays behind.
  await ctx.db.patch(file._id, { teamId, folderId: undefined });
  for (const row of await ctx.db
    .query("versions")
    .withIndex("by_file", (q) => q.eq("fileId", file._id))
    .collect())
    await ctx.db.patch(row._id, { teamId });
  for (const row of await ctx.db
    .query("commentThreads")
    .withIndex("by_file", (q) => q.eq("fileId", file._id))
    .collect())
    await ctx.db.patch(row._id, { teamId });
  for (const row of await ctx.db
    .query("libraries")
    .withIndex("by_file", (q) => q.eq("fileId", file._id))
    .collect())
    await ctx.db.patch(row._id, { teamId });
  for (const row of await ctx.db
    .query("libraryVersions")
    .withIndex("by_file", (q) => q.eq("fileId", file._id))
    .collect())
    await ctx.db.patch(row._id, { teamId });
  // A library shared out of the old workspace isn't that workspace's to share any more.
  for (const row of await ctx.db
    .query("teamShares")
    .withIndex("by_library", (q) => q.eq("libraryFileId", file._id))
    .collect())
    await ctx.db.delete(row._id);
  // Guests of the old workspace saw it through their grants there; those don't carry over.
  for (const row of await ctx.db
    .query("grants")
    .withIndex("by_file", (q) => q.eq("fileId", file._id))
    .collect())
    await ctx.db.delete(row._id);
  // Recents and favorites follow the people who are on both workspaces; the rest lose them.
  for (const row of await ctx.db
    .query("opens")
    .withIndex("by_file", (q) => q.eq("fileId", file._id))
    .collect()) {
    if (targetMembers.has(row.userId)) await ctx.db.patch(row._id, { teamId });
    else await ctx.db.delete(row._id);
  }
  for (const row of await ctx.db
    .query("favorites")
    .withIndex("by_file", (q) => q.eq("fileId", file._id))
    .collect()) {
    if (!targetMembers.has(row.userId)) await ctx.db.delete(row._id);
  }
  // MCP tools default to "the file you're looking at": nobody in the old workspace is looking at this one now.
  for (const row of await ctx.db
    .query("editorFocus")
    .withIndex("by_file", (q) => q.eq("fileId", file._id))
    .collect())
    await ctx.db.delete(row._id);
}

export const move = controllerMutation({
  args: { fileIds: v.array(v.id("files")), teamId: v.id("teams") },
  returns: v.object({ moved: v.number(), teamName: v.string(), member: v.boolean() }),
  handler: async (ctx, { fileIds, teamId }) => {
    const target = await workspaceFor(ctx, ctx.controller, teamId);
    const files = await filesToTransfer(ctx, ctx.controller, fileIds, target);
    for (const { file } of files) {
      if (file.isScratchpad) refuse("A Scratchpad stays where it is. Copy it instead.");
    }
    for (const { file, from } of files) {
      await moveOne(ctx, file, target);
      await recordEvent(ctx, {
        teamId: target._id,
        kind: "file.moved",
        actor: actorOf(ctx.controller),
        subject: file.name,
        detail: from.name,
      });
    }
    return {
      moved: files.length,
      teamName: target.name,
      member: (await memberOn(ctx, ctx.controller.userId, target._id)) !== null,
    };
  },
});

/**
 * Makes the copies' rows in the other workspace; the browser then fills each from its original with a room pass
 * for both (rooms.token follows membership of each file's own workspace). Copying needs those passes, so a
 * controller not yet on either workspace is placed there as controller staff, as "Open as staff" would, without
 * switching them away from where they are.
 */
export const copy = controllerMutation({
  args: { fileIds: v.array(v.id("files")), teamId: v.id("teams") },
  returns: v.object({
    copies: v.array(v.object({ id: v.id("files"), from: v.id("files") })),
    teamName: v.string(),
  }),
  handler: async (ctx, { fileIds, teamId }) => {
    const target = await workspaceFor(ctx, ctx.controller, teamId);
    const files = await filesToTransfer(ctx, ctx.controller, fileIds, target);
    const needs = new Map<Id<"teams">, Doc<"teams">>([[target._id, target]]);
    for (const { from } of files) needs.set(from._id, from);
    for (const team of needs.values()) {
      if (team._id === ctx.controller.team._id) continue;
      if (!(await memberOn(ctx, ctx.controller.userId, team._id))) {
        await enterAs(ctx, ctx.controller, team, { switchTo: false });
      }
    }
    const now = Date.now();
    const copies: { id: Id<"files">; from: Id<"files"> }[] = [];
    for (const { file, from } of files) {
      const id = await ctx.db.insert("files", {
        teamId: target._id,
        name: cleanFileName(file.isScratchpad ? `${file.name} from ${from.name}` : file.name),
        createdBy: ctx.controller.userId,
        lastEditedAt: now,
        isScratchpad: false,
        thumbnailKey: file.thumbnailKey,
        ...(file.thumbnailAt !== undefined ? { thumbnailAt: file.thumbnailAt } : {}),
        ...(file.thumbnailFormat !== undefined ? { thumbnailFormat: file.thumbnailFormat } : {}),
      });
      copies.push({ id, from: file._id });
      await ctx.scheduler.runAfter(0, internal.docClone.cloneFile, { from: file._id, to: id });
      await recordEvent(ctx, {
        teamId: target._id,
        kind: "file.copied",
        actor: actorOf(ctx.controller),
        subject: file.name,
        detail: from.name,
      });
    }
    // Refused when the copies' images don't fit, which undoes them.
    await holdRoomForCopies(ctx, copies, target);
    return { copies, teamName: target.name };
  },
});

/** How long after a copy is made its maker may take it back as failed. */
const DISCARD_WINDOW_MS = 10 * 60 * 1000;

/**
 * Takes back copies whose design didn't come across (the browser's fill failed), so a failed copy doesn't leave an
 * empty file in the other workspace. Only the caller's own copies from the last few minutes that nobody has edited,
 * so it can never delete anyone's work.
 */
export const discard = controllerMutation({
  args: { fileIds: v.array(v.id("files")) },
  returns: v.number(),
  handler: async (ctx, { fileIds }) => {
    let removed = 0;
    const now = Date.now();
    for (const fileId of new Set(fileIds)) {
      const file = await ctx.db.get(fileId);
      if (!file || file.createdBy !== ctx.controller.userId || file.isScratchpad) continue;
      if (now - file._creationTime > DISCARD_WINDOW_MS || file.lastEditedBy !== undefined) continue;
      await workspaceFor(ctx, ctx.controller, file.teamId);
      await deleteFileForGood(ctx, file);
      removed++;
    }
    return removed;
  },
});
