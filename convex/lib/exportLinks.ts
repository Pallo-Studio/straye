import { safeEqual, toBase64Url } from "./crypto";

// Download links for the files the MCP export tools make (exports/<fileId>/, assets.ts storeExport). An export can be a whole design
// as a PDF, so its link is signed and lasts an hour rather than being public to whoever learns the key: long enough
// for the agent to fetch it right after the call, short enough that a link pasted somewhere stops working. Signed
// with ROOM_TOKEN_SECRET under its own "export" label, so it can't stand in for a room or render token. Uploaded
// images and thumbnails stay plain capability URLs, since the canvas and dashboard show them in <img> tags.

export const EXPORT_LINK_TTL_MS = 60 * 60_000;

const encoder = new TextEncoder();

async function sign(secret: string, key: string, expires: number): Promise<string> {
  const hmac = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return toBase64Url(
    new Uint8Array(await crypto.subtle.sign("HMAC", hmac, encoder.encode(`export.${key}.${expires}`))),
  );
}

/** The query string that lets the Convex `/assets/<key>` route serve an export until `expires` (ms since the epoch). */
export async function exportLinkQuery(key: string, secret: string, now = Date.now()): Promise<string> {
  if (!secret) throw new Error("ROOM_TOKEN_SECRET is not set.");
  const expires = now + EXPORT_LINK_TTL_MS;
  return `expires=${expires}&sig=${await sign(secret, key, expires)}`;
}

/** Whether a request's query string still opens the export at `key`. */
export async function exportLinkValid(key: string, query: URLSearchParams, secret: string, now = Date.now()) {
  const expires = Number(query.get("expires"));
  const signature = query.get("sig") ?? "";
  if (!secret || !signature || !Number.isFinite(expires) || expires <= now) return false;
  return safeEqual(signature, await sign(secret, key, expires));
}
