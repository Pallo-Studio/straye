import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

// Names for the user ids that turn up in version history and comments: team members by their member name, and
// agents (the MCP server edits as `agent:<accessKeyId>`, or `agent:<agentGrantId>` for an agent someone connected
// by signing in) by the access key's name, or the grant's ("Claude Code for Tamsin").

/** `guest` marks someone from outside the team, for the badge next to their name. */
export type PersonRef = {
  userId: string;
  name: string;
  email: string | null;
  kind: "person" | "agent";
  guest: boolean;
};
export const personKind = v.union(v.literal("person"), v.literal("agent"));
export const personRef = v.object({
  userId: v.string(),
  name: v.string(),
  email: v.union(v.null(), v.string()),
  kind: personKind,
  guest: v.boolean(),
});

/**
 * Names for a team's user ids. `hideEmails` is for a guest caller: guests never learn members' addresses, so every
 * person comes back without one.
 */
export async function peopleOf(ctx: QueryCtx, teamId: Id<"teams">, options: { hideEmails?: boolean } = {}) {
  const members = await ctx.db
    .query("members")
    .withIndex("by_team", (q) => q.eq("teamId", teamId))
    .collect();
  return peopleAmong(ctx, members, options);
}

/** The same, for a caller that has already read the team's members. */
export function peopleAmong(ctx: QueryCtx, members: Doc<"members">[], options: { hideEmails?: boolean } = {}) {
  const byUser = new Map(members.map((member) => [member.userId, member]));
  const agents = new Map<string, string>();
  const elsewhere = new Map<string, string | null>();
  return async (userId: string): Promise<PersonRef> => {
    const member = byUser.get(userId);
    if (member) {
      return {
        userId,
        name: member.name,
        email: options.hideEmails ? null : member.email,
        kind: "person",
        guest: member.role === "guest",
      };
    }
    if (userId.startsWith("agent:")) {
      if (!agents.has(userId)) {
        const raw = userId.slice("agent:".length);
        const keyId = ctx.db.normalizeId("accessKeys", raw);
        const grantId = keyId ? null : ctx.db.normalizeId("agentGrants", raw);
        const agent = keyId ? await ctx.db.get(keyId) : grantId ? await ctx.db.get(grantId) : null;
        agents.set(userId, agent?.name ?? "Agent");
      }
      return { userId, name: agents.get(userId) ?? "Agent", email: null, kind: "agent", guest: false };
    }
    // Not on this workspace: someone who left, or who wrote here before the file moved over from another
    // workspace. Their name from any workspace they are still on, never their address.
    if (!elsewhere.has(userId)) {
      const other = await ctx.db
        .query("members")
        .withIndex("by_user", (q) => q.eq("userId", userId))
        .first();
      elsewhere.set(userId, other?.name ?? null);
    }
    return { userId, name: elsewhere.get(userId) ?? "Former member", email: null, kind: "person", guest: false };
  };
}
