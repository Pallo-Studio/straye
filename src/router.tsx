import { ConvexQueryClient } from "@convex-dev/react-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { ConvexProviderWithAuth } from "convex/react";
import { ConvexQueryCacheProvider } from "convex-helpers/react/cache";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { NotFound } from "~/components/not-found";
import { PendingBar } from "~/components/pending-bar";
import { RouteError } from "~/components/route-error";
import { authClient } from "~/lib/auth-client";
import { forgetSession, hasStoredSession, sessionToken } from "~/lib/session";
import { routeTree } from "./routeTree.gen";

export function createAppRouter() {
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  if (!convexUrl) throw new Error("VITE_CONVEX_URL is not set. Run `bunx convex dev --once` to write .env.local.");

  // One ConvexQueryClient per tab. React Query caches, Convex keeps the cached results live over its websocket.
  const convexQueryClient = new ConvexQueryClient(convexUrl);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: convexQueryClient.hashFn(),
        queryFn: convexQueryClient.queryFn(),
      },
    },
  });
  convexQueryClient.connect(queryClient);

  return createRouter({
    routeTree,
    context: { queryClient, convexQueryClient },
    defaultPreload: "intent",
    scrollRestoration: true,
    defaultNotFoundComponent: NotFound,
    defaultErrorComponent: RouteError,
    // A navigation that has to wait (a session check after sign-in, say) keeps the old page for a beat, then shows
    // the thin bar at the top instead of a frozen screen; one that finishes quicker shows nothing at all.
    defaultPendingComponent: PendingBar,
    defaultPendingMs: 150,
    defaultPendingMinMs: 200,
    Wrap: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <AuthProvider convexQueryClient={convexQueryClient} queryClient={queryClient}>
          {/* One cache for the whole tab: live queries stay subscribed for a while after their page unmounts, so
              going back to it, from the editor to the dashboard included, shows its data at once, not a skeleton. */}
          <ConvexQueryCacheProvider expiration={10 * 60_000}>{children}</ConvexQueryCacheProvider>
        </AuthProvider>
      </QueryClientProvider>
    ),
  });
}

/**
 * Convex signed in with Better Auth. The socket's first token is the one the session read came back with
 * (lib/session.ts: usually the Convex token Better Auth keeps among its stored cookies), so a fresh load doesn't ask
 * Better Auth for a session and then a token before the socket can sign in. Later tokens are fetched as usual.
 *
 * The provider keeps one token getter for as long as it is mounted, so a sign-out, or a different person signing
 * in, in this tab or another, would leave the socket signed in as the previous person. When the signed-in user
 * changes, the provider is mounted again, and from then on starts without the session read's token.
 */
function AuthProvider({
  convexQueryClient,
  queryClient,
  children,
}: {
  convexQueryClient: ConvexQueryClient;
  queryClient: QueryClient;
  children: ReactNode;
}) {
  const session = authClient.useSession();
  const userId = session.isPending ? undefined : (session.data?.user.id ?? null);
  const [generation, setGeneration] = useState(0);
  const lastUser = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (userId === undefined) return;
    if (lastUser.current !== undefined && lastUser.current !== userId) {
      // Someone else now (signed in or out here or in another tab): nothing read for the last person may show.
      forgetSession(queryClient);
      setGeneration((n) => n + 1);
    }
    lastUser.current = userId;
  }, [userId, queryClient]);
  return (
    <ConvexAuth
      key={generation}
      client={convexQueryClient.convexClient}
      firstToken={generation === 0 ? () => sessionToken(queryClient) : null}
    >
      {children}
    </ConvexAuth>
  );
}

/**
 * Convex signed in from Better Auth's session, like @convex-dev/better-auth's ConvexBetterAuthProvider, with two
 * differences that matter on every page load:
 *
 * - Its token getter stays the same function for as long as it is mounted. The library's getter is rebuilt when
 *   Better Auth's session id first arrives, and Convex treats a new getter as a new sign-in: it drops the socket's
 *   auth (the page reads as signed out for a moment) and signs in again. A different person signing in remounts
 *   this (AuthProvider above), so one getter per person is enough.
 * - It doesn't wait for Better Auth's session to say whether anyone is signed in. Better Auth's cookies are in this
 *   origin's storage (cross-domain mode), so a stored session cookie means "signed in" until Convex refuses the
 *   token, and none means signed out at once. The socket then signs in before the first route's loaders subscribe.
 *
 * There is no `?ott=` one-time-token exchange as in the library's provider: it only serves social sign-in
 * callbacks, which Straye doesn't offer.
 */
function ConvexAuth({
  client,
  firstToken,
  children,
}: {
  client: ConvexQueryClient["convexClient"];
  firstToken: (() => Promise<string | null>) | null;
  children: ReactNode;
}) {
  const [useAuth] = useState(() => makeUseAuth(firstToken));
  return (
    <ConvexProviderWithAuth client={client} useAuth={useAuth}>
      {children}
    </ConvexProviderWithAuth>
  );
}

function makeUseAuth(firstToken: (() => Promise<string | null>) | null) {
  let token: string | null = null;
  let first = firstToken;
  let pending: Promise<string | null> | null = null;
  const listeners = new Set<(token: string | null) => void>();
  const setToken = (next: string | null) => {
    token = next;
    for (const listener of listeners) listener(next);
  };
  const fetchAccessToken = async ({ forceRefreshToken = false }: { forceRefreshToken?: boolean } = {}) => {
    if (token && !forceRefreshToken) return token;
    if (!forceRefreshToken && pending) return pending;
    const source = first && !forceRefreshToken ? first() : null;
    first = null;
    const request = (
      source ?? authClient.convex.token({ fetchOptions: { throw: false } }).then(({ data }) => data?.token ?? null)
    )
      .catch(() => null)
      .then((next) => {
        if (pending === request) pending = null;
        setToken(next);
        return next;
      });
    pending = request;
    return request;
  };
  return function useAuthFromBetterAuth() {
    const { data: session, isPending } = authClient.useSession();
    const [hasToken, setHasToken] = useState(token !== null);
    useEffect(() => {
      const listener = (next: string | null) => setHasToken(next !== null);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }, []);
    // Signed out (here or in another tab): the token goes with the session.
    useEffect(() => {
      if (!isPending && !session && token) setToken(null);
    }, [isPending, session]);
    const stored = hasStoredSession();
    const signedIn = Boolean(session?.session) || hasToken || (isPending && stored);
    return useMemo(() => ({ isLoading: false, isAuthenticated: signedIn, fetchAccessToken }), [signedIn]);
  };
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
