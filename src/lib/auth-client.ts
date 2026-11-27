import { passkeyClient } from "@better-auth/passkey/client";
import { convexClient, crossDomainClient } from "@convex-dev/better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { oauthQueryClient } from "./oauth-query";

const convexSiteUrl = import.meta.env.VITE_CONVEX_SITE_URL as string | undefined;
if (!convexSiteUrl)
  throw new Error("VITE_CONVEX_SITE_URL is not set. Run `bunx convex dev --once` to write .env.local.");

/**
 * Better Auth on the Convex site, from the static app on another origin. The cross-domain plugin keeps Better Auth's
 * cookies in this origin's localStorage and sends them as a Better-Auth-Cookie header (convex/auth.ts), so every call
 * is a plain CORS request without credentials. The OAuth query client carries an MCP client's signed sign-in request
 * (on /sign-in and /oauth/consent) into sign-in, continue and consent calls, so signing in picks up where the MCP
 * client's authorize request left off. It does nothing on other pages.
 */
export const authClient = createAuthClient({
  baseURL: convexSiteUrl,
  plugins: [convexClient(), crossDomainClient(), passkeyClient(), oauthQueryClient()],
});

/** Better Auth's cookies as this browser holds them for the Convex site: `name=value; ...`, expired ones left out. */
export function storedAuthCookies(): Map<string, string> {
  const cookies = new Map<string, string>();
  let header = "";
  try {
    header = authClient.getCookie();
  } catch {
    // Storage blocked: nobody is signed in on this browser as far as this page can tell.
  }
  for (const part of header.split("; ")) {
    const at = part.indexOf("=");
    if (at > 0) cookies.set(part.slice(0, at), part.slice(at + 1));
  }
  return cookies;
}

/** The stored cookie whose name ends with `suffix` (names carry a `__Secure-` prefix on HTTPS). */
export function storedAuthCookie(suffix: string): string | null {
  for (const [name, value] of storedAuthCookies()) if (name.endsWith(suffix) && value) return value;
  return null;
}
