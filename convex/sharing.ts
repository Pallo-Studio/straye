import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, type QueryCtx, query } from "./_generated/server";
import { authComponent } from "./auth";
import { editorMutation, isPaused, memberOn, memberQuery, publicFunction, requireRole } from "./lib/access";
import { randomToken } from "./lib/crypto";
import { requireFile } from "./lib/files";
import { callGateway } from "./lib/gateway";
import { ROOM_TOKEN_TTL_MS, signRoomToken } from "./lib/roomToken";
import { fileAccess } from "./schema";

// Sharing (03 Editor, 6AG-0). Every file has one link, /f/<slug>, with a random slug made the first time someone
// asks for it. Who can open it is per file: team members only, or anyone with the link, read only and signed out.
// A file without its own setting follows the team's default; a Scratchpad stays with its owner unless they share it.

export type FileAccess = typeof fileAccess.type;

export function effectiveAccess(file: Doc<"files">, team: Doc<"teams">): FileAccess {
  if (file.access) return file.access;
  return file.isScratchpad ? "team" : team.defaultFileAccess;
}

export const get = memberQuery({
  args: { fileId: v.id("files") },
  returns: v.object({
    access: fileAccess,
    slug: v.union(v.null(), v.string()),
    canChange: v.boolean(),
    teamName: v.string(),
  }),
  handler: async (ctx, { fileId }) => {
    const file = await requireFile(ctx, ctx.access, fileId);
    return {
      access: effectiveAccess(file, ctx.access.team),
      slug: file.shareSlug ?? null,
      canChange: ctx.access.member.role !== "viewer",
      teamName: ctx.access.team.name,
    };
  },
});

export const setAccess = editorMutation({
  args: { fileId: v.id("files"), access: fileAccess },
  returns: v.null(),
  handler: async (ctx, { fileId, access }) => {
    const file = await requireFile(ctx, ctx.access, fileId);
    const before = effectiveAccess(file, ctx.access.team);
    await ctx.db.patch(file._id, { access });
    // Visitors already in the file go now, not when their pass runs out.
    if (before === "link" && access === "team") {
      await ctx.scheduler.runAfter(0, internal.sharing.closeVisitors, {
        fileId: file._id,
        attempt: 0,
      });
    }
    return null;
  },
});

/** The file's share slug, made on first use. An action, because only actions get real randomness for it. */
export const link = publicFunction(
  action({
    args: { fileId: v.id("files") },
    returns: v.string(),
    handler: async (ctx, { fileId }): Promise<string> => {
      const existing: string | null = await ctx.runQuery(internal.sharing.slugFor, { fileId });
      if (existing) return existing;
      return ctx.runMutation(internal.sharing.claimSlug, { fileId, slug: randomToken(9).replace(/[-_]/g, "x") });
    },
  }),
);

/** Runs with the action's identity: anyone who can open the file can have its link. */
export const slugFor = internalQuery({
  args: { fileId: v.id("files") },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { fileId }) => {
    const access = await requireRole(ctx, "viewer");
    const file = await requireFile(ctx, access, fileId);
    return file.shareSlug ?? null;
  },
});

export const claimSlug = internalMutation({
  args: { fileId: v.id("files"), slug: v.string() },
  returns: v.string(),
  handler: async (ctx, { fileId, slug }) => {
    const file = await ctx.db.get(fileId);
    if (!file) throw new ConvexError({ code: "invalid", message: "That file no longer exists." });
    // Two people asking at once: the first slug wins.
    if (file.shareSlug) return file.shareSlug;
    await ctx.db.patch(file._id, { shareSlug: slug });
    return slug;
  },
});

async function fileBySlug(ctx: QueryCtx, slug: string) {
  if (!/^[\w]{6,40}$/.test(slug)) return null;
  const file = await ctx.db
    .query("files")
    .withIndex("by_share_slug", (q) => q.eq("shareSlug", slug))
    .unique();
  if (!file || file.archivedAt !== undefined) return null;
  const team = await ctx.db.get(file.teamId);
  // A paused workspace's links stop working for everyone, members included, until the controller resumes it.
  return team && !isPaused(team) ? { file, team } : null;
}

/** The file a share link opens for someone outside the team, or null when the link doesn't work for them. */
export async function linkSharedFile(ctx: QueryCtx, slug: string): Promise<Doc<"files"> | null> {
  const found = await fileBySlug(ctx, slug);
  return found && effectiveAccess(found.file, found.team) === "link" ? found.file : null;
}

/**
 * What a share link opens, for anyone, signed in or not: team members get the file's id (the route sends them to
 * the editor), anyone else gets a read-only view when the file is shared with anyone who has the link.
 */
export const resolve = publicFunction(
  query({
    args: { slug: v.string() },
    returns: v.union(
      v.object({ kind: v.literal("member"), fileId: v.id("files") }),
      v.object({ kind: v.literal("public"), name: v.string(), fileId: v.id("files") }),
      v.object({ kind: v.literal("private") }),
      v.object({ kind: v.literal("missing") }),
    ),
    handler: async (ctx, { slug }) => {
      const found = await fileBySlug(ctx, slug);
      if (!found) return { kind: "missing" as const };
      const { file, team } = found;
      // On the file's workspace, whichever one they're working in: the editor route switches them to it.
      const user = await authComponent.safeGetAuthUser(ctx);
      const member = user ? await memberOn(ctx, user._id, team._id) : null;
      const mine = !!member && !isPaused(team) && (!file.isScratchpad || file.ownerId === user?._id);
      if (mine) return { kind: "member" as const, fileId: file._id };
      if (effectiveAccess(file, team) === "link") return { kind: "public" as const, name: file.name, fileId: file._id };
      return { kind: "private" as const };
    },
  }),
);

/** A read-only room pass for someone with the link. Refused the moment the file stops being shared. */
export const publicToken = publicFunction(
  action({
    args: { slug: v.string() },
    returns: v.object({
      token: v.string(),
      role: v.literal("viewer"),
      expiresAt: v.number(),
      fileId: v.string(),
    }),
    handler: async (ctx, { slug }): Promise<{ token: string; role: "viewer"; expiresAt: number; fileId: string }> => {
      const fileId: string | null = await ctx.runQuery(internal.sharing.publicFileId, { slug });
      if (!fileId) throw new ConvexError({ code: "not_allowed", message: "This file isn't shared by link any more." });
      const secret = process.env.ROOM_TOKEN_SECRET?.trim();
      if (!secret)
        throw new ConvexError({ code: "misconfigured", message: "Live sync isn't set up on this deployment." });
      const expiresAt = Date.now() + ROOM_TOKEN_TTL_MS;
      const visitor = `anon:${randomToken(9)}`;
      const token = await signRoomToken(
        { fileId, userId: visitor, name: "Anonymous", role: "viewer", exp: expiresAt },
        secret,
      );
      return { token, role: "viewer" as const, expiresAt, fileId };
    },
  }),
);

export const publicFileId = internalQuery({
  args: { slug: v.string() },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { slug }) => {
    const found = await fileBySlug(ctx, slug);
    if (!found || effectiveAccess(found.file, found.team) !== "link") return null;
    return found.file._id as string;
  },
});

/**
 * Tells the file's shell and page rooms to close their anonymous sockets. Retried a few
 * times; the 10 minute pass is the backstop.
 */
export const closeVisitors = internalAction({
  args: { fileId: v.id("files"), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, { fileId, attempt }) => {
    const result = await callGateway("/api/internal/files/close-visitors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fileId }),
    });
    if (result.kind === "ok") return null;
    console.warn(`[sharing] closing visitors of ${fileId} failed: ${result.reason}`);
    if (result.kind === "retry" && attempt < 4) {
      await ctx.scheduler.runAfter(5_000 * 2 ** attempt, internal.sharing.closeVisitors, {
        fileId,
        attempt: attempt + 1,
      });
    }
    return null;
  },
});
