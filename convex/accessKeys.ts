import { v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalMutation } from "./_generated/server";
import { hasRole, memberMutation, memberQuery, publicFunction, refuse, requireRole } from "./lib/access";
import { randomToken, sha256Hex } from "./lib/crypto";
import { featureOff, featureOn } from "./lib/features";
import { weekStart } from "./lib/keys";
import { cleanName } from "./lib/text";
import { role } from "./schema";

export const KEY_PREFIX = "pk_live_";

// Access keys let agents that can't sign in (Claude Code, CI) use the MCP server. Anyone on the team can make one;
// it acts as them, with their role, so a viewer's key reads and never writes. Admins see and revoke every key.

export const list = memberQuery({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("accessKeys"),
      name: v.string(),
      prefix: v.string(),
      last4: v.string(),
      lastUsedAt: v.union(v.null(), v.number()),
      createdAt: v.number(),
      role,
      callCount: v.number(),
      createdByName: v.string(),
      mine: v.boolean(),
    }),
  ),
  handler: async (ctx) => {
    const { access } = ctx;
    const admin = hasRole(access.member.role, "admin");
    const keys = await ctx.db
      .query("accessKeys")
      .withIndex("by_team", (q) => q.eq("teamId", access.team._id))
      .order("desc")
      .collect();
    const members = await ctx.db
      .query("members")
      .withIndex("by_team", (q) => q.eq("teamId", access.team._id))
      .collect();
    const byUser = new Map(members.map((member) => [member.userId, member]));
    return keys
      .filter((key) => key.revokedAt === undefined && (admin || key.createdBy === access.userId))
      .map((key) => {
        const creator = byUser.get(key.createdBy);
        return {
          _id: key._id,
          name: key.name,
          prefix: key.prefix,
          last4: key.last4,
          lastUsedAt: key.lastUsedAt ?? null,
          createdAt: key._creationTime,
          role: key.role ?? creator?.role ?? "viewer",
          callCount: key.callCount ?? 0,
          createdByName: creator?.name ?? "Former member",
          mine: key.createdBy === access.userId,
        };
      });
  },
});

/**
 * Creates a key and returns it once. Only its hash is stored, so a lost key is revoked and replaced, never
 * recovered. An action because the secret needs real randomness.
 */
export const create = publicFunction(
  action({
    args: { name: v.string() },
    returns: v.object({ secret: v.string() }),
    handler: async (ctx, args) => {
      const name = cleanName(args.name, 60);
      if (!name) refuse("Name the key after where it will run, like CI or Tamsin laptop.");
      const secret = `${KEY_PREFIX}${randomToken(24)}`;
      await ctx.runMutation(internal.accessKeys.insert, {
        name,
        hash: await sha256Hex(secret),
        prefix: KEY_PREFIX,
        last4: secret.slice(-4),
      });
      return { secret };
    },
  }),
);

/** Runs with the action's identity, so the membership check happens here, in the same transaction as the write. */
export const insert = internalMutation({
  args: { name: v.string(), hash: v.string(), prefix: v.string(), last4: v.string() },
  returns: v.id("accessKeys"),
  handler: async (ctx, args) => {
    const access = await requireRole(ctx, "viewer");
    if (!featureOn(access.team, "agents")) featureOff("agents");
    return ctx.db.insert("accessKeys", {
      ...args,
      teamId: access.team._id,
      createdBy: access.userId,
      role: access.member.role,
      callCount: 0,
    });
  },
});

/** Your own keys, or any key on the team for an admin. */
export const revoke = memberMutation({
  args: { keyId: v.id("accessKeys") },
  returns: v.null(),
  handler: async (ctx, { keyId }) => {
    const key = await ctx.db.get(keyId);
    if (!key || key.teamId !== ctx.access.team._id || key.revokedAt !== undefined) refuse("That key no longer exists.");
    if (key.createdBy !== ctx.access.userId && !hasRole(ctx.access.member.role, "admin"))
      refuse("Only admins can revoke someone else's key.");
    await ctx.db.patch(keyId, { revokedAt: Date.now() });
    return null;
  },
});

/** MCP tool calls the team made since Monday (UTC), across every key. */
export const weeklyToolCalls = memberQuery({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("mcpUsage")
      .withIndex("by_team_day", (q) => q.eq("teamId", ctx.access.team._id).gte("day", weekStart(Date.now())))
      .collect();
    return rows.reduce((sum, row) => sum + row.count, 0);
  },
});
