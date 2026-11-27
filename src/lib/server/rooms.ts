import { MAX_VIDEO_BYTES } from "@straye/doc";
import { bearerMatches } from "../../../convex/lib/crypto";
import { canEdit, type RoomClaims, verifyRoomToken } from "../../../convex/lib/roomToken";
import { thumbnailFormatOf } from "../../../convex/lib/thumbnails";
import { exportLinkValid } from "./export-links";
import { publishLibrary, serveLibrary, servePublished } from "./libraries";
import { pageStub, shellStub } from "./paged-rpc";
import { isRoomId, isRoomSocket, pageRoomName, parseRoomPath, shellRoomName } from "./room-routes";
import { MANIFEST_FORMAT } from "./version-manifest";

// Worker routes for live files, handled before TanStack Start sees the request (see src/server.ts):
//   GET  /api/rooms/:fileId/shell?token=...    WebSocket into the file's shell (FileShell), with ?page= tagging presence
//   GET  /api/rooms/:fileId/pages/:pageId?token=...  WebSocket into one page of the file (PageRoom)
//   GET  /api/rooms/:fileId/page-state/:pageId  that page's state as one update, ahead of its socket (bearer pass)
//   POST /api/rooms/:fileId/assets             upload an image or a video (editors), returns its URL
//   POST /api/rooms/:fileId/thumbnail          replace the file's thumbnail (editors)
//   POST /api/rooms/:fileId/versions           save a named version now (editors)
//   POST /api/rooms/:fileId/clone              fill a just-duplicated file from its original (editors)
//   GET  /api/rooms/:fileId/versions/:key      read a saved version, for preview and restore (anyone in the file);
//                                              its manifest, and with ?page= one page of it
//   POST /api/rooms/:fileId/versions/restore   restore a version on the server, page by page (editors)
//   POST /api/rooms/:fileId/detach             detach library instances on the file's pages (editors)
//   GET  /api/rooms/:fileId/search?q=...       the file's layer names and text, from its shell (anyone in the file)
//   POST /api/rooms/:fileId/library            publish the file as a team library (editors, libraries.ts)
//   GET  /api/rooms/:fileId/library            the version this file published last, to compare before publishing
//   GET  /api/rooms/:fileId/libraries/:id      a team library's latest version, for this file (libraries.ts)
//   GET  /api/assets/:key                      read an upload or thumbnail (byte ranges for video), or a signed export
//   POST /api/internal/files/purge             Convex only: delete a deleted file's R2 objects, shell and pages
//   POST /api/internal/files/close-visitors    Convex only: close a file's anonymous sockets (link sharing off)
//   POST /api/internal/files/thumbnail         Convex only: draw a file's thumbnail on the server now (backfill)
//   POST /api/internal/teams/purge-fonts       Convex only: delete a deleted team's uploaded fonts from R2
// Room tokens (convex/lib/roomToken.ts) authorise the room routes, INTERNAL_API_SECRET the internal ones. Asset
// keys carry a random part, so an asset URL is a capability: whoever has the file can see its images, and
// the link alone is enough, as with a CDN link.

export type RoomBindings = {
  /** A file's shell (file-shell.ts) and page rooms (page-room.ts). */
  FILE_SHELL: Pick<DurableObjectNamespace, "idFromName" | "get">;
  PAGE_ROOM: Pick<DurableObjectNamespace, "idFromName" | "get">;
  FILES: Pick<R2Bucket, "put" | "get" | "head" | "delete" | "list">;
  ROOM_TOKEN_SECRET?: string;
  INTERNAL_API_SECRET?: string;
  CONVEX_SITE_URL?: string;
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

  if (action && isRoomSocket(action)) return openSocket(request, env, url);
  if (!action) return fail(404, "Not found.");

  if (action === "versions" && request.method === "GET") {
    const { claims, error } = await claimsFor(env, fileId, bearer(request));
    if (error) return error;
    return serveVersion(
      url.pathname.slice(`/api/rooms/${fileId}/versions/`.length),
      env,
      claims,
      url.searchParams.get("page"),
    );
  }

  if (action === "search" && request.method === "GET") {
    const { claims, error } = await claimsFor(env, fileId, bearer(request));
    if (error) return error;
    return searchFile(url, env, claims);
  }

  if (action === "page-state" && request.method === "GET") {
    const { claims, error } = await claimsFor(env, fileId, bearer(request));
    if (error) return error;
    return servePageState(env, claims, url.pathname.split("/")[5] ?? "");
  }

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
  if (action === "versions" && url.pathname === `/api/rooms/${fileId}/versions/restore`)
    return restoreVersionRoute(request, env, claims);
  if (action === "versions") return nameVersion(request, env, claims);
  if (action === "clone") return cloneFrom(request, env, claims);
  if (action === "detach") return detachOnPages(request, env, claims);
  if (action === "library") return publishLibrary(request, env, claims);
  return fail(404, "Not found.");
}

/**
 * Upgrades into a file's shell or one of its page rooms. The headers say who is connecting; a shell socket also says
 * which page the browser has open, so its presence is tagged with it.
 */
async function openSocket(request: Request, env: RoomBindings, url: URL): Promise<Response> {
  const route = parseRoomPath(url.pathname);
  if (!route || (route.action === "pages" && !route.pageId)) return fail(404, "Not found.");
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return fail(426, "Expected a WebSocket.");
  const { claims, error } = await claimsFor(env, route.fileId, url.searchParams.get("token"));
  if (error) return error;
  const namespace = route.action === "shell" ? env.FILE_SHELL : env.PAGE_ROOM;
  const name = route.pageId ? pageRoomName(route.fileId, route.pageId) : shellRoomName(route.fileId);
  const stub = namespace.get(namespace.idFromName(name));
  const headers = new Headers(request.headers);
  headers.set("X-Room-User", claims.userId);
  headers.set("X-Room-Role", claims.role);
  headers.set("X-Room-File", route.fileId);
  headers.set("X-Room-Name", claims.name);
  // The socket lasts as long as its pass, unless the browser renews it over the socket (MESSAGE_AUTH).
  headers.set("X-Room-Expires", String(claims.exp));
  const page = route.pageId ?? url.searchParams.get("page") ?? "";
  if (page) headers.set("X-Room-Page", page);
  else headers.delete("X-Room-Page");
  return stub.fetch(new Request(request.url, { headers }));
}

/**
 * A page's whole state as one Yjs update, over HTTP. The browser loads pages this way ahead of their sockets: a
 * request rides the connection the app already has, where each socket needs a new one, and browsers open those one
 * at a time per host, so a page waiting on its socket waited a second or more. The socket then sends only what
 * changed since. Gzipped by the runtime (Content-Encoding), since a page's state is mostly strings.
 */
async function servePageState(env: RoomBindings, claims: RoomClaims, pageId: string): Promise<Response> {
  if (!isRoomId(pageId)) return fail(404, "Not found.");
  const state = await pageStub(env.PAGE_ROOM, claims.fileId, pageId).storedState();
  return new Response(state as Uint8Array<ArrayBuffer>, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "gzip",
      "Cache-Control": "no-store",
    },
  });
}

/**
 * Searches a file's layer names and text in its shell's index (file-shell.ts search), so the browser finds layers on
 * pages it hasn't loaded.
 */
async function searchFile(url: URL, env: RoomBindings, claims: RoomClaims): Promise<Response> {
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
  const limit = Number(url.searchParams.get("limit")) || undefined;
  const hits = query ? await shellStub(env.FILE_SHELL, claims.fileId).search(claims.fileId, query, limit) : [];
  return Response.json({ ok: true, hits }, { headers: { "Cache-Control": "no-store" } });
}

/** What a page room says after drawing and saving the file's thumbnail (page-room.ts captureThumbnail). */
export type ThumbnailResult = { ok: boolean; skipped?: string; key?: string; error?: string };

/**
 * Fills a duplicated file with its original's design, room to room, as create_file's clone does. The copy's pass
 * says the caller may edit it; a second pass, in the body, says the same person may open the original. The copy's
 * shell only takes a clone while it is empty, so this can never overwrite a file.
 */
async function cloneFrom(request: Request, env: RoomBindings, claims: RoomClaims): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { from?: unknown } | null;
  const source = typeof body?.from === "string" ? await verifyRoomToken(body.from, env.ROOM_TOKEN_SECRET ?? "") : null;
  if (!source || source.userId !== claims.userId)
    return fail(401, "Your pass to the original file expired. Try again.");
  if (source.fileId === claims.fileId) return fail(400, "A file can't be cloned into itself.");
  const loaded = await shellStub(env.FILE_SHELL, claims.fileId).cloneFrom(claims.fileId, source.fileId);
  return Response.json({ ok: true, loaded });
}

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

export type ThumbnailBindings = Pick<RoomBindings, "CONVEX_SITE_URL" | "INTERNAL_API_SECRET"> & {
  FILES: Pick<R2Bucket, "put" | "delete">;
};

/**
 * Stores a file's new thumbnail under thumbnails/<fileId>/, points the file at it in Convex and deletes the one it
 * replaces. Shared by editors' uploads and the first page room's own captures (page-room.ts). `format` is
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

async function nameVersion(request: Request, env: RoomBindings, claims: RoomClaims): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) return fail(400, "Give the version a name.");
  // A file's versions are its shell's to write (a manifest of page snapshots).
  const stub = env.FILE_SHELL.get(env.FILE_SHELL.idFromName(shellRoomName(claims.fileId)));
  const headers = new Headers({ "Content-Type": "application/json" });
  headers.set("X-Room-User", claims.userId);
  headers.set("X-Room-File", claims.fileId);
  const response = await stub.fetch(
    new Request("https://room/versions", { method: "POST", headers, body: JSON.stringify({ name }) }),
  );
  if (!response.ok) return fail(502, "Saving the version didn't go through. Try again.");
  return response;
}

/**
 * A saved version, for preview: the file's manifest (version-manifest.ts), and with ?page= one page's snapshot from
 * that manifest, so a preview loads only the page being looked at.
 */
async function serveVersion(
  key: string,
  env: RoomBindings,
  claims: RoomClaims,
  page: string | null = null,
): Promise<Response> {
  const decoded = decodeURIComponent(key);
  // A room pass opens its own file's versions only.
  const prefix = `snapshots/${claims.fileId}/`;
  if (!decoded.startsWith(prefix) || !/^\d+-[a-f0-9]{16}\.json$/.test(decoded.slice(prefix.length))) {
    return fail(404, "Not found.");
  }
  const object = await env.FILES.get(decoded);
  if (!object) return fail(404, "That version is gone.");
  const immutable = { "Content-Type": "application/json", "Cache-Control": "private, max-age=31536000, immutable" };
  if (page !== null) {
    if (object.customMetadata?.format !== MANIFEST_FORMAT) {
      await object.body.cancel();
      return fail(400, "That version holds the whole file: open it without a page.");
    }
    const manifest = (await object.json()) as { pageKeys?: Record<string, string> };
    const pageKey = manifest.pageKeys?.[page];
    if (!pageKey?.startsWith(`${prefix}pages/`)) return fail(404, "That page isn't in this version.");
    const part = await env.FILES.get(pageKey);
    if (!part) return fail(404, "That page of the version is gone.");
    return new Response(part.body, { headers: immutable });
  }
  return new Response(object.body, { headers: immutable });
}

/**
 * Detaches instances of library components on pages of the file the browser hasn't loaded, one page room at a
 * time, before the library is applied or removed there (src/editor/panels/libraries.tsx), so those pages keep what
 * they showed.
 */
async function detachOnPages(request: Request, env: RoomBindings, claims: RoomClaims): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { refs?: unknown; pageIds?: unknown } | null;
  const list = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 5000) : [];
  const refs = list(body?.refs);
  const pageIds = list(body?.pageIds).filter(isRoomId);
  if (!refs.length || !pageIds.length) return Response.json({ ok: true, detached: {} });
  const detached = await shellStub(env.FILE_SHELL, claims.fileId).detachRefs(claims.fileId, refs, pageIds, {
    userId: claims.userId,
  });
  return Response.json({ ok: true, detached });
}

/**
 * Restores a version of the file on the server, page room by page room, after saving a "Before restore" version
 * (FileShell.restoreVersion, version-restore.ts).
 */
async function restoreVersionRoute(request: Request, env: RoomBindings, claims: RoomClaims): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { key?: unknown } | null;
  const key = typeof body?.key === "string" ? body.key : "";
  if (!key) return fail(400, "Say which version to restore.");
  try {
    const result = await shellStub(env.FILE_SHELL, claims.fileId).restoreVersion(claims.fileId, key, claims.userId);
    return Response.json({ ok: true, ...result });
  } catch (error) {
    // The shell's refusals (too big, gone, not this file's) are meant to be read; anything else is said plainly too.
    console.warn("restore failed", error);
    return fail(409, error instanceof Error ? error.message : "Restoring didn't go through. Try again.");
  }
}

// ---- Called by Convex through the gateway, with INTERNAL_API_SECRET ----

/** Everything a file owns in R2, by prefix. */
export const FILE_PREFIXES = ["assets", "thumbnails", "snapshots", "exports", "libraries"] as const;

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
    // The shell wipes every page room the file had (one at a time) and then itself.
    const room = await shellStub(env.FILE_SHELL, fileId)
      .purge()
      .then(
        () => true,
        (error: unknown) => {
          console.warn(`purge: the shell of ${fileId} failed`, error);
          return false;
        },
      );
    return Response.json({ ok: true, objects, room });
  }
  if (action === "close-visitors") {
    return Response.json({ ok: true, closed: await shellStub(env.FILE_SHELL, fileId).closeVisitors() });
  }
  if (action === "thumbnail") {
    // Backfill (convex/rooms.ts backfillThumbnails): the file's first page is drawn now, through this site, by that
    // page's room, the only one woken.
    const origin = new URL(request.url).origin;
    const first = (await shellStub(env.FILE_SHELL, fileId).outline(fileId)).pages[0];
    if (!first) return Response.json({ ok: false, skipped: "the file has no pages" });
    const result = await pageStub(env.PAGE_ROOM, fileId, first.id).captureThumbnail(
      { fileId, pageId: first.id },
      origin,
    );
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
