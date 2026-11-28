import type { PersistedClient } from "@tanstack/query-persist-client-core";
import { ConvexReactClient } from "convex/react";
import { ConvexAuthController } from "./lib/convex-auth";
import { MARKS, markOnce } from "./lib/perf";
import { readPersisted } from "./lib/query-store";
import type { Session } from "./lib/session";
import { readSessionSnapshot } from "./lib/session-snapshot";
import { storedSessionToken } from "./lib/stored-auth";

// The first code the app runs, loaded by index.html as an entry of its own (and imported by main.tsx, which gets the
// same instance). Its imports are small, so it runs while the browser is still loading React, the router and the
// pages: by the time the app renders, the Convex socket is connecting and signing in, and the dashboard's cached
// data is being read from IndexedDB.

markOnce(MARKS.boot);

const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
if (!convexUrl) throw new Error("VITE_CONVEX_URL is not set. Run `bunx convex dev --once` to write .env.local.");

/**
 * The tab's one Convex client. `initialAuthTokenReuse` keeps the stored token once Convex accepts it, rather than
 * fetching a fresh one straight away and signing in a second time (which re-runs every query); a new one is fetched
 * ahead of its expiry as usual.
 */
export const convexClient = new ConvexReactClient(convexUrl, { initialAuthTokenReuse: true });

/** The socket's sign-in (lib/convex-auth.ts). */
export const convexAuth = new ConvexAuthController(convexClient);

/** Who was signed in when this browser last read the session, if that session is still the stored one. */
export const bootSession: Session | null = storedSessionToken() ? readSessionSnapshot<Session>() : null;

// Someone is signed in on this browser: open the socket and sign it in with the stored token now. Signed out, the
// socket waits until something needs it (the sign-in page doesn't).
if (storedSessionToken()) convexAuth.signIn();

declare global {
  interface Window {
    /** The read of the dashboard's cached queries index.html starts while this code is still loading. */
    __strayeCache?: Promise<PersistedClient | undefined>;
  }
}

/** The dashboard's cached queries (lib/query-persist.ts); only read when there is someone to show them to. */
export const persistedQueries: Promise<PersistedClient | undefined> = bootSession
  ? (window.__strayeCache ?? readPersisted())
  : Promise.resolve(undefined);
