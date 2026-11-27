import { safeEqual, toBase64Url } from "./crypto";

// Font passes let an editor's browser upload or remove team fonts through the Worker, which holds the R2 bucket.
// Convex checks the role and signs the claims with ROOM_TOKEN_SECRET (the secret the Worker already verifies room
// tokens with); the `kind` field keeps a font pass from ever passing as a room token, and the other way round.
// Web Crypto only, so Convex and the Worker both run this file. No Convex imports here.

export type FontClaims = {
  kind: "fonts";
  teamId: string;
  userId: string;
  role: "admin" | "editor";
  /** Milliseconds since the epoch. */
  exp: number;
};

export const FONT_TOKEN_TTL_MS = 5 * 60 * 1000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`fonts.${message}`))));
}

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export async function signFontToken(claims: FontClaims, secret: string): Promise<string> {
  if (!secret) throw new Error("ROOM_TOKEN_SECRET is not set.");
  const body = toBase64Url(encoder.encode(JSON.stringify(claims)));
  return `${body}.${await hmac(secret, body)}`;
}

/** The claims when the signature is good, the pass is for fonts and it hasn't expired; else null. */
export async function verifyFontToken(token: string, secret: string, now = Date.now()): Promise<FontClaims | null> {
  if (!secret || !token) return null;
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  if (!safeEqual(signature, await hmac(secret, body))) return null;
  let claims: FontClaims;
  try {
    claims = JSON.parse(decoder.decode(fromBase64Url(body))) as FontClaims;
  } catch {
    return null;
  }
  if (
    claims.kind !== "fonts" ||
    typeof claims.teamId !== "string" ||
    typeof claims.userId !== "string" ||
    (claims.role !== "admin" && claims.role !== "editor") ||
    typeof claims.exp !== "number"
  ) {
    return null;
  }
  return claims.exp > now ? claims : null;
}
