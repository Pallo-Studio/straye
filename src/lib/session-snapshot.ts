import { sessionTag, storedSessionToken } from "./stored-auth";

// The last session read (auth.me: who is signed in and on which team), kept in localStorage so the next load knows
// it synchronously: route checks pass at once and the dashboard paints from its cached data while the session is
// verified in the background (lib/session.ts). It is tagged with the Better Auth session it was read under and only
// used while that same session is stored, so signing in as someone else never starts from the last person's copy.
// It only steers routing and what paints first; every query and mutation is still checked by Convex.

const KEY = "straye:session";

type Snapshot<Me> = { tag: string; me: Me };

/** The cached session, when it belongs to the Better Auth session this browser holds now. */
export function readSessionSnapshot<Me extends { userId: string }>(): Me | null {
  const token = storedSessionToken();
  if (!token) return null;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const snapshot = JSON.parse(raw) as Snapshot<Me>;
    if (snapshot.tag !== sessionTag(token) || !snapshot.me?.userId) return null;
    return snapshot.me;
  } catch {
    return null;
  }
}

/** Keeps the session just read for the next load; a null (signed out) clears it. */
export function writeSessionSnapshot(me: { userId: string } | null): void {
  const token = storedSessionToken();
  try {
    if (!me || !token) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify({ tag: sessionTag(token), me } satisfies Snapshot<unknown>));
  } catch {
    // Storage full or blocked: the next load reads the session over the network, as it did before.
  }
}

export function clearSessionSnapshot(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing stored.
  }
}
