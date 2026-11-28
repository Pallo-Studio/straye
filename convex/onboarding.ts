import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, mutation, query } from "./_generated/server";
import { authComponent } from "./auth";
import { chooseWorkspace, forbidden, memberOn, publicFunction, refuse } from "./lib/access";
import { sha256Hex } from "./lib/crypto";
import { openSignUp } from "./lib/env";
import { recordEvent } from "./lib/events";
import { requireSeat } from "./lib/features";
import { ensureScratchpad } from "./lib/files";
import { isLive, liveInvitesFor } from "./lib/invites";
import { billingOn, PLAN_LIMITS } from "./lib/plans";
import { cleanName, nameFromEmail, normalizeEmail } from "./lib/text";
import { role } from "./schema";

/**
 * Spends a live invite: membership with the invited role in the invite's workspace, and the person's Scratchpad
 * there. Someone already on that workspace keeps their row. The joined workspace becomes the one they work in.
 */
export async function join(
  ctx: MutationCtx,
  invite: Doc<"invites">,
  user: { userId: string; email: string; name: string },
) {
  const now = Date.now();
  const existing = await memberOn(ctx, user.userId, invite.teamId);
  const name = cleanName(user.name) || nameFromEmail(user.email);
  if (!existing && invite.role !== "guest") {
    // The invite held a seat; this only refuses when the limit was lowered after it went out.
    const team = await ctx.db.get(invite.teamId);
    if (team) await requireSeat(ctx, team, user.email);
  }
  if (!existing) {
    await ctx.db.insert("members", {
      teamId: invite.teamId,
      userId: user.userId,
      email: user.email,
      name,
      role: invite.role,
      lastSeenAt: now,
    });
    await recordEvent(ctx, {
      teamId: invite.teamId,
      kind: "member.joined",
      actor: { userId: user.userId, name },
      detail: invite.role,
    });
  }
  await ctx.db.patch(invite._id, { acceptedAt: now });
  if (invite.role === "guest") {
    // Guests get what the invite shared, and no Scratchpad: they have nowhere of their own here.
    if (invite.grant && (invite.grant.folderId || invite.grant.fileId)) {
      await ctx.db.insert("grants", {
        teamId: invite.teamId,
        userId: user.userId,
        ...(invite.grant.folderId ? { folderId: invite.grant.folderId } : {}),
        ...(invite.grant.fileId ? { fileId: invite.grant.fileId } : {}),
        grantedBy: invite.invitedBy ?? "system",
        ...(invite.grantExpiresAt !== undefined ? { expiresAt: invite.grantExpiresAt } : {}),
      });
    }
  } else {
    await ensureScratchpad(ctx, invite.teamId, user.userId);
  }
  await chooseWorkspace(ctx, user.userId, invite.teamId);
}

/**
 * Runs right after Better Auth creates the account (auth.ts, user.create.after). The sign-up gate already proved a
 * live invite exists; this spends every live invite for the address, so someone invited to two workspaces joins
 * both. The first invite's workspace (the one the sign-up link was most likely for) is where they land.
 */
export const acceptInvite = internalMutation({
  args: { userId: v.string(), email: v.string(), name: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, email, name }) => {
    const invites = await liveInvitesFor(ctx, email);
    const joined: typeof invites = [];
    for (const invite of [...invites].reverse()) {
      // A workspace now over its seat limit is skipped rather than failing the new account; its invite stays
      // pending and the person can join from the switcher once a seat frees up.
      try {
        await join(ctx, invite, { userId, email, name });
        joined.push(invite);
      } catch {}
    }
    const first = invites.find((invite) => joined.includes(invite));
    if (first) await chooseWorkspace(ctx, userId, first.teamId);
    return null;
  },
});

/** The name a new account's own workspace starts with: "Maya's workspace", from the first word of their name. */
export function personalWorkspaceName(name: string, email: string): string {
  const first = (cleanName(name) || nameFromEmail(email)).split(/\s+/)[0] || "My";
  return `${first}'s workspace`.slice(0, 60);
}

/**
 * Runs right after Better Auth creates an account made without an invite (auth.ts, user.create.after): a workspace
 * of its own, with the person as its admin and their Scratchpad in it. It can't be used until the address is
 * confirmed (lib/access.ts getAccess). Invites for the address are offered once it is (pendingForMe).
 */
export const createPersonalWorkspace = internalMutation({
  args: { userId: v.string(), email: v.string(), name: v.string() },
  returns: v.id("teams"),
  handler: async (ctx, { userId, email, name }) => {
    const now = Date.now();
    const memberName = cleanName(name) || nameFromEmail(email);
    const teamId = await ctx.db.insert("teams", {
      name: personalWorkspaceName(name, email),
      defaultFileAccess: "team",
      kind: "controller",
      createdBy: userId,
      // The Free plan's seats where billing is on; a paid plan raises it (convex/billing.ts). No limit otherwise.
      ...(billingOn() ? { seatLimit: PLAN_LIMITS.free.seats } : {}),
    });
    await ctx.db.insert("members", { teamId, userId, email, name: memberName, role: "admin", lastSeenAt: now });
    await recordEvent(ctx, { teamId, kind: "member.joined", actor: { userId, name: memberName }, detail: "admin" });
    await ensureScratchpad(ctx, teamId, userId);
    await chooseWorkspace(ctx, userId, teamId);
    return teamId;
  },
});

// Someone who already has an account (removed earlier, then invited again, or invited to a second workspace) can't
// sign up a second time. Once signed in, the "no team" screen and the workspace switcher find their invites by
// address and let them join with one click.

const pendingInvite = v.object({
  inviteId: v.id("invites"),
  teamId: v.id("teams"),
  teamName: v.string(),
  role,
  inviterName: v.union(v.null(), v.string()),
});

/** Live invites for the signed-in person's address, to workspaces they aren't on yet, newest first. */
export async function pendingInvitesFor(ctx: Parameters<typeof memberOn>[0], userId: string, email: string) {
  const out: (typeof pendingInvite.type)[] = [];
  for (const invite of await liveInvitesFor(ctx, normalizeEmail(email))) {
    if (await memberOn(ctx, userId, invite.teamId)) continue;
    const team = await ctx.db.get(invite.teamId);
    if (!team) continue;
    out.push({
      inviteId: invite._id,
      teamId: team._id,
      teamName: team.name,
      role: invite.role,
      inviterName: invite.inviterName ?? null,
    });
  }
  return out;
}

export const pendingForMe = publicFunction(
  query({
    args: {},
    returns: v.array(pendingInvite),
    handler: async (ctx) => {
      const user = await authComponent.safeGetAuthUser(ctx);
      // Invites go to an address: they are offered once the account has shown it owns that address.
      if (!user?.emailVerified) return [];
      return pendingInvitesFor(ctx, user._id, user.email);
    },
  }),
);

/**
 * Joins from one pending invite: named by id (the switcher), by the token in its link (the join page, for someone
 * who already has an account), or the newest for the address when neither is given.
 */
export const acceptPending = publicFunction(
  mutation({
    args: { inviteId: v.optional(v.id("invites")), token: v.optional(v.string()) },
    returns: v.id("teams"),
    handler: async (ctx, { inviteId, token }): Promise<Id<"teams">> => {
      const user = await authComponent.safeGetAuthUser(ctx);
      if (!user) forbidden();
      if (!user.emailVerified) refuse("Confirm your email first. We sent you a link when you signed up.");
      const email = normalizeEmail(user.email);
      const tokenHash = token ? await sha256Hex(token) : null;
      const invite = inviteId
        ? await ctx.db.get(inviteId)
        : tokenHash
          ? await ctx.db
              .query("invites")
              .withIndex("by_token", (q) => q.eq("tokenHash", tokenHash))
              .unique()
          : ((await liveInvitesFor(ctx, email))[0] ?? null);
      if (!invite || invite.email !== email || !isLive(invite)) {
        refuse("That invite has expired. Ask an admin to send a new one.");
      }
      await join(ctx, invite, { userId: user._id, email, name: user.name });
      return invite.teamId;
    },
  }),
);

/** Whether anyone may make an account here, for the sign-in page's footer and the sign-up page. */
export const signUpMode = publicFunction(
  query({
    args: {},
    returns: v.object({ open: v.boolean() }),
    handler: async () => ({ open: openSignUp() }),
  }),
);
