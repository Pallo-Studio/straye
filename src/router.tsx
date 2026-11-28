import { ConvexQueryClient } from "@convex-dev/react-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { ConvexQueryCacheProvider } from "convex-helpers/react/cache";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { NotFound } from "~/components/not-found";
import { PendingBar } from "~/components/pending-bar";
import { RouteError } from "~/components/route-error";
import { authClient } from "~/lib/auth-client";
import { ConvexAuthContext, type ConvexAuthController } from "~/lib/convex-auth";
import { keepPersistedQueries, persistQueries } from "~/lib/query-persist";
import { forgetSession, hasStoredSession, type Session, seedSession, sessionQuery } from "~/lib/session";
import { writeSessionSnapshot } from "~/lib/session-snapshot";
import { routeTree } from "./routeTree.gen";

/** What src/boot.ts made before the app's code loaded. */
export type Boot = {
  convexClient: ConvexReactClient;
  convexAuth: ConvexAuthController;
  /** The session the last load kept, when it is still this browser's session. */
  session: Session | null;
};

export function createAppRouter(boot: Boot) {
  // One ConvexQueryClient per tab, on the client boot.ts already connected. React Query caches, Convex keeps the
  // cached results live over its websocket.
  const convexQueryClient = new ConvexQueryClient(boot.convexClient);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: convexQueryClient.hashFn(),
        queryFn: convexQueryClient.queryFn(),
      },
    },
  });
  convexQueryClient.connect(queryClient);
  keepPersistedQueries(queryClient);
  // Fresh tokens come from Better Auth; boot.ts signed the socket in with the stored one before this had loaded.
  boot.convexAuth.setRefresher(() =>
    authClient.convex
      .token({ fetchOptions: { throw: false } })
      .then(({ data }) => data?.token ?? null)
      .catch(() => null),
  );
  if (boot.session) seedSession(queryClient, boot.session);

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
      <QueryClientProvider client={queryClient}>
        <AuthProvider client={boot.convexClient} controller={boot.convexAuth} queryClient={queryClient}>
          {/* One cache for the whole tab: live queries stay subscribed for a while after their page unmounts, so
              going back to it, from the editor to the dashboard included, shows its data at once, not a skeleton. */}
          <ConvexQueryCacheProvider expiration={10 * 60_000}>{children}</ConvexQueryCacheProvider>
        </AuthProvider>
      </QueryClientProvider>
    ),
  });
  followSession(queryClient, router);
  return router;
}

/**
 * Keeps what the next load starts from in step with the session: the session itself (lib/session-snapshot.ts) and
 * the dashboard's cached queries, kept for this person on this team (lib/query-persist.ts). When a session read
 * changes who is signed in or their team (the cached session the load started from was out of date, or the session
 * is gone), the routes are checked again, which sends the person to sign-in or their dashboard.
 */
function followSession(queryClient: QueryClient, router: { invalidate(): Promise<unknown> }) {
  let last: Session | null | undefined;
  const follow = () => {
    const data = queryClient.getQueryData(sessionQuery.queryKey);
    if (!data) return;
    const me = data.me;
    if (me === last) return;
    const before = last;
    last = me;
    writeSessionSnapshot(me);
    if (me?.team) persistQueries(queryClient, `${me.userId}:${me.team.id}`);
    if (before !== undefined && (before?.userId !== me?.userId || before?.team?.id !== me?.team?.id))
      void router.invalidate();
  };
  follow();
  queryClient.getQueryCache().subscribe((event) => {
    if (event.query.queryHash === sessionHash) follow();
  });
}

const sessionHash = JSON.stringify(sessionQuery.queryKey);

/**
 * Convex signed in with Better Auth. The socket's sign-in lives outside React (lib/convex-auth.ts, started by
 * boot.ts); this follows Better Auth's session to sign the socket in and out: after signing in on this page, after
 * signing out here or in another tab.
 *
 * When the signed-in user changes, everything below is mounted again and the socket signs in afresh, so nothing
 * read or subscribed as the previous person survives.
 */
function AuthProvider({
  client,
  controller,
  queryClient,
  children,
}: {
  client: ConvexReactClient;
  controller: ConvexAuthController;
  queryClient: QueryClient;
  children: ReactNode;
}) {
  const session = authClient.useSession();
  // Unknown while Better Auth is asking, and when it couldn't be asked (offline): neither says anyone signed out.
  const settled = !session.isPending && !session.error;
  const userId = settled ? (session.data?.user.id ?? null) : undefined;
  const [generation, setGeneration] = useState(0);
  const lastUser = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (userId === undefined) return;
    if (lastUser.current !== undefined && lastUser.current !== userId) {
      // Someone else now (signed in or out here or in another tab): nothing read for the last person may show.
      forgetSession(queryClient);
      controller.restart(userId !== null);
      setGeneration((n) => n + 1);
    }
    lastUser.current = userId;
  }, [userId, queryClient, controller]);

  // A stored session (or a token already fetched) counts as signed in until Better Auth says otherwise.
  const signedIn = settled ? Boolean(session.data?.session) : hasStoredSession() || controller.hasToken;
  useEffect(() => {
    if (signedIn) controller.signIn();
    else controller.signOut();
  }, [signedIn, controller]);

  return (
    <ConvexAuthContext.Provider value={controller}>
      <ConvexProvider client={client}>
        <Fragment key={generation}>{children}</Fragment>
      </ConvexProvider>
    </ConvexAuthContext.Provider>
  );
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
