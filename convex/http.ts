import { httpRouter } from "convex/server";
import { ConvexError } from "convex/values";
import { creemConfig, validSignature } from "../ee/billing/creem";
import { MANIFEST_FORMAT } from "../src/lib/server/version-manifest";
import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { authComponent, createAuth } from "./auth";
import { ASSET_KEY, byteRange, CONTENT_TYPES } from "./lib/assets";
import { blobStore } from "./lib/blobStore";
import { isLocalSite, siteUrl } from "./lib/env";
import { exportLinkValid } from "./lib/exportLinks";
import { mcpPreflight, serveDiscovery, serveMcp } from "./lib/mcpHttp";
import { serveLocal } from "./lib/mcpLocalHttp";
import { HISTORY_MESSAGE } from "./lib/plans";
import { handleProjectIcon } from "./lib/projectIcons";

const http = httpRouter();

// Better Auth's endpoints (/api/auth/*), called by the app from its own origin (SITE_URL) in cross-domain mode
// (convex/auth.ts): CORS lets the trusted origins send the Better-Auth-Cookie header and read Set-Better-Auth-Cookie.
authComponent.registerRoutes(http, createAuth, { cors: true });

// ---- Creem's webhooks: <CONVEX_SITE_URL>/creem/webhook (billing.ts) ----

// Verified against the raw body before anything is read from it. Any 2xx tells Creem the event arrived, so a
// repeat (billing.ts skips it) and an event that changes nothing both answer 200; only a bad signature or billing
// being off doesn't, and Creem tries again later.
http.route({
  path: "/creem/webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const creem = creemConfig();
    if (!creem) return new Response("Billing is off.", { status: 404 });
    const body = await request.text();
    if (!(await validSignature(body, request.headers.get("creem-signature"), creem.webhookSecret)))
      return new Response("Invalid signature.", { status: 401 });
    let event: unknown;
    try {
      event = JSON.parse(body);
    } catch {
      return new Response("Not JSON.", { status: 400 });
    }
    const outcome = await ctx.runMutation(internal.billing.applyEvent, { event });
    const { id, eventType } = event as { id?: string; eventType?: string };
    console.log(`[billing] ${eventType} ${id}: ${outcome}`);
    return Response.json({ ok: true, outcome });
  }),
});

// ---- The MCP server: <CONVEX_SITE_URL>/mcp, and its OAuth discovery documents (lib/mcpHttp.ts) ----

for (const method of ["POST", "GET", "DELETE"] as const)
  http.route({ path: "/mcp", method, handler: httpAction((ctx, request) => serveMcp(ctx, request)) });
http.route({ path: "/mcp", method: "OPTIONS", handler: httpAction(async () => mcpPreflight()) });
// The local MCP server's requests (lib/mcpLocalHttp.ts): no browser calls it, so no CORS.
http.route({ path: "/mcp/local", method: "POST", handler: httpAction((ctx, request) => serveLocal(ctx, request)) });

for (const path of [
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-authorization-server/api/auth",
])
  for (const method of ["GET", "OPTIONS"] as const)
    http.route({ path, method, handler: httpAction((ctx, request) => serveDiscovery(ctx, request)) });

// ---- Stored files: GET /assets/<key> ----

/** The most one answer carries: Convex HTTP actions answer at most 20 MB. */
const MAX_CHUNK = 8 * 1024 * 1024;
const MAX_WHOLE = 16 * 1024 * 1024;

/**
 * Uploads, thumbnails, team fonts and export downloads, by key (lib/assets.ts assetUrl). Keys are random, so the
 * URL is the capability; exports also need their signature and expire after an hour. Byte ranges for clips (video
 * players seek and loop with them), at most 8 MB per answer, and anything bigger than 16 MB asked for whole goes to
 * the storage URL instead. Types come from the key's extension, never the upload, with nosniff, and a sandbox CSP so
 * an SVG opened on its own can't run script. Any origin may read them: the canvas, exports and the render page
 * fetch them, and team fonts load in @font-face.
 */
http.route({
  pathPrefix: "/assets/",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const url = new URL(request.url);
    const cors = { "Access-Control-Allow-Origin": "*", "Timing-Allow-Origin": "*" };
    const fail = (status: number, error: string) => Response.json({ ok: false, error }, { status, headers: cors });
    let key: string;
    try {
      key = decodeURIComponent(url.pathname.slice("/assets/".length));
    } catch {
      return fail(404, "Not found.");
    }
    if (!ASSET_KEY.test(key)) return fail(404, "Not found.");
    const isExport = key.startsWith("exports/");
    if (isExport && !(await exportLinkValid(key, url.searchParams, process.env.ROOM_TOKEN_SECRET?.trim() ?? "")))
      return fail(403, "This download link expired or isn't valid. Export again for a new one.");
    const blobs = blobStore(ctx);
    const stored = await blobs.get(key);
    if (!stored) return fail(404, "Not found.");

    const extension = key.slice(key.lastIndexOf(".") + 1);
    const video = extension === "mp4" || extension === "webm";
    const etag = `"${key.slice(key.lastIndexOf("/") + 1)}"`;
    const headers = new Headers({
      ...cors,
      "Content-Type":
        (isExport ? stored.contentType : CONTENT_TYPES[extension]) ??
        CONTENT_TYPES[extension] ??
        "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Cache-Control": isExport ? "private, no-store" : "public, max-age=31536000, immutable",
      ETag: etag,
    });
    if (isExport)
      headers.set(
        "Content-Disposition",
        `attachment; filename="${(stored.meta.fileName ?? `export.${extension}`).replace(/["\\\r\n]/g, "")}"`,
      );
    if (video) headers.set("Accept-Ranges", "bytes");
    if (!isExport && request.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });

    const wanted = video ? byteRange(request.headers.get("Range"), stored.size) : null;
    if (wanted === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${stored.size}`);
      return new Response(null, { status: 416, headers });
    }
    const asBody = (bytes: Uint8Array) => new Blob([bytes.slice().buffer as ArrayBuffer]);
    if (wanted || (video && stored.size > MAX_WHOLE)) {
      const offset = wanted?.offset ?? 0;
      const length = Math.min(wanted?.length ?? stored.size, MAX_CHUNK);
      headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${stored.size}`);
      headers.set("Content-Length", String(length));
      return new Response(asBody(await stored.range(offset, length)), { status: 206, headers });
    }
    if (stored.size > MAX_WHOLE) {
      const direct = await blobs.url(key, { expiresIn: 3600 });
      if (!direct) return fail(404, "Not found.");
      return new Response(null, {
        status: 302,
        headers: { ...cors, Location: direct, "Cache-Control": "private, max-age=600" },
      });
    }
    return new Response(asBody(await stored.bytes()), { headers });
  }),
});

http.route({
  pathPrefix: "/assets/",
  method: "OPTIONS",
  handler: httpAction(
    async () =>
      new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Range, If-None-Match",
          "Access-Control-Max-Age": "86400",
        },
      }),
  ),
});

// A project's website icon, for the dashboard (src/components/files/project-icon.tsx): a redirect to it, never its
// bytes, so third-party SVG never lands on a Straye origin (lib/projectIcons.ts).
http.route({
  path: "/project-icon",
  method: "GET",
  handler: httpAction(async (_ctx, request) => {
    const response = await handleProjectIcon(request);
    const headed = new Response(response.body, response);
    headed.headers.set("X-Robots-Tag", "noindex, nofollow");
    return headed;
  }),
});

/** The app's origin may read versions from the browser (the pass in the Authorization header is the credential). */
function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("Origin") ?? "";
  const site = siteUrl();
  const allowed =
    origin === new URL(site).origin || (isLocalSite(site) && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin));
  return allowed
    ? {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization",
        "Access-Control-Max-Age": "86400",
        Vary: "Origin",
      }
    : { Vary: "Origin" };
}

/**
 * A saved version, for preview (src/editor/collab.ts): GET /docs/version?key=... reads its manifest, and with
 * &page=<pageId> one page's snapshot from it, so a preview loads only the page being looked at. Anyone with a pass
 * to the file may read its versions; the key must be one of this file's.
 */
http.route({
  path: "/docs/version",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const cors = corsHeaders(request);
    const fail = (status: number, error: string) => Response.json({ ok: false, error }, { status, headers: cors });
    const header = request.headers.get("Authorization") ?? "";
    const pass = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!pass) return fail(401, "Your pass to this file expired. Reload to get a new one.");
    let fileId: string;
    try {
      fileId = (await ctx.runQuery(internal.docOpsData.access, { pass })).fileId;
    } catch (error) {
      return fail(
        401,
        error instanceof ConvexError ? String((error.data as { message?: string }).message) : "Not allowed.",
      );
    }
    const url = new URL(request.url);
    const key = url.searchParams.get("key") ?? "";
    const page = url.searchParams.get("page");
    const prefix = `snapshots/${fileId}/`;
    if (!key.startsWith(prefix) || !/^\d+-[a-f0-9]{16}\.json$/.test(key.slice(prefix.length)))
      return fail(404, "Not found.");
    if (!(await ctx.runQuery(internal.versions.inWindow, { fileId, key }))) return fail(403, HISTORY_MESSAGE);
    const blobs = blobStore(ctx);
    const stored = await blobs.get(key);
    if (!stored) return fail(404, "That version is gone.");
    const immutable = {
      ...cors,
      "Content-Type": "application/json",
      "Cache-Control": "private, max-age=31536000, immutable",
    };
    if (page === null)
      return new Response(new Blob([(await stored.bytes()).slice().buffer as ArrayBuffer]), { headers: immutable });
    if (stored.meta.format !== MANIFEST_FORMAT)
      return fail(400, "That version holds the whole file: open it without a page.");
    const manifest = JSON.parse(new TextDecoder().decode(await stored.bytes())) as {
      pageKeys?: Record<string, string>;
    };
    const pageKey = manifest.pageKeys?.[page];
    if (!pageKey?.startsWith(`${prefix}pages/`)) return fail(404, "That page isn't in this version.");
    const part = await blobs.get(pageKey);
    if (!part) return fail(404, "That page of the version is gone.");
    return new Response(new Blob([(await part.bytes()).slice().buffer as ArrayBuffer]), { headers: immutable });
  }),
});

http.route({
  path: "/docs/version",
  method: "OPTIONS",
  handler: httpAction(async (_ctx, request) => new Response(null, { status: 204, headers: corsHeaders(request) })),
});

export default http;
