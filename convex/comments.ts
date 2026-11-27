import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { type Access, guestMutation, guestQuery, hasRole, isGuest, refuse } from "./lib/access";
import { requireFile } from "./lib/files";
import { peopleOf, personRef as person } from "./lib/people";
import { queueMentions } from "./mentions";

// Comments (03 Editor, 82J-0). Threads are pinned to a node on a page; everyone who can open the file can read,
// start, reply to and resolve them, viewers included, so review works without edit access. People edit and delete
// their own comments; admins can delete anyone's. A thread with activity from someone else since you last read it
// is unread.

const MAX_BODY = 4000;
const MAX_THREADS = 500;

export const threadView = v.object({
  _id: v.id("commentThreads"),
  pageId: v.string(),
  nodeId: v.union(v.null(), v.string()),
  offset: v.object({ x: v.number(), y: v.number() }),
  x: v.number(),
  y: v.number(),
  createdAt: v.number(),
  author: person,
  body: v.string(),
  replyCount: v.number(),
  lastActivityAt: v.number(),
  resolved: v.boolean(),
  unread: v.boolean(),
  /** Everyone who wrote in the thread, for the author filter. */
  participants: v.array(v.string()),
});

export const commentView = v.object({
  _id: v.id("comments"),
  author: person,
  body: v.string(),
  mentions: v.array(v.string()),
  createdAt: v.number(),
  editedAt: v.union(v.null(), v.number()),
  mine: v.boolean(),
  canDelete: v.boolean(),
});

function cleanBody(body: string): string {
  const clean = body
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!clean) refuse("Write something first.");
  if (clean.length > MAX_BODY) refuse(`Comments can be up to ${MAX_BODY} characters.`);
  return clean;
}

/** Only real teammates can be mentioned. */
async function cleanMentions(ctx: QueryCtx, access: Access, mentions: string[]): Promise<string[]> {
  const unique = Array.from(new Set(mentions)).slice(0, 20);
  if (!unique.length) return [];
  const members = await ctx.db
    .query("members")
    .withIndex("by_team", (q) => q.eq("teamId", access.team._id))
    .collect();
  const team = new Set(members.map((member) => member.userId));
  return unique.filter((userId) => team.has(userId));
}

async function requireThread(ctx: QueryCtx, access: Access, threadId: Id<"commentThreads">) {
  const thread = await ctx.db.get(threadId);
  if (!thread) refuse("That comment was deleted.");
  const file = await requireFile(ctx, access, thread.fileId);
  return { thread, file };
}

async function markRead(ctx: MutationCtx, userId: string, thread: Doc<"commentThreads">, at = Date.now()) {
  const existing = await ctx.db
    .query("commentReads")
    .withIndex("by_user_thread", (q) => q.eq("userId", userId).eq("threadId", thread._id))
    .unique();
  if (existing) await ctx.db.patch(existing._id, { readAt: at });
  else await ctx.db.insert("commentReads", { userId, threadId: thread._id, fileId: thread.fileId, readAt: at });
}

async function touch(ctx: MutationCtx, thread: Doc<"commentThreads">, userId: string) {
  const now = Date.now();
  await ctx.db.patch(thread._id, { lastActivityAt: now, lastActivityBy: userId });
  // Your own activity never makes a thread unread for you.
  await markRead(ctx, userId, thread, now);
}

// ---- Reading ----

/** Every thread in a file, newest activity first, with the first comment and whether it is unread for the caller. */
export const threads = guestQuery({
  args: { fileId: v.id("files") },
  returns: v.array(threadView),
  handler: async (ctx, { fileId }) => {
    const file = await requireFile(ctx, ctx.access, fileId);
    const rows = await ctx.db
      .query("commentThreads")
      .withIndex("by_file", (q) => q.eq("fileId", file._id))
      .order("desc")
      .take(MAX_THREADS);
    const reads = await ctx.db
      .query("commentReads")
      .withIndex("by_user_file", (q) => q.eq("userId", ctx.access.userId).eq("fileId", file._id))
      .collect();
    const readAt = new Map(reads.map((read) => [read.threadId, read.readAt]));
    const who = await peopleOf(ctx, file.teamId, { hideEmails: isGuest(ctx.access) });
    return Promise.all(
      rows.map(async (thread) => {
        const comments = await ctx.db
          .query("comments")
          .withIndex("by_thread", (q) => q.eq("threadId", thread._id))
          .collect();
        const first = comments[0];
        const unread =
          thread.lastActivityBy !== ctx.access.userId && (readAt.get(thread._id) ?? 0) < thread.lastActivityAt;
        return {
          _id: thread._id,
          pageId: thread.pageId,
          nodeId: thread.nodeId ?? null,
          offset: thread.offset,
          x: thread.x,
          y: thread.y,
          createdAt: thread._creationTime,
          author: await who(thread.createdBy),
          body: first?.body ?? "",
          replyCount: Math.max(0, comments.length - 1),
          lastActivityAt: thread.lastActivityAt,
          resolved: thread.resolvedAt !== undefined,
          unread,
          participants: Array.from(new Set(comments.map((comment) => comment.authorId))),
        };
      }),
    );
  },
});

export const thread = guestQuery({
  args: { threadId: v.id("commentThreads") },
  returns: v.union(v.null(), v.array(commentView)),
  handler: async (ctx, { threadId }) => {
    const row = await ctx.db.get(threadId);
    if (!row) return null;
    const file = await requireFile(ctx, ctx.access, row.fileId);
    const comments = await ctx.db
      .query("comments")
      .withIndex("by_thread", (q) => q.eq("threadId", row._id))
      .collect();
    const who = await peopleOf(ctx, file.teamId, { hideEmails: isGuest(ctx.access) });
    const admin = hasRole(ctx.access.member.role, "admin");
    return Promise.all(
      comments.map(async (comment) => ({
        _id: comment._id,
        author: await who(comment.authorId),
        body: comment.body,
        mentions: comment.mentions,
        createdAt: comment._creationTime,
        editedAt: comment.editedAt ?? null,
        mine: comment.authorId === ctx.access.userId,
        canDelete: comment.authorId === ctx.access.userId || admin,
      })),
    );
  },
});

// ---- Writing (viewers included) ----

export const create = guestMutation({
  args: {
    fileId: v.id("files"),
    pageId: v.string(),
    nodeId: v.optional(v.string()),
    offset: v.object({ x: v.number(), y: v.number() }),
    x: v.number(),
    y: v.number(),
    body: v.string(),
    mentions: v.array(v.string()),
  },
  returns: v.id("commentThreads"),
  handler: async (ctx, args) => {
    const file = await requireFile(ctx, ctx.access, args.fileId);
    const body = cleanBody(args.body);
    const numbers = [args.offset.x, args.offset.y, args.x, args.y];
    if (!numbers.every(Number.isFinite) || args.pageId.length > 64 || (args.nodeId?.length ?? 0) > 64) {
      refuse("That spot can't hold a comment.");
    }
    const now = Date.now();
    const threadId = await ctx.db.insert("commentThreads", {
      fileId: file._id,
      teamId: file.teamId,
      pageId: args.pageId,
      ...(args.nodeId ? { nodeId: args.nodeId } : {}),
      offset: args.offset,
      x: args.x,
      y: args.y,
      createdBy: ctx.access.userId,
      lastActivityAt: now,
      lastActivityBy: ctx.access.userId,
      replyCount: 0,
    });
    const mentions = await cleanMentions(ctx, ctx.access, args.mentions);
    const commentId = await ctx.db.insert("comments", {
      threadId,
      fileId: file._id,
      authorId: ctx.access.userId,
      body,
      mentions,
    });
    await queueMentions(ctx, { _id: commentId, threadId, fileId: file._id, authorId: ctx.access.userId }, mentions);
    const thread = await ctx.db.get(threadId);
    if (thread) await markRead(ctx, ctx.access.userId, thread, now);
    return threadId;
  },
});

export const reply = guestMutation({
  args: { threadId: v.id("commentThreads"), body: v.string(), mentions: v.array(v.string()) },
  returns: v.id("comments"),
  handler: async (ctx, args) => {
    const { thread } = await requireThread(ctx, ctx.access, args.threadId);
    const mentions = await cleanMentions(ctx, ctx.access, args.mentions);
    const id = await ctx.db.insert("comments", {
      threadId: thread._id,
      fileId: thread.fileId,
      authorId: ctx.access.userId,
      body: cleanBody(args.body),
      mentions,
    });
    await queueMentions(
      ctx,
      { _id: id, threadId: thread._id, fileId: thread.fileId, authorId: ctx.access.userId },
      mentions,
    );
    await ctx.db.patch(thread._id, { replyCount: thread.replyCount + 1 });
    await touch(ctx, thread, ctx.access.userId);
    return id;
  },
});

export const edit = guestMutation({
  args: { commentId: v.id("comments"), body: v.string(), mentions: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const comment = await ctx.db.get(args.commentId);
    if (!comment) refuse("That comment was deleted.");
    await requireThread(ctx, ctx.access, comment.threadId);
    if (comment.authorId !== ctx.access.userId) refuse("You can only edit your own comments.");
    const mentions = await cleanMentions(ctx, ctx.access, args.mentions);
    await ctx.db.patch(comment._id, { body: cleanBody(args.body), mentions, editedAt: Date.now() });
    // Only people the edit newly mentions hear about it.
    await queueMentions(
      ctx,
      comment,
      mentions.filter((userId) => !comment.mentions.includes(userId)),
    );
    return null;
  },
});

/** Deletes a comment. Deleting the first comment deletes its whole thread: the replies make no sense without it. */
export const remove = guestMutation({
  args: { commentId: v.id("comments") },
  returns: v.object({ threadDeleted: v.boolean() }),
  handler: async (ctx, { commentId }) => {
    const comment = await ctx.db.get(commentId);
    if (!comment) return { threadDeleted: false };
    const { thread } = await requireThread(ctx, ctx.access, comment.threadId);
    if (comment.authorId !== ctx.access.userId && !hasRole(ctx.access.member.role, "admin")) {
      refuse("You can only delete your own comments.");
    }
    const comments = await ctx.db
      .query("comments")
      .withIndex("by_thread", (q) => q.eq("threadId", thread._id))
      .collect();
    if (comments[0]?._id === comment._id) {
      await deleteThread(ctx, thread._id);
      return { threadDeleted: true };
    }
    await ctx.db.delete(comment._id);
    await ctx.db.patch(thread._id, { replyCount: Math.max(0, thread.replyCount - 1) });
    return { threadDeleted: false };
  },
});

export const setResolved = guestMutation({
  args: { threadId: v.id("commentThreads"), resolved: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { threadId, resolved }) => {
    const { thread } = await requireThread(ctx, ctx.access, threadId);
    if (resolved === (thread.resolvedAt !== undefined)) return null;
    await ctx.db.patch(
      thread._id,
      resolved
        ? { resolvedAt: Date.now(), resolvedBy: ctx.access.userId }
        : { resolvedAt: undefined, resolvedBy: undefined },
    );
    await touch(ctx, thread, ctx.access.userId);
    return null;
  },
});

/** Moves a pin: onto another node (at an offset from its top left), or to a spot on the page. */
export const move = guestMutation({
  args: {
    threadId: v.id("commentThreads"),
    nodeId: v.optional(v.string()),
    offset: v.object({ x: v.number(), y: v.number() }),
    x: v.number(),
    y: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { thread } = await requireThread(ctx, ctx.access, args.threadId);
    if (thread.createdBy !== ctx.access.userId && !hasRole(ctx.access.member.role, "admin")) {
      refuse("Only the person who started a thread can move it.");
    }
    if (![args.offset.x, args.offset.y, args.x, args.y].every(Number.isFinite) || (args.nodeId?.length ?? 0) > 64) {
      refuse("That spot can't hold a comment.");
    }
    await ctx.db.patch(thread._id, { nodeId: args.nodeId, offset: args.offset, x: args.x, y: args.y });
    return null;
  },
});

export const setRead = guestMutation({
  args: { threadId: v.id("commentThreads"), read: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { threadId, read }) => {
    const { thread } = await requireThread(ctx, ctx.access, threadId);
    // Unread goes back to just before the latest activity; if that was your own, it reads as someone else's.
    if (read) await markRead(ctx, ctx.access.userId, thread);
    else {
      await markRead(ctx, ctx.access.userId, thread, thread.lastActivityAt - 1);
      if (thread.lastActivityBy === ctx.access.userId) await ctx.db.patch(thread._id, { lastActivityBy: "" });
    }
    return null;
  },
});

export async function deleteThread(ctx: MutationCtx, threadId: Id<"commentThreads">) {
  const comments = await ctx.db
    .query("comments")
    .withIndex("by_thread", (q) => q.eq("threadId", threadId))
    .collect();
  for (const comment of comments) await ctx.db.delete(comment._id);
  const reads = await ctx.db
    .query("commentReads")
    .withIndex("by_thread", (q) => q.eq("threadId", threadId))
    .collect();
  for (const read of reads) await ctx.db.delete(read._id);
  await ctx.db.delete(threadId);
}

/** A deleted file takes its comments, and any mention emails still waiting, with it. */
export async function deleteFileComments(ctx: MutationCtx, fileId: Id<"files">) {
  const notices = await ctx.db
    .query("mentionNotices")
    .withIndex("by_file", (q) => q.eq("fileId", fileId))
    .collect();
  for (const notice of notices) await ctx.db.delete(notice._id);
  const threads = await ctx.db
    .query("commentThreads")
    .withIndex("by_file", (q) => q.eq("fileId", fileId))
    .collect();
  for (const thread of threads) await deleteThread(ctx, thread._id);
}
