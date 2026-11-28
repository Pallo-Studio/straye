import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { type ActionCtx, action, internalMutation, internalQuery, type MutationCtx, query } from "./_generated/server";
import { inviteEmail } from "./emails/invite";
import { orgAccess, orgAdminMutation, orgAdminQuery, publicFunction, refuse, requireRole } from "./lib/access";
import { randomToken, sha256Hex } from "./lib/crypto";
import { type Outcome as DeliveryOutcome, deliverLink, failureReason } from "./lib/delivery";
import { isAllowlisted, siteUrl } from "./lib/env";
import { recordEvent } from "./lib/events";
import { requireSeat } from "./lib/features";
import { INVITE_TTL, isLive, liveInviteFor } from "./lib/invites";
import { isEmail, normalizeEmail } from "./lib/text";
import { inviteDelivery, role } from "./schema";

type Delivery = typeof inviteDelivery.type;

const MAX_INVITES = 20;

const joinUrl = (token: string) => `${siteUrl()}/join/${token}`;

// ---- Sign-up gate (called from the Better Auth hooks in auth.ts) ----

/** True only for a live invite whose token and address both match. */
export const signUpAllowed = internalQuery({
  args: { email: v.string(), token: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { email, token }) => {
    const hash = await sha256Hex(token);
    const match = await ctx.db
      .query("invites")
      .withIndex("by_token", (q) => q.eq("tokenHash", hash))
      .unique();
    return !!match && isLive(match) && match.email === normalizeEmail(email);
  },
});

export const pendingFor = internalQuery({
  args: { email: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { email }) => (await liveInviteFor(ctx, normalizeEmail(email))) !== null,
});

// ---- The join page ----

/**
 * What the join page shows for a link. Public: the token is the credential. A used link says so, because the usual
 * reason to open one is clicking the invite email again after joining, and "expired" sends that person to ask an
 * admin for an invite they don't need. Revoked and stale links read as expired.
 */
export const lookup = publicFunction(
  query({
    args: { token: v.string() },
    returns: v.union(
      v.object({
        status: v.literal("valid"),
        email: v.string(),
        role,
        teamName: v.string(),
        inviterName: v.union(v.null(), v.string()),
        expiresAt: v.number(),
      }),
      v.object({
        status: v.literal("used"),
        email: v.string(),
      }),
      v.object({
        status: v.literal("expired"),
        email: v.union(v.null(), v.string()),
        inviterName: v.union(v.null(), v.string()),
        sentAt: v.union(v.null(), v.number()),
      }),
    ),
    handler: async (ctx, { token }) => {
      if (token.length < 20 || token.length > 100)
        return { status: "expired" as const, email: null, inviterName: null, sentAt: null };
      const hash = await sha256Hex(token);
      const invite = await ctx.db
        .query("invites")
        .withIndex("by_token", (q) => q.eq("tokenHash", hash))
        .unique();
      if (!invite) return { status: "expired" as const, email: null, inviterName: null, sentAt: null };
      if (invite.acceptedAt !== undefined) return { status: "used" as const, email: invite.email };
      const team = await ctx.db.get(invite.teamId);
      if (!team || !isLive(invite)) {
        return {
          status: "expired" as const,
          email: invite.email,
          inviterName: invite.inviterName ?? null,
          sentAt: invite.sentAt,
        };
      }
      return {
        status: "valid" as const,
        email: invite.email,
        role: invite.role,
        teamName: team.name,
        inviterName: invite.inviterName ?? null,
        expiresAt: invite.expiresAt,
      };
    },
  }),
);

// ---- Team settings: pending invites ----

export const list = orgAdminQuery({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("invites"),
      email: v.string(),
      role,
      expiresAt: v.number(),
      expired: v.boolean(),
      delivery: v.union(v.null(), inviteDelivery),
    }),
  ),
  handler: async (ctx) => {
    const now = Date.now();
    const invites = await ctx.db
      .query("invites")
      .withIndex("by_team", (q) => q.eq("teamId", ctx.access.team._id))
      .order("desc")
      .collect();
    return invites
      .filter((invite) => invite.revokedAt === undefined && invite.acceptedAt === undefined)
      .map((invite) => ({
        _id: invite._id,
        email: invite.email,
        role: invite.role,
        expiresAt: invite.expiresAt,
        expired: invite.expiresAt <= now,
        delivery: invite.delivery ?? null,
      }));
  },
});

export const revoke = orgAdminMutation({
  args: { inviteId: v.id("invites") },
  returns: v.null(),
  handler: async (ctx, { inviteId }) => {
    const invite = await ctx.db.get(inviteId);
    if (!invite || invite.teamId !== ctx.access.team._id) refuse("That invite no longer exists.");
    if (invite.acceptedAt !== undefined) refuse("They already joined.");
    await ctx.db.patch(inviteId, { revokedAt: Date.now() });
    await recordEvent(ctx, {
      teamId: invite.teamId,
      kind: "invite.revoked",
      actor: { userId: ctx.access.userId, name: ctx.access.member.name },
      subject: invite.email,
    });
    return null;
  },
});

/**
 * The admin behind an invite action, read with the action's own identity: an admin of the current workspace, or,
 * given a teamId, of that workspace (controllers included, lib/access.ts orgAccess).
 */
export const inviter = internalQuery({
  args: { teamId: v.optional(v.id("teams")) },
  returns: v.object({ userId: v.string(), name: v.string(), teamId: v.id("teams"), teamName: v.string() }),
  handler: async (ctx, { teamId }) => {
    const access = teamId ? await orgAccess(ctx, teamId) : await requireRole(ctx, "admin");
    return {
      userId: access.userId,
      name: access.member.name,
      teamId: access.team._id,
      teamName: access.team.name,
    };
  },
});

export const inviteOutcome = v.object({
  email: v.string(),
  result: v.union(v.literal("sent"), v.literal("not_sent"), v.literal("already_member"), v.literal("invalid")),
  /** Why a `not_sent` link wasn't emailed: email isn't set up on this deployment, or the send itself failed. */
  why: v.optional(v.union(v.literal("not_configured"), v.literal("failed"))),
  link: v.optional(v.string()),
});
const outcome = inviteOutcome;
export type Outcome = typeof outcome.type;

/**
 * Invites a list of addresses, to the current workspace or, for its admins and for controllers, to `teamId`. An
 * action because the tokens must be truly random, and only actions get real randomness. When the email doesn't go
 * out the link comes back so the admin can pass it on by hand, and the invite records what happened so the Members
 * page can say so later.
 */
export const create = publicFunction(
  action({
    args: { emails: v.array(v.string()), role, teamId: v.optional(v.id("teams")) },
    returns: v.array(outcome),
    handler: async (ctx, args): Promise<Outcome[]> => {
      const me = await ctx.runQuery(internal.invites.inviter, args.teamId ? { teamId: args.teamId } : {});
      const emails = [...new Set(args.emails.map(normalizeEmail).filter(Boolean))];
      if (emails.length === 0) refuse("Add at least one email address.");
      if (emails.length > MAX_INVITES) refuse(`Invite up to ${MAX_INVITES} people at a time.`);

      const outcomes: Outcome[] = [];
      for (const email of emails) {
        if (!isEmail(email)) {
          outcomes.push({ email, result: "invalid" });
          continue;
        }
        const token = randomToken();
        const tokenHash = await sha256Hex(token);
        const inviteId = await ctx.runMutation(internal.invites.insert, {
          teamId: me.teamId,
          email,
          role: args.role,
          tokenHash,
          invitedBy: me.userId,
          inviterName: me.name,
        });
        if (!inviteId) {
          outcomes.push({ email, result: "already_member" });
          continue;
        }
        outcomes.push(
          await sendInvite(
            ctx,
            { inviteId, email, token, tokenHash },
            { teamName: me.teamName, inviterName: me.name, role: args.role },
          ),
        );
      }
      return outcomes;
    },
  }),
);

/** A fresh link and a fresh 7 days. The old link stops working. */
export const resend = publicFunction(
  action({
    args: { inviteId: v.id("invites"), teamId: v.optional(v.id("teams")) },
    returns: outcome,
    handler: async (ctx, { inviteId, teamId }): Promise<Outcome> => {
      const me = await ctx.runQuery(internal.invites.inviter, teamId ? { teamId } : {});
      const token = randomToken();
      const tokenHash = await sha256Hex(token);
      const invite = await ctx.runMutation(internal.invites.reissue, { inviteId, teamId: me.teamId, tokenHash });
      return sendInvite(
        ctx,
        { inviteId, email: invite.email, token, tokenHash },
        { teamName: me.teamName, inviterName: invite.inviterName ?? me.name, role: invite.role },
      );
    },
  }),
);

/**
 * A fresh link and a fresh 7 days, with no email, for an admin to pass on by hand when the email didn't arrive.
 * The old link stops working, as with resend.
 */
export const copyLink = publicFunction(
  action({
    args: { inviteId: v.id("invites"), teamId: v.optional(v.id("teams")) },
    returns: v.object({ email: v.string(), link: v.string() }),
    handler: async (ctx, { inviteId, teamId }): Promise<{ email: string; link: string }> => {
      const me = await ctx.runQuery(internal.invites.inviter, teamId ? { teamId } : {});
      const token = randomToken();
      const invite = await ctx.runMutation(internal.invites.reissue, {
        inviteId,
        teamId: me.teamId,
        tokenHash: await sha256Hex(token),
        delivery: { status: "copied", at: Date.now() },
      });
      return { email: invite.email, link: joinUrl(token) };
    },
  }),
);

/** Emails an invite's link and records how that went. Shared with organisations.create for a first admin. */
export async function sendInvite(
  ctx: ActionCtx,
  invite: { inviteId: Id<"invites">; email: string; token: string; tokenHash: string },
  details: { teamName: string; inviterName: string | null; role: typeof role.type },
): Promise<Outcome> {
  const { inviteId, email, tokenHash } = invite;
  const url = joinUrl(invite.token);
  const outcome = await deliverLink(ctx, "invite", { to: email, ...inviteEmail({ url, ...details }) }, url);
  const delivery = deliveryOf(outcome, Date.now());
  await ctx.runMutation(internal.invites.recordDelivery, { inviteId, tokenHash, delivery });
  if (delivery.status === "sent") return { email, result: "sent" };
  return { email, result: "not_sent", why: delivery.status === "failed" ? "failed" : "not_configured", link: url };
}

function deliveryOf(outcome: DeliveryOutcome, at: number): Delivery {
  switch (outcome.kind) {
    case "sent":
      return outcome.messageId ? { status: "sent", at, messageId: outcome.messageId } : { status: "sent", at };
    case "misconfigured":
      return { status: "not_configured", at, reason: outcome.reason ?? `${outcome.missing.join(" and ")} not set.` };
    case "retry":
    case "fatal":
      return { status: "failed", at, reason: failureReason(outcome.reason) };
  }
}

/** Records how the current link went out. A link replaced mid-send keeps the newer link's own record. */
export const recordDelivery = internalMutation({
  args: { inviteId: v.id("invites"), tokenHash: v.string(), delivery: inviteDelivery },
  returns: v.null(),
  handler: async (ctx, { inviteId, tokenHash, delivery }) => {
    const invite = await ctx.db.get(inviteId);
    if (invite?.tokenHash === tokenHash) await ctx.db.patch(inviteId, { delivery });
    return null;
  },
});

/** Replaces any live invite for the address. Returns null when the address is already on the team. */
type InviteArgs = {
  teamId: Id<"teams">;
  email: string;
  role: "admin" | "editor" | "viewer" | "guest";
  tokenHash: string;
  invitedBy?: string;
  inviterName?: string;
};

/** Replaces any live invite for the address. Returns null when the address is already on the team. */
export async function insertInvite(ctx: MutationCtx, args: InviteArgs): Promise<Id<"invites"> | null> {
  const members = await ctx.db
    .query("members")
    .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
    .collect();
  if (members.some((member) => member.email === args.email)) return null;
  // A member invite holds a seat until it is used or lapses; guests don't take one.
  if (args.role !== "guest") {
    const team = await ctx.db.get(args.teamId);
    if (team) await requireSeat(ctx, team, args.email);
  }
  await revokeLive(ctx, args.teamId, args.email);
  const now = Date.now();
  const inviteId = await ctx.db.insert("invites", { ...args, sentAt: now, expiresAt: now + INVITE_TTL });
  await recordEvent(ctx, {
    teamId: args.teamId,
    kind: "invite.sent",
    actor: { userId: args.invitedBy ?? "system", name: args.inviterName ?? "Straye" },
    subject: args.email,
    detail: args.role,
  });
  return inviteId;
}

export const insert = internalMutation({
  args: {
    teamId: v.id("teams"),
    email: v.string(),
    role,
    tokenHash: v.string(),
    invitedBy: v.optional(v.string()),
    inviterName: v.optional(v.string()),
  },
  returns: v.union(v.null(), v.id("invites")),
  handler: (ctx, args) => insertInvite(ctx, args),
});

/**
 * Swaps in a new link. The previous delivery record described the old link, so it goes with it: `delivery` is
 * the new link's record when already known (a copied link), and otherwise follows once the email is attempted.
 */
export const reissue = internalMutation({
  args: {
    inviteId: v.id("invites"),
    teamId: v.id("teams"),
    tokenHash: v.string(),
    delivery: v.optional(inviteDelivery),
  },
  returns: v.object({ email: v.string(), role, inviterName: v.union(v.null(), v.string()) }),
  handler: async (ctx, { inviteId, teamId, tokenHash, delivery }) => {
    const invite = await ctx.db.get(inviteId);
    if (!invite || invite.teamId !== teamId || invite.revokedAt !== undefined) refuse("That invite no longer exists.");
    if (invite.acceptedAt !== undefined) refuse("They already joined.");
    const now = Date.now();
    await ctx.db.patch(inviteId, { tokenHash, sentAt: now, expiresAt: now + INVITE_TTL, delivery });
    return { email: invite.email, role: invite.role, inviterName: invite.inviterName ?? null };
  },
});

async function revokeLive(ctx: MutationCtx, teamId: Id<"teams">, email: string) {
  const existing = await ctx.db
    .query("invites")
    .withIndex("by_email", (q) => q.eq("email", email))
    .collect();
  const now = Date.now();
  for (const invite of existing) {
    if (invite.teamId === teamId && isLive(invite, now)) await ctx.db.patch(invite._id, { revokedAt: now });
  }
}

// ---- Bootstrap: an allowlisted admin sends themself a join link ----

/**
 * The first admin has nobody to invite them, so an address in ADMIN_EMAILS can ask for its own admin invite. The
 * link still goes to that inbox, so knowing an admin's address is not enough to become one. Every address gets
 * the same answer, so the allowlist can't be probed.
 */
export const requestSetup = publicFunction(
  action({
    args: { email: v.string() },
    returns: v.null(),
    handler: async (ctx, args) => {
      const email = normalizeEmail(args.email);
      if (!isEmail(email) || !isAllowlisted(email)) return null;
      const token = randomToken();
      const tokenHash = await sha256Hex(token);
      const team = await ctx.runMutation(internal.invites.bootstrapInvite, { email, tokenHash });
      if (!team) return null;
      const url = joinUrl(token);
      const outcome = await deliverLink(
        ctx,
        "setup",
        { to: email, ...inviteEmail({ url, teamName: team.name, inviterName: null, role: "admin" }) },
        url,
      );
      await ctx.runMutation(internal.invites.recordDelivery, {
        inviteId: team.inviteId,
        tokenHash,
        delivery: deliveryOf(outcome, Date.now()),
      });
      return null;
    },
  }),
);

export const bootstrapInvite = internalMutation({
  args: { email: v.string(), tokenHash: v.string() },
  returns: v.union(v.null(), v.object({ name: v.string(), inviteId: v.id("invites") })),
  handler: async (ctx, { email, tokenHash }) => {
    // The controller team: the controller's own. Teams from before kinds were recorded are controllers too (lib/access.ts).
    let team =
      (await ctx.db
        .query("teams")
        .withIndex("by_kind", (q) => q.eq("kind", "controller"))
        .first()) ??
      (await ctx.db
        .query("teams")
        .withIndex("by_kind", (q) => q.eq("kind", undefined))
        .first());
    if (!team) {
      const teamId = await ctx.db.insert("teams", {
        name: "Straye team",
        defaultFileAccess: "team",
        kind: "controller",
      });
      team = await ctx.db.get(teamId);
      if (!team) return null;
    }
    const members = await ctx.db
      .query("members")
      .withIndex("by_team", (q) => q.eq("teamId", team._id))
      .collect();
    if (members.some((member) => member.email === email)) return null;
    await revokeLive(ctx, team._id, email);
    const now = Date.now();
    const inviteId = await ctx.db.insert("invites", {
      teamId: team._id,
      email,
      role: "admin",
      tokenHash,
      sentAt: now,
      expiresAt: now + INVITE_TTL,
    });
    return { name: team.name, inviteId };
  },
});
