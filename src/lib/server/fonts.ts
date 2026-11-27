import { FONT_TYPES, MAX_FONT_BYTES, sniffFontFormat } from "../../../convex/lib/fontMeta";
import { type FontClaims, verifyFontToken } from "../../../convex/lib/fontToken";

// Worker routes for team fonts, answered before TanStack Start (src/server.ts):
//   POST   /api/fonts                  upload one font file (editors and admins), body is the file
//   DELETE /api/fonts?family=Name      remove a family (or ?fontId=... for one weight)
// Both carry a font pass from Convex (fonts.pass). Files land in R2 under fonts/<teamId>/ and are served by
// /api/assets like images. Name, weight and style come in headers, URI-encoded; Convex cleans them.

export type FontBindings = {
  FILES: Pick<R2Bucket, "put" | "delete">;
  ROOM_TOKEN_SECRET?: string;
  INTERNAL_API_SECRET?: string;
  CONVEX_SITE_URL?: string;
};

const fail = (status: number, error: string) => Response.json({ ok: false, error }, { status });

export function isFontRoute(pathname: string): boolean {
  return pathname === "/api/fonts";
}

function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function claimsFor(request: Request, env: FontBindings): Promise<FontClaims | Response> {
  if (!env.ROOM_TOKEN_SECRET) return fail(503, "ROOM_TOKEN_SECRET is not set on the Worker.");
  const header = request.headers.get("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const claims = await verifyFontToken(token, env.ROOM_TOKEN_SECRET);
  return claims ?? fail(401, "Your upload pass expired. Try again.");
}

async function convex(env: FontBindings, path: string, body: unknown): Promise<Response> {
  const base = env.CONVEX_SITE_URL?.trim().replace(/\/+$/, "");
  const secret = env.INTERNAL_API_SECRET?.trim();
  if (!base || !secret) return fail(503, "CONVEX_SITE_URL or INTERNAL_API_SECRET is not set on the Worker.");
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const header = (request: Request, name: string) => {
  try {
    return decodeURIComponent(request.headers.get(name) ?? "");
  } catch {
    return "";
  }
};

export async function handleFontRoute(request: Request, env: FontBindings): Promise<Response> {
  const claims = await claimsFor(request, env);
  if (claims instanceof Response) return claims;

  if (request.method === "DELETE") {
    const url = new URL(request.url);
    const family = url.searchParams.get("family");
    const fontId = url.searchParams.get("fontId");
    if (!family && !fontId) return fail(400, "Say which font to remove.");
    const response = await convex(env, "/fonts/unregister", { teamId: claims.teamId, family, fontId });
    if (!response.ok) return fail(502, `Removing the font failed (${response.status}).`);
    const { keys } = (await response.json()) as { keys: string[] };
    await Promise.all(
      keys.filter((key) => key.startsWith(`fonts/${claims.teamId}/`)).map((key) => env.FILES.delete(key)),
    );
    return Response.json({ ok: true, removed: keys.length });
  }

  if (request.method !== "POST") return fail(405, "Method not allowed.");
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > MAX_FONT_BYTES) return fail(413, "Fonts can be up to 10 MB.");
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > MAX_FONT_BYTES) return fail(413, "Fonts can be up to 10 MB.");
  const format = sniffFontFormat(body);
  if (!format) return fail(415, "That isn't a font Straye can use (WOFF2, WOFF, TTF or OTF).");

  const family = header(request, "X-Font-Family").trim();
  const weight = Number(header(request, "X-Font-Weight") || "400");
  const style = header(request, "X-Font-Style") === "italic" ? "italic" : "normal";
  const fileName = header(request, "X-Font-File") || `font.${format}`;
  if (!family) return fail(400, "The font needs a family name.");

  const key = `fonts/${claims.teamId}/${randomKey()}.${format}`;
  await env.FILES.put(key, body, {
    httpMetadata: { contentType: FONT_TYPES[format], cacheControl: "public, max-age=31536000, immutable" },
    customMetadata: { teamId: claims.teamId, uploadedBy: claims.userId },
  });
  const response = await convex(env, "/fonts/register", {
    teamId: claims.teamId,
    userId: claims.userId,
    family,
    weight: Number.isFinite(weight) ? weight : 400,
    style,
    key,
    format,
    fileName,
    size: body.byteLength,
  });
  if (!response.ok) {
    await env.FILES.delete(key);
    return fail(502, `Saving the font failed (${response.status}).`);
  }
  const result = (await response.json()) as { id: string | null; previous: string | null };
  if (result.previous) await env.FILES.delete(result.previous);
  if (!result.id) return fail(403, "That font doesn't belong to your team.");
  return Response.json({ ok: true, id: result.id, url: `/api/assets/${key}` });
}
