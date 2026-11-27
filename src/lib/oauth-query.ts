import type { BetterAuthClientPlugin } from "better-auth/client";

// An MCP client's sign-in request, carried through /sign-in and /oauth/consent. Better Auth's OAuth provider sends
// the browser there with the authorize request in the query, signed (`sig`), including one `ba_param` per signed
// parameter name. Sign-in and consent calls must hand that exact query back as `oauth_query`.
//
// Better Auth's own client plugin reads it from `window.location.search` at request time, which doesn't survive
// TanStack Router: on mount the router rewrites the URL to its canonical form, and it writes a repeated parameter
// as one JSON array, so the signature no longer matches. So the query is read here, when this module first loads
// (before the router mounts), and kept in sessionStorage under its signature, which the rewrite leaves intact, so a
// reload of the rewritten page still finds it.

const STORE_PREFIX = "straye.oauth-query.";
const OAUTH_PAGES = new Set(["/sign-in", "/oauth/consent"]);

/** The signed part of a raw query string, as Better Auth's client builds it, or null when it isn't one. */
export function signedOAuthQuery(search: string): string | null {
  const params = new URLSearchParams(search);
  const names = params.getAll("ba_param");
  if (!params.has("sig") || !names.length) return null;
  // A rewritten URL holds the names as one JSON array, which no longer verifies.
  if (names.some((name) => !/^[\w-]+$/.test(name))) return null;
  const signed = new Set(names);
  const out = new URLSearchParams();
  for (const [key, value] of params) if (key === "sig" || key === "ba_param" || signed.has(key)) out.append(key, value);
  return out.toString();
}

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function remember(): void {
  if (typeof window === "undefined" || !window.location) return;
  const query = signedOAuthQuery(window.location.search);
  const sig = new URLSearchParams(window.location.search).get("sig");
  if (!query || !sig) return;
  try {
    storage()?.setItem(`${STORE_PREFIX}${sig}`, query);
  } catch {
    // Private mode or storage full: the query still works until a reload.
  }
  launch = { pathname: window.location.pathname, query };
}

let launch: { pathname: string; query: string } | null = null;
remember();

/** The MCP sign-in request this page is part of, or null on any page that isn't one. */
export function pendingOAuthQuery(): string | null {
  if (typeof window === "undefined" || !window.location || !OAUTH_PAGES.has(window.location.pathname)) return null;
  if (launch?.pathname === window.location.pathname) return launch.query;
  const sig = new URLSearchParams(window.location.search).get("sig");
  if (!sig) return null;
  try {
    return storage()?.getItem(`${STORE_PREFIX}${sig}`) ?? null;
  } catch {
    return null;
  }
}

/**
 * Adds the pending MCP sign-in request to sign-in and consent calls (password, passkey, consent), so the server
 * continues the authorize flow once the session exists. Does nothing outside those two pages. Stands in for
 * Better Auth's `oauthProviderClient`, which reads the query too late (see above).
 */
export const oauthQueryClient = () =>
  ({
    id: "straye-oauth-query",
    fetchPlugins: [
      {
        id: "straye-oauth-query",
        name: "straye-oauth-query",
        hooks: {
          async onRequest(context) {
            if (context.method === "GET" || context.method === "DELETE") return;
            const query = pendingOAuthQuery();
            if (!query) return;
            const body =
              typeof context.body === "string"
                ? (JSON.parse(context.body || "{}") as Record<string, unknown>)
                : ((context.body ?? {}) as Record<string, unknown>);
            if (body.oauth_query) return;
            context.body = JSON.stringify({ ...body, oauth_query: query });
          },
        },
      },
    ],
  }) satisfies BetterAuthClientPlugin;
