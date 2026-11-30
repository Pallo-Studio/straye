import { ConvexError } from "convex/values";
import { components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { type Access, hasRole, pausedFor, type Role } from "./access";
import { featureOff, featureOn } from "./features";
import { agentDisplayName, CANVAS_SCOPE } from "./oauth";
import { billedTeam, READ_ONLY_MESSAGE, readOnly } from "./plans";

// An MCP caller is an agent acting for one person on one team: through an access key they made, or through an
// OAuth connection they approved by signing in ("sign in with your Straye account"). Either way it resolves to the
// same Access a signed-in request gets, so every file and role check in lib/files.ts and lib/access.ts applies
// unchanged. Both kinds arrive as the SHA-256 of the bearer the client sent (convex/lib/oauth.ts stores OAuth
// tokens under that same hash), and both are read live on every call.

export type Agent = {
  kind: "key" | "oauth";
  /** The id version history and comments credit, as `agent:<id>`: the access key's, or the OAuth grant's. */
  id: Id<"accessKeys"> | Id<"agentGrants">;
  /** How the agent shows up: the key's name, or "Claude Code for Tamsin". */
  name: string;
  /** The MCP client's own name, when known. */
  clientName: string | null;
};

export type KeyAccess = Access & {
  role: Role;
  agent: Agent;
  key: Doc<"accessKeys"> | null;
  grant: Doc<"agentGrants"> | null;
};

/** The lower of two roles. */
export function narrower(a: Role, b: Role): Role {
  return hasRole(a, b) ? b : a;
}

export function keyError(message: string): never {
  throw new ConvexError({ code: "unauthorized", message });
}

async function memberOn(ctx: QueryCtx, userId: string, teamId: Id<"teams">) {
  const members = await ctx.db
    .query("members")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  return members.find((row) => row.teamId === teamId) ?? null;
}

/**
 * The access a key grants, read live on every call: a revoked key, a creator who left the team or a team that no
 * longer exists all refuse. The role is the key's recorded role, narrowed to what its creator holds today.
 */
async function accessKeyAccess(ctx: QueryCtx, key: Doc<"accessKeys">): Promise<KeyAccess> {
  if (key.revokedAt !== undefined) keyError("That access key was revoked. Create a new one on the Agents page.");
  const member = await memberOn(ctx, key.createdBy, key.teamId);
  if (!member) keyError("The person who made this access key is no longer on the team.");
  const team = await ctx.db.get(key.teamId);
  if (!team) keyError("That access key's team no longer exists.");
  if (pausedFor({ member, team })) keyError(`${team.name} is paused. The team that manages it can bring it back.`);
  const role = narrower(key.role ?? member.role, member.role);
  if (!featureOn(team, "agents")) featureOff("agents");
  // Guests see only what was shared with them, which the MCP tools don't model: no agents for guests.
  if (role === "guest") keyError("Guests can't connect agents. Ask an admin to make you a member.");
  return {
    userId: member.userId,
    member,
    team,
    key,
    grant: null,
    role,
    agent: { kind: "key", id: key._id, name: key.name, clientName: key.clientName ?? null },
  };
}

// Better Auth component rows, as its adapter returns them (dates as milliseconds).
type TokenRow = {
  _id: string;
  clientId: string;
  userId?: string | null;
  referenceId?: string | null;
  expiresAt?: number | null;
  createdAt?: number | null;
  scopes: string[];
};
type ConsentRow = { _id: string; createdAt?: number | null; scopes: string[] };
type ClientRow = { _id: string; clientId: string; name?: string | null; disabled?: boolean | null };

const RECONNECT = "Sign in to Straye again from your MCP client to reconnect.";

type OAuthCheck = {
  userId: string;
  teamId: Id<"teams">;
  clientId: string;
  member: Doc<"members">;
  team: Doc<"teams">;
};

/**
 * An OAuth access token, live: unexpired, issued for the canvas, its person still on the team it was approved for,
 * and its consent still standing. Revoking a connection deletes the consent with the tokens, and a token older than
 * the consent it would run under belongs to an earlier, revoked connection, so neither can slip through.
 */
async function checkToken(ctx: QueryCtx, token: TokenRow): Promise<OAuthCheck> {
  if (!token.expiresAt || token.expiresAt <= Date.now()) keyError(`That sign-in has expired. ${RECONNECT}`);
  if (!token.userId || !token.scopes.includes(CANVAS_SCOPE)) keyError("That token isn't for Straye.");
  const teamId = token.referenceId ? ctx.db.normalizeId("teams", token.referenceId) : null;
  const team = teamId ? await ctx.db.get(teamId) : null;
  if (!teamId || !team) keyError("The team this connection was made for no longer exists.");
  const member = await memberOn(ctx, token.userId, teamId);
  if (!member) keyError("The person who connected this agent is no longer on the team.");
  const consent = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "oauthConsent",
    where: [
      { field: "clientId", value: token.clientId },
      { field: "userId", value: token.userId },
      { field: "referenceId", value: teamId },
    ],
  })) as ConsentRow | null;
  if (!consent || (consent.createdAt ?? 0) > (token.createdAt ?? 0))
    keyError(`This connection was revoked. ${RECONNECT}`);
  return { userId: token.userId, teamId, clientId: token.clientId, member, team };
}

async function liveGrant(ctx: QueryCtx, check: OAuthCheck) {
  const grants = await ctx.db
    .query("agentGrants")
    .withIndex("by_client_user", (q) => q.eq("clientId", check.clientId).eq("userId", check.userId))
    .collect();
  return grants.find((grant) => grant.teamId === check.teamId && grant.revokedAt === undefined) ?? null;
}

function oauthAccess(check: OAuthCheck, grant: Doc<"agentGrants">): KeyAccess {
  // A paused workspace keeps its agents out like its people (pinned controller staff excepted).
  if (pausedFor(check)) keyError(`${check.team.name} is paused. The team that manages it can bring it back.`);
  // A member made a guest after connecting: their agent stops, as guests can't connect one (accessKeyAccess).
  if (check.member.role === "guest") keyError("Guests can't connect agents. Ask an admin to make you a member.");
  if (!featureOn(check.team, "agents")) featureOff("agents");
  return {
    userId: check.userId,
    member: check.member,
    team: check.team,
    key: null,
    grant,
    // A signed-in agent is the person, with the role they hold right now: demote them and it narrows at once.
    role: check.member.role,
    agent: { kind: "oauth", id: grant._id, name: grant.name, clientName: grant.clientName },
  };
}

async function tokenByHash(ctx: QueryCtx, hash: string) {
  return (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "oauthAccessToken",
    where: [{ field: "token", value: hash }],
  })) as TokenRow | null;
}

// Unknown hash: a mistyped key, or an OAuth token that expired or was revoked and deleted.
const INVALID = "That access key or sign-in isn't valid. Sign in to Straye again, or create a key on the Agents page.";

/** Who an access key or OAuth token acts as, from a query: an OAuth connection's grant must already exist. */
export async function keyAccess(ctx: QueryCtx, hash: string): Promise<KeyAccess> {
  const key = await ctx.db
    .query("accessKeys")
    .withIndex("by_hash", (q) => q.eq("hash", hash))
    .first();
  if (key) return accessKeyAccess(ctx, key);
  const token = await tokenByHash(ctx, hash);
  if (!token) keyError(INVALID);
  const check = await checkToken(ctx, token);
  const grant = await liveGrant(ctx, check);
  if (!grant) keyError(`This connection was revoked. ${RECONNECT}`);
  return oauthAccess(check, grant);
}

/**
 * The same, from a mutation: an OAuth connection's first request records its grant, which names the agent
 * ("Claude Code for Tamsin") and lists it on the Agents page.
 */
export async function keyAccessRecording(ctx: MutationCtx, hash: string): Promise<KeyAccess> {
  const key = await ctx.db
    .query("accessKeys")
    .withIndex("by_hash", (q) => q.eq("hash", hash))
    .first();
  if (key) return accessKeyAccess(ctx, key);
  const token = await tokenByHash(ctx, hash);
  if (!token) keyError(INVALID);
  const check = await checkToken(ctx, token);
  const existing = await liveGrant(ctx, check);
  if (existing) return oauthAccess(check, existing);
  const client = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "oauthClient",
    where: [{ field: "clientId", value: check.clientId }],
  })) as ClientRow | null;
  if (!client || client.disabled) keyError(`That app can no longer connect. ${RECONNECT}`);
  const clientName = client.name?.trim().slice(0, 60) || "MCP client";
  const grantId = await ctx.db.insert("agentGrants", {
    teamId: check.teamId,
    userId: check.userId,
    clientId: check.clientId,
    clientName,
    name: agentDisplayName(clientName, check.member.name),
    callCount: 0,
  });
  const grant = await ctx.db.get(grantId);
  if (!grant) keyError(INVALID);
  return oauthAccess(check, grant);
}

/** Refuses writes for a viewer's agent, with the message the MCP client shows. */
export async function requireKeyRole(ctx: QueryCtx, access: KeyAccess, min: Role): Promise<void> {
  if (min !== "viewer" && readOnly(await billedTeam(ctx, access.team)))
    throw new ConvexError({ code: "read_only", message: READ_ONLY_MESSAGE });
  if (!hasRole(access.role, min)) {
    throw new ConvexError({
      code: "not_allowed",
      message:
        min === "admin"
          ? "Only admins can do that."
          : access.agent.kind === "key"
            ? "This access key belongs to a viewer, so it can read files but not change them."
            : "You're a viewer on this team, so this agent can read files but not change them.",
    });
  }
}

/** "2026-09-30" in UTC. */
export function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** The Monday that starts the UTC week holding `at`, as a day string. */
export function weekStart(at: number): string {
  const date = new Date(at);
  const offset = (date.getUTCDay() + 6) % 7;
  return utcDay(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - offset));
}
