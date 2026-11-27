import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, type MutationCtx } from "./_generated/server";
import { type MentionItem, mentionEmail } from "./emails/mention";
import { memberOn, membershipsOf } from "./lib/access";
import { deliverLink } from "./lib/delivery";
import { siteUrl } from "./lib/env";
import { visibleFile } from "./lib/files";

// Emails for @mentions. Each mention is queued as a notice; the first one for a person starts a short window, and
// when it closes everything queued for them goes out as one email. Authors are never emailed about their own
// comments, and someone who can't open the file (another person's Scratchpad) is never emailed about it.

export const MENTION_WINDOW_MS = 60_000;

/** Queues emails for the people newly mentioned in a comment. */
export async function queueMentions(
  ctx: MutationCtx,
  comment: { _id: Id<"comments">; threadId: Id<"commentThreads">; fileId: Id<"files">; authorId: string },
  userIds: string[],
) {
  for (const userId of new Set(userIds)) {
    if (userId === comment.authorId) continue;
    const already = await ctx.db
      .query("mentionNotices")
      .withIndex("by_comment", (q) => q.eq("commentId", comment._id))
      .collect();
    if (already.some((notice) => notice.userId === userId)) continue;
    const waiting = await ctx.db
      .query("mentionNotices")
      .withIndex("by_user_sent", (q) => q.eq("userId", userId).eq("sentAt", undefined))
      .first();
    await ctx.db.insert("mentionNotices", {
      userId,
      fileId: comment.fileId,
      threadId: comment.threadId,
      commentId: comment._id,
      authorId: comment.authorId,
    });
    // The first mention in a window schedules the email; later ones ride along.
    if (!waiting) await ctx.scheduler.runAfter(MENTION_WINDOW_MS, internal.mentions.send, { userId });
  }
}

/** Takes a person's queued mentions, marks them sent, and says what to put in the email. */
export const take = internalMutation({
  args: { userId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      to: v.string(),
      items: v.array(v.object({ authorName: v.string(), fileName: v.string(), body: v.string(), url: v.string() })),
    }),
  ),
  handler: async (ctx, { userId }) => {
    const notices = await ctx.db
      .query("mentionNotices")
      .withIndex("by_user_sent", (q) => q.eq("userId", userId).eq("sentAt", undefined))
      .collect();
    if (!notices.length) return null;
    const now = Date.now();
    for (const notice of notices) await ctx.db.patch(notice._id, { sentAt: now });
    // Someone can be on several workspaces: each mention is checked against their membership where the file is.
    const memberships = await membershipsOf(ctx, userId);
    const first = memberships[0];
    if (!first) return null;
    const items: MentionItem[] = [];
    for (const notice of notices) {
      const [file, comment, thread] = await Promise.all([
        ctx.db.get(notice.fileId),
        ctx.db.get(notice.commentId),
        ctx.db.get(notice.threadId),
      ]);
      if (!file || !comment || !thread) continue;
      // Deleted since, or not theirs to open (lib/files.ts visibleFile, with their membership on its workspace).
      const member = memberships.find((row) => row.teamId === file.teamId);
      const team = member ? await ctx.db.get(file.teamId) : null;
      if (!member || !team || !(await visibleFile(ctx, { userId, member, team }, file._id))) continue;
      const author = await memberOn(ctx, notice.authorId, file.teamId);
      items.push({
        authorName: author?.name ?? "Someone",
        fileName: file.name,
        body: comment.body,
        url: `${siteUrl()}/file/${file._id}#comment-${thread._id}`,
      });
    }
    // One address per account: the member rows copy it from the same sign-in.
    return items.length ? { to: first.email, items } : null;
  },
});

export const send = internalAction({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const batch = await ctx.runMutation(internal.mentions.take, { userId });
    if (!batch) return null;
    const email = mentionEmail(batch.items);
    await deliverLink(ctx, "mention", { to: batch.to, ...email }, batch.items.map((item) => item.url).join(" "));
    return null;
  },
});
