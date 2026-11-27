import { safeEqual, toBase64Url } from "./crypto";

// Room tokens let a browser into a file's sync room on the Worker. Convex checks membership and role, then signs
// the claims below with ROOM_TOKEN_SECRET, which the Worker also holds; the Worker checks the signature and expiry
// before it upgrades the socket. Web Crypto only, so both sides run this same file. No Convex imports here.

export type RoomRole = "admin" | "editor" | "viewer";

export type RoomClaims = {
  fileId: string;
  userId: string;
  name: string;
  role: RoomRole;
  /** Milliseconds since the epoch. */
  exp: number;
};

/** Long enough to open a socket and upload an image; the client asks for a new one on every reconnect. */
export const ROOM_TOKEN_TTL_MS = 10 * 60 * 1000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message))));
}

export async function signRoomToken(claims: RoomClaims, secret: string): Promise<string> {
  if (!secret) throw new Error("ROOM_TOKEN_SECRET is not set.");
  const body = toBase64Url(encoder.encode(JSON.stringify(claims)));
  return `${body}.${await hmac(secret, body)}`;
}

const ROLES = new Set<string>(["admin", "editor", "viewer"]);

/** The claims when the signature is good and the token is unexpired, else null. */
export async function verifyRoomToken(token: string, secret: string, now = Date.now()): Promise<RoomClaims | null> {
  if (!secret || !token) return null;
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  if (!safeEqual(signature, await hmac(secret, body))) return null;
  let claims: RoomClaims;
  try {
    claims = JSON.parse(decoder.decode(fromBase64Url(body))) as RoomClaims;
  } catch {
    return null;
  }
  if (
    typeof claims.fileId !== "string" ||
    typeof claims.userId !== "string" ||
    typeof claims.exp !== "number" ||
    !ROLES.has(claims.role)
  ) {
    return null;
  }
  return claims.exp > now ? claims : null;
}

export const canEdit = (role: RoomRole) => role === "admin" || role === "editor";

/**
 * A pass sent over an open socket to renew it. It counts only for the socket's own file and person, so a socket
 * can take on a new role or a later expiry but never become somebody else. Link visitors get a new anonymous id
 * with every pass, so one anonymous pass renews another.
 */
export async function verifyRenewal(
  token: string,
  secret: string,
  socket: { fileId: string; userId: string },
  now = Date.now(),
): Promise<RoomClaims | null> {
  const claims = await verifyRoomToken(token, secret, now);
  if (!claims || claims.fileId !== socket.fileId) return null;
  const anonymous = claims.userId.startsWith("anon:") && socket.userId.startsWith("anon:");
  return claims.userId === socket.userId || anonymous ? claims : null;
}
