import { ConvexQueryClient } from "@convex-dev/react-query";
import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { ConvexProviderWithAuth } from "convex/react";
import { ConvexQueryCacheProvider } from "convex-helpers/react/cache";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { NotFound } from "~/components/not-found";
import { PendingBar } from "~/components/pending-bar";
import { RouteError } from "~/components/route-error";
import { authClient } from "~/lib/auth-client";
import { forgetSession, sessionToken } from "~/lib/session";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  if (!convexUrl) throw new Error("VITE_CONVEX_URL is not set. Run `bunx convex dev --once` to write .env.local.");

  // One ConvexQueryClient per request on the server, one per tab in the browser. React Query caches, Convex keeps
  // the cached results live over its websocket once the page hydrates.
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

  const router = createRouter({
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
      <AuthProvider convexQueryClient={convexQueryClient} queryClient={queryClient}>
        {/* One cache for the whole tab: live queries stay subscribed for a while after their page unmounts, so going
            back to it, from the editor to the dashboard included, shows its data at once instead of a skeleton. */}
        <ConvexQueryCacheProvider expiration={10 * 60_000}>{children}</ConvexQueryCacheProvider>
      </AuthProvider>
    ),
  });
  setupRouterSsrQueryIntegration({ router, queryClient });
  return router;
}

/**
 * Convex signed in with Better Auth. Without a token to start from, the browser's socket waits on three round trips
 * before any query runs: Better Auth's session, then a Convex token, then the socket's own sign-in. The page that
 * loads with a session already has the token (lib/session.ts reads it on the server and the router hands the cache
 * over with the page), so the provider starts from it and only the socket's sign-in is left. The provider reads it
 * once, on the first render; later pages fetch fresh tokens as usual.
 *
 * The provider keeps whatever token it started with for as long as it is mounted (its token getter closes over the
 * first one), so a sign-out, or a different person signing in, in this tab or another, would leave the socket
 * signed in as the previous person. When the signed-in user changes, the provider is mounted again, and the second
 * time it starts with no token and asks Better Auth like any later page.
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
  const [initialToken] = useState(() => sessionToken(queryClient));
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
      initialToken={generation === 0 ? initialToken : null}
    >
      {children}
    </ConvexAuth>
  );
}

/**
 * Convex signed in from Better Auth's session, like @convex-dev/better-auth's ConvexBetterAuthProvider, with one
 * difference that matters on every page load: its token getter stays the same function for as long as it is
 * mounted. The library's getter is rebuilt when Better Auth's session id first arrives, and Convex treats a new getter
 * as a new sign-in: it drops the socket's auth (the page reads as signed out for a moment) and signs in again. With a
 * token from the server that happened on every fresh load, a beat after the socket had already signed in. A
 * different person signing in remounts this (AuthProvider above), so one getter per person is enough.
 */
function ConvexAuth({
  client,
  initialToken,
  children,
}: {
  client: ConvexQueryClient["convexClient"];
  initialToken: string | null;
  children: ReactNode;
}) {
  const [useAuth] = useState(() => makeUseAuth(initialToken));
  return (
    <ConvexProviderWithAuth client={client} useAuth={useAuth}>
      {children}
    </ConvexProviderWithAuth>
  );
}

function makeUseAuth(initialToken: string | null) {
  let token = initialToken;
  let pending: Promise<string | null> | null = null;
  const listeners = new Set<(token: string | null) => void>();
  const setToken = (next: string | null) => {
    token = next;
    for (const listener of listeners) listener(next);
  };
  const fetchAccessToken = async ({ forceRefreshToken = false }: { forceRefreshToken?: boolean } = {}) => {
    if (token && !forceRefreshToken) return token;
    if (!forceRefreshToken && pending) return pending;
    const request = authClient.convex
      .token({ fetchOptions: { throw: false } })
      .then(({ data }) => data?.token ?? null)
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
    const signedIn = Boolean(session?.session) || hasToken;
    const loading = isPending && !hasToken;
    return useMemo(() => ({ isLoading: loading, isAuthenticated: signedIn, fetchAccessToken }), [loading, signedIn]);
  };
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
