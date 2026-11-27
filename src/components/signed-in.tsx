import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { authClient } from "~/lib/auth-client";
import { LiveReady } from "~/lib/live";
import { forgetSession, type Session } from "~/lib/session";
import { api } from "../../convex/_generated/api";
import { SignedOutBoundary } from "./error-boundary";

export type Me = Session & { team: NonNullable<Session["team"]> };

const MeContext = createContext<Me | null>(null);

/** Well inside the five minutes the Members table still calls "Now". */
const SEEN_BEAT_MS = 2 * 60_000;

/** The signed-in person and their team. Only valid under <SignedIn>. */
export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe() needs <SignedIn> above it.");
  return me;
}

export const canEdit = (me: Me) => me.team.role === "admin" || me.team.role === "editor";
export const isAdmin = (me: Me) => me.team.role === "admin";
/** Someone from outside the workspace who sees only what was shared with them. */
export const isGuest = (me: Me) => me.team.role === "guest";

const SignOutContext = createContext<(() => Promise<void>) | null>(null);

/** Signs out from anywhere under <SignedIn>. */
export function useSignOut(): () => Promise<void> {
  const signOut = useContext(SignOutContext);
  if (!signOut) throw new Error("useSignOut() needs <SignedIn> above it.");
  return signOut;
}

/**
 * Everything behind sign-in sits in here. The server already confirmed the session, so the children render at once
 * (on the server too) from the data their routes read with it; live queries run over the browser's Convex socket
 * and start once it has signed in (LiveReady). A session that ends (signed out in another tab, removed from the
 * team) sends the person back to sign-in.
 */
export function SignedIn({ me, fallback, children }: { me: Me; fallback: ReactNode; children: ReactNode }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { isAuthenticated, isLoading } = useConvexAuth();
  const [leaving, setLeaving] = useState(false);
  // The session read at sign-in steers routing; the page follows the live one, so a role an admin changes (or a
  // renamed team) shows at once: a demoted editor's open file turns view only without a reload.
  const live = useQuery(api.auth.me, isAuthenticated ? {} : "skip");
  const current = useMemo<Me>(() => (live?.team ? { ...me, ...live, team: live.team } : me), [me, live]);

  // Swap the page for the fallback before the token goes. Otherwise every live query re-runs signed out while
  // its component is still mounted, throws "forbidden" into the render, and React logs it on each sign-out.
  const signOut = async () => {
    flushSync(() => setLeaving(true));
    await authClient.signOut();
    forgetSession(queryClient);
    await navigate({ to: "/sign-in" });
  };

  const leave = () => {
    forgetSession(queryClient);
    void navigate({ to: "/sign-in" });
  };

  // "Last seen" follows people wherever they are in the app: a beat every two minutes while the tab is in view,
  // and one on coming back to it. The server writes at most once a minute.
  const seen = useMutation(api.members.seen);
  const paused = current.team.paused;
  useEffect(() => {
    // A paused workspace refuses the beat: its members only see the paused screen.
    if (!isAuthenticated || paused) return;
    const beat = () => {
      if (document.visibilityState === "visible") void seen({}).catch(() => {});
    };
    beat();
    const timer = setInterval(beat, SEEN_BEAT_MS);
    document.addEventListener("visibilitychange", beat);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", beat);
    };
  }, [isAuthenticated, paused, seen]);

  // The cached session can outlive the real one. Convex is the authority: once it settles on signed out, leave.
  useEffect(() => {
    if (isLoading || isAuthenticated) return;
    const settle = setTimeout(() => {
      forgetSession(queryClient);
      void navigate({ to: "/sign-in" });
    }, 1500);
    return () => clearTimeout(settle);
  }, [isAuthenticated, isLoading, navigate, queryClient]);

  // The page renders at once, from the server's render through to the socket signing in: until then its live queries
  // wait (LiveReady) and show what the server read for it. Only a socket that settles on signed out, or a sign-out
  // under way, swaps it for the fallback.
  const signedOut = leaving || (!isLoading && !isAuthenticated);
  return (
    <MeContext.Provider value={current}>
      <SignOutContext.Provider value={signOut}>
        <SignedOutBoundary onSignedOut={leave} fallback={fallback}>
          <LiveReady.Provider value={isAuthenticated && !leaving}>{signedOut ? fallback : children}</LiveReady.Provider>
        </SignedOutBoundary>
      </SignOutContext.Provider>
    </MeContext.Provider>
  );
}
