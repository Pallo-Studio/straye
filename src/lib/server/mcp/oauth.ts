import { OAUTH_SCOPES } from "../../../../convex/lib/oauth";
import type { ConvexEnv } from "./convex";

// OAuth discovery for the MCP server ("sign in with your Straye account"), per the MCP authorization spec. A client
// that gets a 401 from /mcp reads the WWW-Authenticate header, fetches the protected resource metadata (RFC 9728)
// named there, which points at the authorization server, then fetches that server's metadata (RFC 8414). The
// authorization server is Better Auth's OAuth provider on Convex (convex/auth.ts), reached through the app's
// /api/auth proxy, so its issuer is `<origin>/api/auth` and its metadata lives at
// `/.well-known/oauth-authorization-server/api/auth`. These documents have to sit at the origin's root, outside
// /api/auth, so the Worker serves them.

const PROTECTED_RESOURCE = "/.well-known/oauth-protected-resource";
const AUTHORIZATION_SERVER = "/.well-known/oauth-authorization-server";
const MCP_PATH = "/mcp";
const ISSUER_PATH = "/api/auth";

export const isOAuthDiscoveryRoute = (pathname: string) =>
  pathname === PROTECTED_RESOURCE ||
  pathname === `${PROTECTED_RESOURCE}${MCP_PATH}` ||
  pathname === AUTHORIZATION_SERVER ||
  pathname === `${AUTHORIZATION_SERVER}${ISSUER_PATH}`;

/** Where a client finds how to sign in, for the 401's WWW-Authenticate header. */
export const resourceMetadataUrl = (origin: string) => `${origin}${PROTECTED_RESOURCE}${MCP_PATH}`;

/** The WWW-Authenticate challenge on a 401 from /mcp: where to discover sign-in, and which scopes to ask for. */
export function bearerChallenge(origin: string, error?: { code: "invalid_token"; description: string }): string {
  const parts = [
    `realm="Straye"`,
    `resource_metadata="${resourceMetadataUrl(origin)}"`,
    `scope="${OAUTH_SCOPES.join(" ")}"`,
  ];
  // RFC 6750: no error code when the request carried no token at all.
  if (error) parts.push(`error="${error.code}"`, `error_description="${error.description.replace(/["\\]/g, "")}"`);
  return `Bearer ${parts.join(", ")}`;
}

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" };

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { ...CORS, "Cache-Control": "public, max-age=60" },
  });
}

export async function handleOAuthDiscovery(request: Request, env: ConvexEnv): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } });
  const { origin, pathname } = new URL(request.url);

  if (pathname.startsWith(PROTECTED_RESOURCE)) {
    return json({
      resource: `${origin}${MCP_PATH}`,
      authorization_servers: [`${origin}${ISSUER_PATH}`],
      scopes_supported: [...OAUTH_SCOPES],
      bearer_methods_supported: ["header"],
      resource_name: "Straye",
      resource_documentation: `${origin}/team/agents`,
    });
  }

  // The authorization server's own document, from Better Auth on Convex. Its URLs are built from the deployment's
  // SITE_URL, so they name this app's origin, and every endpoint they list is proxied back through /api/auth.
  const base = env.CONVEX_SITE_URL?.trim().replace(/\/+$/, "");
  if (!base) return json({ error: "server_error", error_description: "CONVEX_SITE_URL is not set." }, 500);
  const upstream = await fetch(`${base}${ISSUER_PATH}${AUTHORIZATION_SERVER}`, {
    headers: { Accept: "application/json" },
  }).catch(() => null);
  if (!upstream?.ok) return json({ error: "temporarily_unavailable" }, 503);
  return json(await upstream.json());
}
