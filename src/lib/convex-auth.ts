import type { ConvexReactClient } from "convex/react";
import { createContext, useContext, useSyncExternalStore } from "react";
import { storedConvexToken } from "./stored-auth";

// The Convex socket's sign-in, kept outside React. The app's boot module (src/boot.ts) makes one of these with the
// Convex client before React has loaded, and when Better Auth's cookies say someone is signed in it signs the socket
// in at once with the Convex token Better Auth stored (lib/stored-auth.ts), so the socket's handshake and sign-in
// overlap with downloading the app. React then only follows it (router.tsx's AuthBridge and useConvexAuth below):
// unlike ConvexProviderWithAuth, mounting the app never hands Convex a second token getter, which would sign the
// socket in again and make the server re-run every query.

export type ConvexAuthState = { isLoading: boolean; isAuthenticated: boolean };

type FetchToken = (args: { forceRefreshToken: boolean }) => Promise<string | null>;

export class ConvexAuthController {
  private state: ConvexAuthState = { isLoading: false, isAuthenticated: false };
  private readonly listeners = new Set<() => void>();
  private active = false;
  /** Bumped on every sign-in and sign-out, so an answer for an earlier one is ignored. */
  private version = 0;
  private token: string | null = null;
  private first: string | null = null;
  private pending: Promise<string | null> | null = null;
  private refresher: (() => Promise<string | null>) | null = null;
  private waitingForRefresher: Array<() => void> = [];

  constructor(private readonly client: Pick<ConvexReactClient, "setAuth" | "clearAuth">) {}

  /**
   * How a fresh token is fetched (Better Auth's /convex/token, lib/auth-client.ts). Installed by the app once its
   * bundle has loaded; a token asked for before that waits for it.
   */
  setRefresher(refresh: () => Promise<string | null>) {
    this.refresher = refresh;
    for (const wake of this.waitingForRefresher.splice(0)) wake();
  }

  get snapshot(): ConvexAuthState {
    return this.state;
  }

  /** Whether the socket has been told to sign in (it may still be waiting for Convex to confirm). */
  get signedIn(): boolean {
    return this.active;
  }

  /** Whether a token has been fetched or confirmed, as ConvexProviderWithAuth's `hasToken` was. */
  get hasToken(): boolean {
    return this.token !== null;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(next: ConvexAuthState) {
    if (next.isLoading === this.state.isLoading && next.isAuthenticated === this.state.isAuthenticated) return;
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }

  /**
   * Signs the socket in. The first token is the one Better Auth stored, when it still has a while to live; any later
   * one (Convex refused it, or it is about to expire) comes from the refresher.
   */
  signIn(): void {
    if (this.active) return;
    this.active = true;
    const version = ++this.version;
    this.first = storedConvexToken();
    this.set({ isLoading: true, isAuthenticated: false });
    this.client.setAuth(this.fetchAccessToken, (ok) => {
      if (version !== this.version) return;
      if (!ok) this.token = null;
      this.set({ isLoading: false, isAuthenticated: ok });
    });
  }

  /** Signs the socket out (nobody is signed in, here or in another tab). */
  signOut(): void {
    this.version++;
    this.token = null;
    this.first = null;
    this.pending = null;
    if (this.active) {
      this.active = false;
      this.client.clearAuth();
    }
    this.set({ isLoading: false, isAuthenticated: false });
  }

  /** Someone else is signed in now: nothing fetched for the last person may be reused. */
  restart(signedIn: boolean): void {
    this.signOut();
    if (signedIn) this.signIn();
  }

  private readonly fetchAccessToken: FetchToken = async ({ forceRefreshToken }) => {
    if (this.token && !forceRefreshToken) return this.token;
    if (!forceRefreshToken && this.first) {
      const first = this.first;
      this.first = null;
      this.token = first;
      return first;
    }
    this.first = null;
    if (!forceRefreshToken && this.pending) return this.pending;
    const version = this.version;
    const request = this.refresh()
      .catch(() => null)
      .then((next) => {
        if (this.pending === request) this.pending = null;
        if (version === this.version) this.token = next;
        return next;
      });
    this.pending = request;
    return request;
  };

  private async refresh(): Promise<string | null> {
    if (!this.refresher) await new Promise<void>((wake) => this.waitingForRefresher.push(wake));
    return (this.refresher as () => Promise<string | null>)();
  }
}

export const ConvexAuthContext = createContext<ConvexAuthController | null>(null);

/** The socket's sign-in state, as convex/react's useConvexAuth gives it under ConvexProviderWithAuth. */
export function useConvexAuth(): ConvexAuthState {
  const controller = useContext(ConvexAuthContext);
  if (!controller) throw new Error("useConvexAuth() needs the app's ConvexAuthContext above it (router.tsx).");
  return useSyncExternalStore(controller.subscribe, () => controller.snapshot);
}
