import { sha256Hex } from "./crypto";

// "Sign in with your Straye account" for MCP clients: Better Auth's OAuth provider plugin, running in the Convex
// Better Auth component, issues opaque access and refresh tokens. These constants are shared by the plugin's
// options (convex/auth.ts), the token checks (convex/lib/keys.ts) and the tests. No Convex imports here.

/** What a token is for. One scope, since what an agent may do follows the person's live role, not the token. */
export const CANVAS_SCOPE = "canvas";
/** Asks for a refresh token as well. MCP clients request it so a connection outlives the one hour access token. */
export const OFFLINE_SCOPE = "offline_access";
export const OAUTH_SCOPES = [CANVAS_SCOPE, OFFLINE_SCOPE] as const;

/** Prefixes on issued tokens, so a leaked one is recognisable (and scannable) as a Straye token. */
export const ACCESS_TOKEN_PREFIX = "pc_at_";
export const REFRESH_TOKEN_PREFIX = "pc_rt_";

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * How the plugin stores tokens: SHA-256, hex, of the token exactly as the client holds it (prefix included). An
 * access token then hashes the same way an access key does, so the MCP server hashes whatever bearer it gets and
 * Convex finds it in either table by that one hash.
 */
export function storedTokenHash(token: string, type: string): Promise<string> {
  const prefix = type === "access_token" ? ACCESS_TOKEN_PREFIX : type === "refresh_token" ? REFRESH_TOKEN_PREFIX : "";
  return sha256Hex(`${prefix}${token}`);
}

/**
 * The name an OAuth connected agent shows under in the file, version history and comments: the client's own
 * name, then whose account it acts for, like "Claude Code for Tamsin". Clients often append the server name they
 * were configured with in brackets ("Claude Code (straye)"), which says nothing to a teammate, so it goes.
 */
export function agentDisplayName(clientName: string | null | undefined, personName: string): string {
  const client = (clientName ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim() || "Agent";
  const person = personName.trim().split(/\s+/)[0] || personName.trim();
  return person ? `${client} for ${person}`.slice(0, 80) : client.slice(0, 80);
}
