// Better Auth's cookies as the cross-domain plugin keeps them in this origin's localStorage, read without loading
// Better Auth itself. The app's boot module (src/boot.ts) runs before the rest of the bundle and needs the session
// and the Convex token synchronously, so this has no imports.

/** The localStorage key @convex-dev/better-auth's cross-domain plugin keeps cookies under (default prefix). */
const COOKIE_KEY = "better-auth_cookie";
/** Better Auth's cookie holding the person's current Convex token (see @convex-dev/better-auth's convex plugin). */
const JWT_COOKIE = ".convex_jwt";
const SESSION_COOKIE = ".session_token";
/** Tokens closer to expiry than this are fetched fresh, so the socket never starts on one about to lapse. */
const MIN_TOKEN_LIFE_S = 120;

type Stored = Record<string, { value?: string; expires?: string | null }>;

/** The stored cookies, expired ones left out, the same way the plugin's getCookie() reads them. */
export function readStoredCookies(storage: Pick<Storage, "getItem"> | null = safeStorage()): Map<string, string> {
  const cookies = new Map<string, string>();
  let parsed: Stored = {};
  try {
    parsed = JSON.parse(storage?.getItem(COOKIE_KEY) ?? "{}") as Stored;
  } catch {
    return cookies;
  }
  const now = Date.now();
  for (const [name, cookie] of Object.entries(parsed ?? {})) {
    if (!cookie?.value) continue;
    if (cookie.expires && new Date(cookie.expires).getTime() < now) continue;
    cookies.set(name, cookie.value);
  }
  return cookies;
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // Storage blocked: nobody is signed in on this browser as far as this page can tell.
    return null;
  }
}

/** The stored cookie whose name ends with `suffix` (names carry a `__Secure-` prefix on HTTPS). */
export function storedCookie(suffix: string, cookies = readStoredCookies()): string | null {
  for (const [name, value] of cookies) if (name.endsWith(suffix) && value) return value;
  return null;
}

/** The stored Better Auth session token, or null when nobody is signed in on this browser. */
export function storedSessionToken(): string | null {
  return storedCookie(SESSION_COOKIE);
}

/**
 * The Convex token Better Auth left in stored cookies, when it still has a while to live. Only a shortcut: Convex
 * checks the token's signature and expiry on every use, and a refused or missing one falls back to a fresh one.
 */
export function storedConvexToken(): string | null {
  const token = storedCookie(JWT_COOKIE);
  if (!token) return null;
  const exp = jwtExpiry(token);
  if (exp === null || exp - Date.now() / 1000 < MIN_TOKEN_LIFE_S) return null;
  return token;
}

export function jwtExpiry(token: string): number | null {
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

/**
 * A short, non-reversible tag for a session token: the cached session (lib/session.ts) is only trusted for the very
 * session it was read with, so another sign-in on this browser never starts from the last person's copy.
 */
export function sessionTag(token: string): string {
  // FNV-1a, twice with different seeds, for 64 bits: collisions here only mean a cache miss.
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ token.length;
  for (let i = 0; i < token.length; i++) {
    const c = token.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}
