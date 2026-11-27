import { MAX_VIDEO_BYTES } from "@straye/doc";
import { bearerMatches } from "../../../convex/lib/crypto";
import { canEdit, type RoomClaims, verifyRoomToken } from "../../../convex/lib/roomToken";
import { thumbnailFormatOf } from "../../../convex/lib/thumbnails";
import { THUMBNAIL_FORMAT } from "../page-thumbnail";
import { exportLinkValid } from "./export-links";
import { publishLibrary, serveLibrary, servePublished } from "./libraries";
import { thumbnailImage } from "./mcp/browser";
import { RENDER_TOKEN_TTL_MS, signRenderToken } from "./mcp/render-token";
import { thumbnailTarget } from "./paged-host";

// Worker routes for a file's uploads, handled before TanStack Start sees the request (see src/server.ts). The live
// docs, versions, search and presence are in Convex (convex/sync.ts, convex/docOps.ts); what stays here is what lives
// in R2 until it moves too:
//   POST /api/rooms/:fileId/assets             upload an image or a video (editors), returns its URL
//   POST /api/rooms/:fileId/thumbnail          replace the file's thumbnail (editors)
//   POST /api/rooms/:fileId/library            publish the file as a team library (editors, libraries.ts)
//   GET  /api/rooms/:fileId/library            the version this file published last, to compare before publishing
//   GET  /api/rooms/:fileId/libraries/:id      a team library's latest version, for this file (libraries.ts)
//   GET  /api/assets/:key                      read an upload or thumbnail (byte ranges for video), or a signed export
//   POST /api/internal/files/purge             Convex only: delete a deleted file's R2 objects
//   POST /api/internal/files/thumbnail         Convex only: draw a file's thumbnail on the server now (backfill)
//   POST /api/internal/teams/purge-fonts       Convex only: delete a deleted team's uploaded fonts from R2
// Room passes (convex/lib/roomToken.ts) authorise the file routes, INTERNAL_API_SECRET the internal ones. Asset
// keys carry a random part, so an asset URL is a capability: whoever has the file can see its images, and
// the link alone is enough, as with a CDN link.

export type RoomBindings = {
  FILES: Pick<R2Bucket, "put" | "get" | "head" | "delete" | "list">;
  ROOM_TOKEN_SECRET?: string;
  INTERNAL_API_SECRET?: string;
  CONVEX_SITE_URL?: string;
  /** Browser Rendering, for drawing a file's thumbnail on the server (the backfill). */
  BROWSER?: Fetcher;
};

/** A 25 MB per-image limit. */
export const MAX_ASSET_BYTES = 25 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;

const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
};

/** Video fills (packages/doc video.ts): MP4 or WebM, up to MAX_VIDEO_BYTES (50 MB). */
const VIDEO_TYPES: Record<string, string> = { "video/mp4": "mp4", "video/webm": "webm" };

/** Whether the first bytes are the container the type claims: an ISO BMFF ftyp box, or WebM's EBML header. */
export function sniffVideo(type: string, body: Uint8Array): boolean {
  if (type === "video/webm") return body[0] === 0x1a && body[1] === 0x45 && body[2] === 0xdf && body[3] === 0xa3;
  return String.fromCharCode(...body.subarray(4, 8)) === "ftyp";
}

const fail = (status: number, error: string) => Response.json({ ok: false, error }, { status });

export function isRoomRoute(pathname: string): boolean {
  return (
    pathname.startsWith("/api/rooms/") ||
    pathname.startsWith("/api/assets/") ||
    pathname.startsWith("/api/internal/files/") ||
    pathname.startsWith("/api/internal/teams/")
  );
}

async function claimsFor(env: RoomBindings, fileId: string, token: string | null) {
  if (!env.ROOM_TOKEN_SECRET) return { error: fail(503, "ROOM_TOKEN_SECRET is not set on the Worker.") };
  const claims = token ? await verifyRoomToken(token, env.ROOM_TOKEN_SECRET) : null;
  if (!claims || claims.fileId !== fileId)
    return { error: fail(401, "Your pass to this file expired. Reload to get a new one.") };
  return { claims };
}

function bearer(request: Request): string | null {
  const header = request.headers.get("Authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7) : null;
}

function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function handleRoomRoute(request: Request, env: RoomBindings): Promise<Response> {
  const url = new URL(request.url);

  if (url.pathname.startsWith("/api/assets/")) {
    if (request.method !== "GET" && request.method !== "HEAD") return fail(405, "Method not allowed.");
    return serveAsset(decodeURIComponent(url.pathname.slice("/api/assets/".length)), url.searchParams, env, request);
  }

  if (url.pathname.startsWith("/api/internal/files/")) return handleInternal(request, env, url.pathname);
  if (url.pathname.startsWith("/api/internal/teams/")) return handleTeamInternal(request, env, url.pathname);

  const [, , , fileId, action] = url.pathname.split("/");
  if (!fileId || !/^[\w-]+$/.test(fileId)) return fail(404, "Not found.");

  if (!action) return fail(404, "Not found.");

  if (action === "libraries" && request.method === "GET") {
    const { claims, error } = await claimsFor(env, fileId, bearer(request));
    if (error) return error;
    return serveLibrary(env, claims, decodeURIComponent(url.pathname.split("/")[5] ?? ""));
  }

  if (action === "library" && request.method === "GET") {
    const { claims, error } = await claimsFor(env, fileId, bearer(request));
    if (error) return error;
    return servePublished(env, claims);
  }

  if (request.method !== "POST") return fail(405, "Method not allowed.");
  const { claims, error } = await claimsFor(env, fileId, bearer(request));
  if (error) return error;
  if (!canEdit(claims.role)) return fail(403, "Viewers can open files but not change them.");

  if (action === "assets") return uploadAsset(request, env, claims);
  if (action === "thumbnail") return uploadThumbnail(request, env, claims);
  if (action === "library") return publishLibrary(request, env, claims);
  return fail(404, "Not found.");
}

/** What drawing and saving a file's thumbnail on the server came to (the backfill, captureThumbnail). */
export type ThumbnailResult = { ok: boolean; skipped?: string; key?: string; error?: string };

async function readBody(request: Request, limit: number, what = "Images"): Promise<Uint8Array | Response> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  const tooBig = `${what} can be up to ${Math.round(limit / 1024 / 1024)} MB.`;
  if (declared > limit) return fail(413, tooBig);
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > limit) return fail(413, tooBig);
  if (body.byteLength === 0) return fail(400, `The ${what === "Images" ? "image" : "video"} is empty.`);
  return body;
}

async function uploadAsset(request: Request, env: RoomBindings, claims: RoomClaims): Promise<Response> {
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const video = VIDEO_TYPES[type];
  const extension = IMAGE_TYPES[type] ?? video;
  if (!extension)
    return fail(415, "That isn't an image or video Straye can place (PNG, JPG, WebP, GIF, AVIF, SVG, MP4 or WebM).");
  const body = video ? await readBody(request, MAX_VIDEO_BYTES, "Videos") : await readBody(request, MAX_ASSET_BYTES);
  if (body instanceof Response) return body;
  if (video && !sniffVideo(type, body)) return fail(415, `That file isn't a playable ${video.toUpperCase()} video.`);
  const key = `assets/${claims.fileId}/${randomKey()}.${extension}`;
  await env.FILES.put(key, body, {
    httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" },
    customMetadata: { fileId: claims.fileId, uploadedBy: claims.userId },
  });
  return Response.json({ ok: true, key, url: `/api/assets/${key}` });
}

async function uploadThumbnail(request: Request, env: RoomBindings, claims: RoomClaims): Promise<Response> {
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (type !== "image/webp" && type !== "image/png" && type !== "image/jpeg")
    return fail(415, "Thumbnails are images.");
  const body = await readBody(request, MAX_THUMBNAIL_BYTES);
  if (body instanceof Response) return body;
  // The editor says which picture format it drew (convex/lib/thumbnails.ts); older editors say nothing, which is 1.
  const format = thumbnailFormatOf(request.headers.get("X-Thumbnail-Format"));
  const saved = await saveThumbnail(env, claims.fileId, body, type as ThumbnailType, format);
  if (!saved.ok) return fail(saved.status, saved.error);
  return Response.json({ ok: true, key: saved.key, url: `/api/assets/${saved.key}` });
}

type ThumbnailType = "image/webp" | "image/png" | "image/jpeg";

/**
 * Draws a file's thumbnail on the server: its first page's top-level nodes (room-thumbnail.ts, read in Convex), from
 * the signed render page, by Browser Rendering, then stored as an editor's upload is.
 */
export async function captureThumbnail(env: RoomBindings, fileId: string, origin: string): Promise<ThumbnailResult> {
  const secret = env.ROOM_TOKEN_SECRET?.trim();
  if (!env.BROWSER || !secret) return { ok: false, skipped: "BROWSER or ROOM_TOKEN_SECRET is not set" };
  try {
    const target = await thumbnailTarget(env, fileId);
    if (!target) return { ok: false, skipped: "the file's first page has nothing to draw" };
    const token = await signRenderToken(
      { fileId, pageId: target.pageId, nodeIds: target.nodeIds, exp: Date.now() + RENDER_TOKEN_TTL_MS },
      secret,
    );
    const url = `${origin.replace(/\/$/, "")}/api/render/${fileId}?token=${encodeURIComponent(token)}`;
    const bytes = await thumbnailImage({ BROWSER: env.BROWSER }, url, target.nodeIds, target.background);
    const saved = await saveThumbnail(env, fileId, bytes, "image/webp", THUMBNAIL_FORMAT);
    return saved.ok ? { ok: true, key: saved.key } : { ok: false, error: saved.error };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export type ThumbnailBindings = Pick<RoomBindings, "CONVEX_SITE_URL" | "INTERNAL_API_SECRET"> & {
  FILES: Pick<R2Bucket, "put" | "delete">;
};

/**
 * Stores a file's new thumbnail under thumbnails/<fileId>/, points the file at it in Convex and deletes the one it
 * replaces. Shared by editors' uploads and the server's own captures (captureThumbnail). `format` is
 * the picture's THUMBNAIL_FORMAT, stored with it so pictures of an older format get redrawn.
 */
export async function saveThumbnail(
  env: ThumbnailBindings,
  fileId: string,
  body: Uint8Array,
  type: ThumbnailType,
  format: number,
): Promise<{ ok: true; key: string } | { ok: false; status: number; error: string }> {
  const key = `thumbnails/${fileId}/${randomKey()}.${IMAGE_TYPES[type]}`;
  await env.FILES.put(key, body, {
    httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" },
  });

  const base = env.CONVEX_SITE_URL?.trim().replace(/\/+$/, "");
  const secret = env.INTERNAL_API_SECRET?.trim();
  if (!base || !secret) {
    await env.FILES.delete(key);
    return { ok: false, status: 503, error: "CONVEX_SITE_URL or INTERNAL_API_SECRET is not set on the Worker." };
  }
  const response = await fetch(`${base}/rooms/thumbnail`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fileId, key, format }),
  });
  if (!response.ok) {
    await env.FILES.delete(key);
    return { ok: false, status: 502, error: `Saving the thumbnail failed (${response.status}).` };
  }
  const { previous } = (await response.json()) as { previous: string | null };
  if (previous) await env.FILES.delete(previous);
  return { ok: true, key };
}

/**
 * A single byte range from a Range header ("bytes=0-", "bytes=100-199", "bytes=-500") for an object of `size`
 * bytes, or null to send it whole. Several ranges aren't asked for by video players, so they get the whole object.
 */
export function byteRange(
  header: string | null,
  size: number,
): { offset: number; length: number } | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!match || (match[1] === "" && match[2] === "")) return null;
  let start: number;
  let end: number;
  if (match[1] === "") {
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
  }
  if (start >= size || end < start) return "unsatisfiable";
  return { offset: start, length: end - start + 1 };
}

async function serveAsset(
  key: string,
  query: URLSearchParams,
  env: RoomBindings,
  request?: Request,
): Promise<Response> {
  // exports/ holds files the MCP export tools made (src/lib/server/mcp/handler.ts), which download as attachments
  // through a signed link that lasts an hour (export-links.ts); fonts/ holds team font uploads (fonts.ts).
  if (!/^(assets|thumbnails|exports|fonts)\/[\w-]+\/[a-f0-9]{24}\.\w+$/.test(key)) return fail(404, "Not found.");
  if (key.startsWith("exports/") && !(await exportLinkValid(key, query, env.ROOM_TOKEN_SECRET?.trim() ?? "")))
    return fail(403, "This download link expired or isn't valid. Export again for a new one.");
  // Video players seek (and Chrome loops) with byte ranges; answered whole, a clip can't be scrubbed.
  const rangeHeader = /\.(mp4|webm)$/.test(key) ? (request?.headers.get("Range") ?? null) : null;
  let range: { offset: number; length: number } | null = null;
  if (rangeHeader) {
    const head = await env.FILES.head(key);
    if (!head) return fail(404, "Not found.");
    const wanted = byteRange(rangeHeader, head.size);
    if (wanted === "unsatisfiable")
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${head.size}` } });
    range = wanted;
  }
  const object = await env.FILES.get(key, range ? { range } : undefined);
  if (!object) return fail(404, "Not found.");
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("X-Content-Type-Options", "nosniff");
  // SVGs can carry script; served as images, sandboxed, they can't run it on our origin.
  headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  if (/\.(mp4|webm)$/.test(key)) headers.set("Accept-Ranges", "bytes");
  if (range) {
    headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
    headers.set("Content-Length", String(range.length));
    return new Response(object.body, { status: 206, headers });
  }
  return new Response(object.body, { headers });
}

// ---- Called by Convex through the gateway, with INTERNAL_API_SECRET ----

/** Everything a file owns in R2, by prefix. Versions and the docs are Convex's, which purges them (convex/purge.ts). */
export const FILE_PREFIXES = ["assets", "thumbnails", "exports", "libraries"] as const;

async function handleInternal(request: Request, env: RoomBindings, pathname: string): Promise<Response> {
  if (!env.INTERNAL_API_SECRET) return fail(503, "INTERNAL_API_SECRET is not set on the Worker.");
  if (!bearerMatches(request.headers.get("Authorization"), env.INTERNAL_API_SECRET)) return fail(401, "Unauthorized.");
  if (request.method !== "POST") return fail(405, "Method not allowed.");
  const body = (await request.json().catch(() => null)) as { fileId?: unknown } | null;
  const fileId = typeof body?.fileId === "string" ? body.fileId : "";
  if (!/^[\w-]+$/.test(fileId)) return fail(400, "Expected a fileId.");
  const action = pathname.slice("/api/internal/files/".length);

  if (action === "purge") {
    let objects = 0;
    for (const prefix of FILE_PREFIXES) objects += await deletePrefix(env, `${prefix}/${fileId}/`);
    return Response.json({ ok: true, objects, room: false });
  }
  if (action === "thumbnail") {
    // Backfill (convex/rooms.ts backfillThumbnails): the file's first page is drawn now, through this site.
    const result = await captureThumbnail(env, fileId, new URL(request.url).origin);
    return Response.json(result, { status: result.ok || result.skipped ? 200 : 502 });
  }
  return fail(404, "Not found.");
}

/** A deleted team's uploaded fonts (fonts/<teamId>/ in R2), for Convex's purge. The room count is always false. */
async function handleTeamInternal(request: Request, env: RoomBindings, pathname: string): Promise<Response> {
  if (!env.INTERNAL_API_SECRET) return fail(503, "INTERNAL_API_SECRET is not set on the Worker.");
  if (!bearerMatches(request.headers.get("Authorization"), env.INTERNAL_API_SECRET)) return fail(401, "Unauthorized.");
  if (request.method !== "POST") return fail(405, "Method not allowed.");
  if (pathname !== "/api/internal/teams/purge-fonts") return fail(404, "Not found.");
  const body = (await request.json().catch(() => null)) as { teamId?: unknown } | null;
  const teamId = typeof body?.teamId === "string" ? body.teamId : "";
  if (!/^[\w-]+$/.test(teamId)) return fail(400, "Expected a teamId.");
  return Response.json({ ok: true, objects: await deletePrefix(env, `fonts/${teamId}/`), room: false });
}
/** Lists from the start each round rather than following a cursor: each round deletes what the last one listed. */
async function deletePrefix(env: RoomBindings, prefix: string): Promise<number> {
  let deleted = 0;
  for (;;) {
    const page = await env.FILES.list({ prefix, limit: 1000 });
    const keys = page.objects.map((object) => object.key);
    if (!keys.length) return deleted;
    await env.FILES.delete(keys);
    deleted += keys.length;
  }
}
