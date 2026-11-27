import { convexBetterAuthReactStart } from "@convex-dev/better-auth/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import { getSessionCookie } from "better-auth/cookies";
import { ConvexHttpClient } from "convex/browser";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";

const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
const convexSiteUrl = import.meta.env.VITE_CONVEX_SITE_URL as string | undefined;
if (!convexUrl || !convexSiteUrl) throw new Error("VITE_CONVEX_URL and VITE_CONVEX_SITE_URL must be set.");

const start = convexBetterAuthReactStart({ convexUrl, convexSiteUrl });

export const { handler, getToken, fetchAuthMutation, fetchAuthAction } = start;

/** A query run on the server as the person whose Convex token this is. */
export async function fetchAuthQuery<Query extends FunctionReference<"query">>(
  query: Query,
  args: FunctionArgs<Query>,
  token: string,
): Promise<FunctionReturnType<Query>> {
  const client = new ConvexHttpClient(convexUrl as string);
  client.setAuth(token);
  return client.query(query, args);
}

/** Whether the request carries a Better Auth session cookie at all. Without one nobody is signed in. */
export function hasSessionCookie(): boolean {
  return getSessionCookie(new Headers(getRequestHeaders())) !== null;
}

/** Better Auth's cookie holding the person's current Convex token (see @convex-dev/better-auth's convex plugin). */
const JWT_COOKIE = "convex_jwt";

/** Tokens closer to expiry than this are fetched fresh, so the browser's socket never starts on one about to lapse. */
const MIN_TOKEN_LIFE_S = 120;

/**
 * The Convex token Better Auth left in the request's cookies, when it still has a while to live. It is only a
 * shortcut: Convex checks the token's signature and expiry on every use, and a refused or missing one falls back to
 * asking Better Auth for a fresh one.
 */
export function cachedConvexToken(): string | null {
  const token = getSessionCookie(new Headers(getRequestHeaders()), { cookieName: JWT_COOKIE });
  if (!token) return null;
  const exp = jwtExpiry(token);
  if (exp === null || exp - Date.now() / 1000 < MIN_TOKEN_LIFE_S) return null;
  return token;
}

function jwtExpiry(token: string): number | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const json = atob(
      payload
        .replace(/-/g, "+")
        .replace(/_/g, "/")
        .padEnd(Math.ceil(payload.length / 4) * 4, "="),
    );
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === "number" ? exp : null;
  } catch {
    return null;
  }
}
