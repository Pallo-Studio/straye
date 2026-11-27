import { safeEqual, toBase64Url } from "../../../../convex/lib/crypto";

// A short-lived pass to the internal render page (/api/render/:fileId), handed to Browser Rendering so it can load
// one file's nodes and nothing else. Signed with ROOM_TOKEN_SECRET under its own "render" label, so it can never
// be mistaken for a room token, and it lasts a minute.

export const RENDER_TOKEN_TTL_MS = 60_000;

/**
 * `pageId` is set for a page of a paged file: the render page then draws from that page's doc (convex/docOps.ts
 * renderHtml). `pages` names nodes on several pages of one (a combined PDF, a site's shader stills): the render page
 * draws each page's part, one after another, in that order.
 */
export type RenderClaims = {
  fileId: string;
  nodeIds: string[];
  exp: number;
  pageId?: string;
  pages?: { pageId: string; nodeIds: string[] }[];
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function sign(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`render.${body}`))));
}

export async function signRenderToken(claims: RenderClaims, secret: string): Promise<string> {
  if (!secret) throw new Error("ROOM_TOKEN_SECRET is not set.");
  const body = toBase64Url(encoder.encode(JSON.stringify(claims)));
  return `${body}.${await sign(secret, body)}`;
}

export async function verifyRenderToken(token: string, secret: string, now = Date.now()): Promise<RenderClaims | null> {
  if (!secret || !token) return null;
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  if (!safeEqual(signature, await sign(secret, body))) return null;
  try {
    const base64 = body.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
    const claims = JSON.parse(decoder.decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))) as RenderClaims;
    if (
      typeof claims.fileId !== "string" ||
      !Array.isArray(claims.nodeIds) ||
      typeof claims.exp !== "number" ||
      (claims.pageId !== undefined && typeof claims.pageId !== "string") ||
      (claims.pages !== undefined &&
        (!Array.isArray(claims.pages) ||
          !claims.pages.every((page) => typeof page?.pageId === "string" && Array.isArray(page.nodeIds))))
    )
      return null;
    return claims.exp > now ? claims : null;
  } catch {
    return null;
  }
}
