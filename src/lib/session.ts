import { isCancelledError, type QueryClient, queryOptions } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { ConvexHttpClient } from "convex/browser";
import type { ConvexReactClient } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { forgetPrimedPasses } from "~/editor/room-pass";
import { authClient, storedAuthCookie } from "~/lib/auth-client";
import { api } from "../../convex/_generated/api";

type MeResult = FunctionReturnType<typeof api.auth.me>;

/** Better Auth's cookie holding the person's current Convex token (see @convex-dev/better-auth's convex plugin). */
const JWT_COOKIE = ".convex_jwt";
const SESSION_COOKIE = ".session_token";

/** Tokens closer to expiry than this are fetched fresh, so the socket never starts on one about to lapse. */
const MIN_TOKEN_LIFE_S = 120;

/** Whether this browser holds a Better Auth session at all. Without one nobody is signed in, and nothing is asked. */
export function hasStoredSession(): boolean {
  return storedAuthCookie(SESSION_COOKIE) !== null;
}

/**
 * The signed-in person, read in the browser. Better Auth's cookies live in this origin's storage (cross-domain mode,
 * lib/auth-client.ts), so the read costs as few trips to Convex as it can:
 *
 * - No stored session cookie: nobody to look up, nothing leaves the browser.
 * - Better Auth also keeps the person's current Convex token among those cookies (the convex plugin sets it on every
 *   session read). While it has a while to live, `auth.me` is asked with it straight away: one request.
 * - Otherwise (missing, nearly expired, or refused) a fresh token comes from Better Auth first.
 *
 * The token comes back too: the Convex socket starts from it (router.tsx) instead of asking Better Auth again.
 */
async function readSession(): Promise<{ me: MeResult; token: string | null }> {
  if (!hasStoredSession()) return { me: null, token: null };
  const cached = cachedConvexToken();
  if (cached) {
    const me = await meAs(cached).catch(() => null);
    if (me) return { me, token: cached };
  }
  const { data } = await authClient.convex.token({ fetchOptions: { throw: false } });
  const token = data?.token ?? null;
  if (!token) return { me: null, token: null };
  const me = await meAs(token);
  return { me, token: me ? token : null };
}

function meAs(token: string): Promise<MeResult> {
  const client = new ConvexHttpClient(import.meta.env.VITE_CONVEX_URL as string);
  client.setAuth(token);
  return client.query(api.auth.me, {});
}

/**
 * The Convex token Better Auth left in stored cookies, when it still has a while to live. Only a shortcut: Convex
 * checks the token's signature and expiry on every use, and a refused or missing one falls back to a fresh one.
 */
function cachedConvexToken(): string | null {
  const token = storedAuthCookie(JWT_COOKIE);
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

export type Session = NonNullable<MeResult>;

/**
 * The signed-in person and their team, cached. The first route check reads it; every click after that reuses it. It
 * only steers routing: every query and mutation is still checked by Convex itself.
 *
 * It is never dropped from the cache (only forgotten on purpose, see forgetSession): a navigation after the tab sat
 * idle uses the copy it has and refreshes it in the background once it is stale, instead of waiting.
 */
export const sessionQuery = queryOptions({
  queryKey: ["session"],
  queryFn: readSession,
  staleTime: 5 * 60_000,
  gcTime: Number.POSITIVE_INFINITY,
});

async function ensureSession(queryClient: QueryClient) {
  try {
    return await queryClient.ensureQueryData({ ...sessionQuery, revalidateIfStale: true });
  } catch (error) {
    // The signed-in person changed while it was being read (forgetSession removed the read under way): read again.
    if (!isCancelledError(error)) throw error;
    return queryClient.ensureQueryData({ ...sessionQuery, revalidateIfStale: true });
  }
}

/** The session, or null when signed out. */
export async function loadSession(queryClient: QueryClient): Promise<Session | null> {
  return (await ensureSession(queryClient)).me;
}

/** The Convex token read with the session (reading it if nothing has yet), or null when signed out. */
export async function sessionToken(queryClient: QueryClient): Promise<string | null> {
  return (await ensureSession(queryClient).catch(() => null))?.token ?? null;
}

/** For routes behind sign-in: the session, or a redirect to sign-in that comes back here afterwards. */
export async function requireSession(queryClient: QueryClient, href: string): Promise<Session> {
  const me = await loadSession(queryClient);
  if (!me) throw redirect({ to: "/sign-in", search: { redirect: href } });
  return me;
}

/**
 * Call on every sign-in, sign-up, passkey change and sign-out, so the next route check reads the new session. What
 * was read as the person goes too: pages answer from cached Convex results while the socket signs in (lib/live.ts),
 * and room passes are primed ahead of opening a file, so neither may outlive whoever they were read for.
 */
export function forgetSession(queryClient: QueryClient) {
  queryClient.removeQueries({ queryKey: sessionQuery.queryKey });
  forgetPersonalData(queryClient);
}

/** Drops cached Convex results and primed room passes, which belong to whoever was signed in. */
export function forgetPersonalData(queryClient: QueryClient) {
  queryClient.removeQueries({ queryKey: ["convexQuery"] });
  forgetPrimedPasses();
}

/**
 * After a change the signed-in socket already knows about (switching workspace, entering an organisation), takes
 * the session from Convex's live answer instead of forgetting it. Forgetting made the next navigation wait for two
 * round trips in a row (a Better Auth token, then the same query over HTTP) before anything moved; the socket
 * answers at once, usually from the subscription <SignedIn> already holds, and the result already reflects the
 * change because a mutation only resolves once its writes have reached the tab.
 */
export async function adoptLiveSession(queryClient: QueryClient, convex: ConvexReactClient) {
  try {
    // The socket answers at once when it is up. When it is down the query would wait for it to come back, holding
    // up the switch that called this, so after a moment the session is forgotten and read again instead.
    const me = await Promise.race([
      convex.query(api.auth.me, {}),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("The live session took too long.")), 3000)),
    ]);
    if (!me) return forgetSession(queryClient);
    queryClient.setQueryData(sessionQuery.queryKey, (previous) => ({ me, token: previous?.token ?? null }));
  } catch {
    forgetSession(queryClient);
  }
}
