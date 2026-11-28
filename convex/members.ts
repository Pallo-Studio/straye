import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { revokeOAuth } from "./agentGrants";
import { dropGrants } from "./guests";
import {
  type Access,
  controllerOver,
  guestMutation,
  guestQuery,
  isGuest,
  memberQuery,
  orgAdminMutation,
  refuse,
} from "./lib/access";
import { recordEvent } from "./lib/events";
import { requireSeat, seatRole } from "./lib/features";
import { ensureScratchpad } from "./lib/files";
import { role } from "./schema";

const SEEN_EVERY = 60_000;

/** Records the caller as seen now, at most once a minute, in memberSeen (schema.ts says why not on the member). */
async function markSeen(ctx: MutationCtx, access: Access) {
  const now = Date.now();
  const row = await ctx.db
    .query("memberSeen")
    .withIndex("by_member", (q) => q.eq("memberId", access.member._id))
    .unique();
  const last = Math.max(access.member.lastSeenAt, row?.lastSeenAt ?? 0);
  if (now - last <= SEEN_EVERY) return;
  if (row) await ctx.db.patch(row._id, { lastSeenAt: now });
  else await ctx.db.insert("memberSeen", { teamId: access.team._id, memberId: access.member._id, lastSeenAt: now });
}

export const memberView = v.object({
  _id: v.id("members"),
  userId: v.string(),
  name: v.string(),
  email: v.string(),
  role,
  lastSeenAt: v.number(),
  isMe: v.boolean(),
  /** Controller staff placed here by the controller: client admins can't change or remove them. */
  pinned: v.boolean(),
});

/** A workspace's members, admins first, without its guests. Shared with organisations.members, where the controller reads any client's. */
export async function listMembers(ctx: QueryCtx, access: Access): Promise<(typeof memberView.type)[]> {
  const members = await ctx.db
    .query("members")
    .withIndex("by_team", (q) => q.eq("teamId", access.team._id))
    .collect();
  const seen = await ctx.db
    .query("memberSeen")
    .withIndex("by_team", (q) => q.eq("teamId", access.team._id))
    .collect();
  const seenAt = new Map(seen.map((row) => [row.memberId, row.lastSeenAt]));
  const rank = { admin: 0, editor: 1, viewer: 2, guest: 3 } as const;
  // Guests are listed apart, with what they can see (guests.list).
  return members
    .filter((member) => member.role !== "guest")
    .sort((a, b) => rank[a.role] - rank[b.role] || a.name.localeCompare(b.name))
    .map((member) => ({
      _id: member._id,
      userId: member.userId,
      name: member.name,
      email: member.email,
      role: member.role,
      lastSeenAt: Math.max(member.lastSeenAt, seenAt.get(member._id) ?? 0),
      isMe: member.userId === access.userId,
      pinned: member.pinned === true,
    }));
}

export const list = memberQuery({
  args: {},
  returns: v.array(memberView),
  handler: async (ctx) => listMembers(ctx, ctx.access),
});

/**
 * The app's heartbeat while someone has it open and in view (dashboard and editor alike), so "Last seen" means
 * last seen, not last on the dashboard. Writes at most once a minute per person.
 */
export const seen = guestMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await markSeen(ctx, ctx.access);
    return null;
  },
});

/** Called when the dashboard opens: records "last seen" and makes sure the Scratchpad exists. */
export const touch = guestMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await markSeen(ctx, ctx.access);
    // Guests have no Scratchpad: they only see what was shared with them.
    if (!isGuest(ctx.access)) await ensureScratchpad(ctx, ctx.access.team._id, ctx.access.userId);
    return null;
  },
});

async function admins(ctx: MutationCtx, member: Doc<"members">) {
  return ctx.db
    .query("members")
    .withIndex("by_team_role", (q) => q.eq("teamId", member.teamId).eq("role", "admin"))
    .collect();
}

/**
 * A member of the workspace being managed, who the caller may change. Controller staff pinned to a client
 * workspace are off limits to its own admins: only a controller changes or removes them.
 */
async function teammate(ctx: MutationCtx & { access: Access }, memberId: Id<"members">) {
  const member = await ctx.db.get(memberId);
  if (!member || member.teamId !== ctx.access.team._id) refuse("They're no longer on the team.");
  if (member.pinned && !(await controllerOver(ctx, ctx.access.userId, ctx.access.team))) {
    refuse(`${member.name} is here for the team that manages this workspace. Only that team can change it.`);
  }
  return member;
}

const actorOf = (access: Access) => ({ userId: access.userId, name: access.member.name });

export const changeRole = orgAdminMutation({
  args: { memberId: v.id("members"), role },
  returns: v.null(),
  handler: async (ctx, args) => {
    const member = await teammate(ctx, args.memberId);
    if (member.role === args.role) return null;
    if (member.userId === ctx.access.userId) {
      refuse("You cannot demote yourself. Add another admin first if you need to change your role.");
    }
    if (member.role === "admin" && (await admins(ctx, member)).length <= 1) refuse("You're the last admin.");
    // A role that takes a seat (a guest made a member; on a billed workspace, a viewer made an editor) needs one.
    if (!seatRole(ctx.access.team, member.role)) await requireSeat(ctx, ctx.access.team, args.role, member.email);
    await ctx.db.patch(member._id, { role: args.role });
    // A guest made a member sees everything now, so their shares have nothing left to do.
    if (member.role === "guest" && args.role !== "guest") await dropGrants(ctx, member.userId, member.teamId);
    await recordEvent(ctx, {
      teamId: member.teamId,
      kind: "member.role_changed",
      actor: actorOf(ctx.access),
      subject: member.name,
      detail: args.role,
    });
    return null;
  },
});

export const remove = orgAdminMutation({
  args: { memberId: v.id("members") },
  returns: v.null(),
  handler: async (ctx, { memberId }) => {
    const member = await teammate(ctx, memberId);
    if (member.userId === ctx.access.userId) refuse("You can't remove yourself from the team.");
    if (member.role === "admin" && (await admins(ctx, member)).length <= 1) refuse("You're the last admin.");
    await ctx.db.delete(member._id);
    await dropGrants(ctx, member.userId, member.teamId);
    await recordEvent(ctx, {
      teamId: member.teamId,
      kind: "member.removed",
      actor: actorOf(ctx.access),
      subject: member.name,
    });
    // Their workspace choice moves on to another of theirs, if they have one (lib/access.ts falls back anyway).
    const choice = await ctx.db
      .query("workspaceChoices")
      .withIndex("by_user", (q) => q.eq("userId", member.userId))
      .unique();
    if (choice?.teamId === member.teamId) await ctx.db.delete(choice._id);
    for (const row of await ctx.db
      .query("memberSeen")
      .withIndex("by_member", (q) => q.eq("memberId", member._id))
      .collect())
      await ctx.db.delete(row._id);
    // Their favorites and Recents go with them. Their files stay with the team; their Scratchpad stays hidden with them.
    const favorites = await ctx.db
      .query("favorites")
      .withIndex("by_user", (q) => q.eq("userId", member.userId))
      .collect();
    for (const favorite of favorites) await ctx.db.delete(favorite._id);
    const opens = await ctx.db
      .query("opens")
      .withIndex("by_user_team_opened", (q) => q.eq("userId", member.userId).eq("teamId", member.teamId))
      .collect();
    for (const open of opens) await ctx.db.delete(open._id);
    // Agents they connected by signing in go too. Their access keys already stop on their own (keyAccess checks
    // the creator is still on the team); OAuth tokens are deleted outright, so no refresh can revive them.
    await revokeOAuth(ctx, { teamId: member.teamId, userId: member.userId });
    return null;
  },
});

/**
 * Who can be @mentioned in a file's comments, for the picker: everyone on the workspace by name, guests marked.
 * No addresses, so guests can use it too.
 */
export const mentionable = guestQuery({
  args: {},
  returns: v.array(v.object({ userId: v.string(), name: v.string(), guest: v.boolean() })),
  handler: async (ctx) => {
    const members = await ctx.db
      .query("members")
      .withIndex("by_team", (q) => q.eq("teamId", ctx.access.team._id))
      .collect();
    return members
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((member) => ({ userId: member.userId, name: member.name, guest: member.role === "guest" }));
  },
});
