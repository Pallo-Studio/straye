import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

export const INVITE_TTL = 7 * 24 * 60 * 60 * 1000;

/** Live means it can still be used: not revoked, not accepted, not past its 7 days. */
export function isLive(invite: Doc<"invites">, now = Date.now()): boolean {
  return invite.revokedAt === undefined && invite.acceptedAt === undefined && invite.expiresAt > now;
}

/** Every live invite for an address, newest first: one per workspace at most (invites.insert replaces older ones). */
export async function liveInvitesFor(ctx: QueryCtx, email: string, now = Date.now()) {
  const invites = await ctx.db
    .query("invites")
    .withIndex("by_email", (q) => q.eq("email", email))
    .order("desc")
    .collect();
  return invites.filter((invite) => isLive(invite, now));
}

/** The newest live invite for an address, across workspaces. */
export async function liveInviteFor(ctx: QueryCtx, email: string, now = Date.now()) {
  return (await liveInvitesFor(ctx, email, now))[0] ?? null;
}
