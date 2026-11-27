import type { ConvexQueryClient } from "@convex-dev/react-query";
import { isCancelledError, type QueryClient, queryOptions } from "@tanstack/react-query";
import { redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import type { ConvexReactClient } from "convex/react";
import { forgetPrimedPasses } from "~/editor/room-pass";
import { cachedConvexToken, fetchAuthQuery, getToken, hasSessionCookie } from "~/lib/auth-server";
import { api } from "../../convex/_generated/api";

// Read on the server from the first-party cookie, so a signed-out visitor never sees the dashboard flash. The
// Convex token read on the way comes back too: the page that loads with it hands it to the browser's Convex client,
// which can then authenticate its socket at once instead of first asking Better Auth for the session and a token.
//
// Every page load waits on this, so it costs as few trips to Convex as it can. Without a session cookie there is
// nobody to look up, so nothing leaves the Worker. With one, Better Auth also keeps the person's current Convex
// token in a cookie (the convex plugin sets it on every session read), so the token comes from the request instead
// of a round trip to Convex; only a missing, nearly expired or refused one is fetched fresh.
const getSession = createServerFn({ method: "GET" }).handler(async () => {
  if (!hasSessionCookie()) return { me: null, token: null };
  const cached = cachedConvexToken();
  if (cached) {
    const me = await fetchAuthQuery(api.auth.me, {}, cached).catch(() => null);
    if (me) return { me, token: cached };
  }
  const token = await getToken();
  if (!token) return { me: null, token: null };
  const me = await fetchAuthQuery(api.auth.me, {}, token);
  return { me, token: me ? token : null };
});

export type Session = NonNullable<Awaited<ReturnType<typeof getSession>>["me"]>;

/**
 * The signed-in person and their team, cached. The first load reads it on the server and hands it to the browser
 * with the page; every click after that reuses it. It only steers routing: every query and mutation is still
 * checked by Convex itself.
 *
 * It is never dropped from the cache (only forgotten on purpose, see forgetSession): a navigation after the tab sat
 * idle uses the copy it has and refreshes it in the background once it is stale, instead of waiting on the server.
 */
export const sessionQuery = queryOptions({
  queryKey: ["session"],
  queryFn: () => getSession(),
  staleTime: 5 * 60_000,
  gcTime: Number.POSITIVE_INFINITY,
});

/** The session, or null when signed out. */
export async function loadSession(queryClient: QueryClient): Promise<Session | null> {
  try {
    const { me } = await queryClient.ensureQueryData({ ...sessionQuery, revalidateIfStale: true });
    return me;
  } catch (error) {
    // The signed-in person changed while it was being read (forgetSession removed the read under way): read again.
    if (!isCancelledError(error)) throw error;
    const { me } = await queryClient.ensureQueryData({ ...sessionQuery, revalidateIfStale: true });
    return me;
  }
}

/** The Convex token read with the session, if the cache has one. Only the first page load uses it. */
export function sessionToken(queryClient: QueryClient): string | null {
  return queryClient.getQueryData(sessionQuery.queryKey)?.token ?? null;
}

/**
 * For routes behind sign-in: the session, or a redirect to sign-in that comes back here afterwards. Given the
 * ConvexQueryClient, a server render also signs its Convex HTTP client in, so queries a loader runs on the server
 * read as the person and not as nobody.
 */
export async function requireSession(
  queryClient: QueryClient,
  href: string,
  convexQueryClient?: ConvexQueryClient,
): Promise<Session> {
  const me = await loadSession(queryClient);
  if (!me) throw redirect({ to: "/sign-in", search: { redirect: href } });
  const token = sessionToken(queryClient);
  if (token) convexQueryClient?.serverHttpClient?.setAuth(token);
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
 * the session from Convex's live answer instead of forgetting it. Forgetting made the next navigation wait on the
 * server for two round trips in a row (a Better Auth token, then the same query over HTTP) before anything moved;
 * the socket answers at once, usually from the subscription <SignedIn> already holds, and the result already
 * reflects the change because a mutation only resolves once its writes have reached the tab.
 */
export async function adoptLiveSession(queryClient: QueryClient, convex: ConvexReactClient) {
  try {
    // The socket answers at once when it is up. When it is down the query would wait for it to come back, holding
    // up the switch that called this, so after a moment the session is forgotten and read from the server instead.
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
