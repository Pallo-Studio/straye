import { v } from "convex/values";
import { components } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalQuery, type MutationCtx } from "./_generated/server";
import { currentMembership, hasRole, memberMutation, memberQuery, refuse } from "./lib/access";
import { featureOn } from "./lib/features";
import { agentDisplayName } from "./lib/oauth";
import { role } from "./schema";

// Agents connected by signing in with a Straye account (OAuth, see convex/auth.ts and convex/lib/keys.ts), listed
// on the Agents page next to access keys. Like keys, anyone sees and revokes their own, admins everyone's.

/**
 * The team someone approves an OAuth connection for: the workspace they're working in (lib/access.ts). Better Auth
 * records it on the consent; the consent page names it.
 */
export const teamOf = internalQuery({
  args: { userId: v.string() },
  returns: v.union(v.object({ teamId: v.string() }), v.object({ refused: v.string() })),
  handler: async (ctx, { userId }) => {
    const member = await currentMembership(ctx, userId);
    const team = member ? await ctx.db.get(member.teamId) : null;
    if (!member || !team) {
      return { refused: "You're not on a Straye team, so there's nothing to connect an agent to." };
    }
    if (member.role === "guest") return { refused: "Guests can't connect agents. Ask an admin to make you a member." };
    if (!featureOn(team, "agents")) {
      return {
        refused: `Agents are off for ${team.name}. Ask the team that manages this workspace to turn them on, or switch workspace first.`,
      };
    }
    return { teamId: member.teamId };
  },
});

type ClientRow = { clientId: string; name?: string | null; redirectUris: string[]; disabled?: boolean | null };

/** What the consent screen shows: the app asking, the team it would act on, and the role it would act with. */
export const consentInfo = memberQuery({
  args: { clientId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      clientName: v.string(),
      agentName: v.string(),
      redirectHosts: v.array(v.string()),
      teamName: v.string(),
      personName: v.string(),
      role,
    }),
  ),
  handler: async (ctx, { clientId }) => {
    const client = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "oauthClient",
      where: [{ field: "clientId", value: clientId }],
    })) as ClientRow | null;
    if (!client || client.disabled) return null;
    const clientName = client.name?.trim() || "An MCP client";
    const hosts = new Set<string>();
    for (const uri of client.redirectUris) {
      try {
        hosts.add(new URL(uri).host || uri);
      } catch {
        hosts.add(uri);
      }
    }
    return {
      clientName,
      agentName: agentDisplayName(client.name, ctx.access.member.name),
      redirectHosts: [...hosts],
      teamName: ctx.access.team.name,
      personName: ctx.access.member.name,
      role: ctx.access.member.role,
    };
  },
});

export const list = memberQuery({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("agentGrants"),
      name: v.string(),
      clientName: v.string(),
      personName: v.string(),
      role,
      createdAt: v.number(),
      lastUsedAt: v.union(v.null(), v.number()),
      callCount: v.number(),
      mine: v.boolean(),
    }),
  ),
  handler: async (ctx) => {
    const { access } = ctx;
    const admin = hasRole(access.member.role, "admin");
    const grants = await ctx.db
      .query("agentGrants")
      .withIndex("by_team", (q) => q.eq("teamId", access.team._id))
      .order("desc")
      .collect();
    const members = await ctx.db
      .query("members")
      .withIndex("by_team", (q) => q.eq("teamId", access.team._id))
      .collect();
    const byUser = new Map(members.map((member) => [member.userId, member]));
    return grants
      .filter((grant) => grant.revokedAt === undefined && (admin || grant.userId === access.userId))
      .flatMap((grant) => {
        // Removing someone revokes their grants, so a grant without a member is only a moment from gone.
        const member = byUser.get(grant.userId);
        if (!member) return [];
        return [
          {
            _id: grant._id,
            name: grant.name,
            clientName: grant.clientName,
            personName: member.name,
            role: member.role,
            createdAt: grant._creationTime,
            lastUsedAt: grant.lastUsedAt ?? null,
            callCount: grant.callCount ?? 0,
            mine: grant.userId === access.userId,
          },
        ];
      });
  },
});

/** Disconnects an agent: its tokens stop working at once and the app has to ask again to reconnect. */
export const revoke = memberMutation({
  args: { grantId: v.id("agentGrants") },
  returns: v.null(),
  handler: async (ctx, { grantId }) => {
    const grant = await ctx.db.get(grantId);
    if (!grant || grant.teamId !== ctx.access.team._id || grant.revokedAt !== undefined)
      refuse("That agent is no longer connected.");
    if (grant.userId !== ctx.access.userId && !hasRole(ctx.access.member.role, "admin"))
      refuse("Only admins can disconnect someone else's agent.");
    await revokeOAuth(ctx, { teamId: grant.teamId, userId: grant.userId, clientId: grant.clientId });
    return null;
  },
});

const OAUTH_MODELS = ["oauthAccessToken", "oauthRefreshToken", "oauthConsent"] as const;

/**
 * Revokes OAuth connections on a team: one client's for one person, everything a person connected, or (with only
 * the team) everyone's. Deletes the tokens and the consent in the Better Auth component, so the next MCP call and
 * the next refresh both fail and reconnecting means approving again, and marks the grants revoked so history keeps
 * their names.
 */
export async function revokeOAuth(
  ctx: MutationCtx,
  scope: { teamId: Id<"teams">; userId?: string; clientId?: string },
): Promise<void> {
  const now = Date.now();
  const grants = scope.userId
    ? await ctx.db
        .query("agentGrants")
        .withIndex("by_user", (q) => q.eq("userId", scope.userId as string))
        .collect()
    : await ctx.db
        .query("agentGrants")
        .withIndex("by_team", (q) => q.eq("teamId", scope.teamId))
        .collect();
  for (const grant of grants) {
    if (grant.teamId !== scope.teamId || grant.revokedAt !== undefined) continue;
    if (scope.clientId && grant.clientId !== scope.clientId) continue;
    await ctx.db.patch(grant._id, { revokedAt: now });
  }
  type Field = "referenceId" | "userId" | "clientId";
  const where: { field: Field; value: string }[] = [
    { field: "referenceId", value: scope.teamId },
    ...(scope.userId ? [{ field: "userId" as const, value: scope.userId }] : []),
    ...(scope.clientId ? [{ field: "clientId" as const, value: scope.clientId }] : []),
  ];
  for (const model of OAUTH_MODELS) {
    let cursor: string | null = null;
    for (;;) {
      const result = (await ctx.runMutation(components.betterAuth.adapter.deleteMany, {
        // All three tables have these fields; the generated type just can't pair a model union with its fields.
        input: { model, where } as { model: "oauthConsent"; where: typeof where },
        paginationOpts: { numItems: 200, cursor },
      })) as { isDone: boolean; continueCursor: string };
      if (result.isDone) break;
      cursor = result.continueCursor;
    }
  }
}
