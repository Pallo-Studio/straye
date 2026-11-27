import { httpRouter } from "convex/server";
import { ConvexError } from "convex/values";
import { MANIFEST_FORMAT } from "../src/lib/server/version-manifest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { httpAction } from "./_generated/server";
import { authComponent, createAuth } from "./auth";
import { ASSET_KEY, byteRange, CONTENT_TYPES } from "./lib/assets";
import { blobStore } from "./lib/blobStore";
import { bearerMatches } from "./lib/crypto";
import { isLocalSite, siteUrl } from "./lib/env";
import { exportLinkValid } from "./lib/exportLinks";
import { handleProjectIcon } from "./lib/projectIcons";

const http = httpRouter();

// Better Auth's endpoints (/api/auth/*), called by the app from its own origin (SITE_URL) in cross-domain mode
// (convex/auth.ts): CORS lets the trusted origins send the Better-Auth-Cookie header and read Set-Better-Auth-Cookie.
authComponent.registerRoutes(http, createAuth, { cors: true });

// The OAuth provider's issuer is <CONVEX_SITE_URL>/api/auth, so RFC 8414 puts its metadata at
// /.well-known/oauth-authorization-server/api/auth on this site's root, outside Better Auth's base path. Some MCP
// clients also try the bare root path. Both answer with the document Better Auth serves under /api/auth.
for (const path of ["/.well-known/oauth-authorization-server/api/auth", "/.well-known/oauth-authorization-server"]) {
  http.route({
    path,
    method: "GET",
    handler: httpAction(async (ctx, request) => {
      const own = new URL("/api/auth/.well-known/oauth-authorization-server", request.url);
      const answer = await createAuth(ctx).handler(new Request(own, { headers: { Accept: "application/json" } }));
      return Response.json(await answer.json(), {
        status: answer.status,
        headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=60" },
      });
    }),
  });
}

// The Worker's MCP server runs doc operations here, with the INTERNAL_API_SECRET both sides hold.
const internalOnly = (request: Request) =>
  bearerMatches(request.headers.get("Authorization"), process.env.INTERNAL_API_SECRET?.trim() ?? "");

// The MCP server on the Worker runs file and page level tools here. The body names an op from the table below and
// carries the access key's hash; every op but fileFonts checks the key itself (convex/mcp.ts).
const MCP_OPS = {
  identify: { kind: "mutation", fn: internal.mcp.identify },
  begin: { kind: "mutation", fn: internal.mcp.begin },
  listFiles: { kind: "query", fn: internal.mcp.listFiles },
  file: { kind: "query", fn: internal.mcp.file },
  openFile: { kind: "mutation", fn: internal.mcp.openFile },
  createFile: { kind: "mutation", fn: internal.mcp.createFile },
  listCommentThreads: { kind: "query", fn: internal.mcp.listCommentThreads },
  getCommentThread: { kind: "query", fn: internal.mcp.getCommentThread },
  listCommentThreadAuthors: { kind: "query", fn: internal.mcp.listCommentThreadAuthors },
  setCommentThreadStatus: { kind: "mutation", fn: internal.mcp.setCommentThreadStatus },
  teamFonts: { kind: "query", fn: internal.mcp.teamFonts },
  // The one op without a key: the render page asks for it after checking its own token for the file.
  fileFonts: { kind: "query", fn: internal.mcp.fileFonts },
} as const;

http.route({
  path: "/mcp/op",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (!internalOnly(request)) return new Response("Unauthorized", { status: 401 });
    const body = (await request.json().catch(() => null)) as { op?: unknown; args?: unknown } | null;
    const op = typeof body?.op === "string" ? MCP_OPS[body.op as keyof typeof MCP_OPS] : undefined;
    if (!op || typeof body?.args !== "object" || body.args === null)
      return new Response("Bad request", { status: 400 });
    try {
      // biome-ignore lint/suspicious/noExplicitAny: each op validates its own args.
      const args = body.args as any;
      const result =
        op.kind === "query" ? await ctx.runQuery(op.fn as never, args) : await ctx.runMutation(op.fn as never, args);
      return Response.json({ ok: true, result });
    } catch (error) {
      if (error instanceof ConvexError) {
        const data = error.data as { code?: string; message?: string };
        return Response.json({ ok: false, code: data.code ?? "invalid", error: data.message ?? String(error.data) });
      }
      console.error("mcp op failed", body?.op, error);
      return Response.json({ ok: false, code: "internal", error: "Straye couldn't finish that. Try again." });
    }
  }),
});

// The Worker's MCP server on a file's docs (src/lib/server/paged-host.ts): one doc operation (docOps.ts run) per
// request, its arguments and answer as JSON text.
http.route({
  path: "/docs/op",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (!internalOnly(request)) return new Response("Unauthorized", { status: 401 });
    const body = (await request.json().catch(() => null)) as { fileId?: unknown; op?: unknown; args?: unknown } | null;
    if (typeof body?.fileId !== "string" || typeof body.op !== "string" || typeof body.args !== "object" || !body.args)
      return new Response("Bad request", { status: 400 });
    const answer = await ctx.runAction(internal.docOps.run, {
      fileId: body.fileId as Id<"files">,
      op: body.op,
      args: JSON.stringify(body.args),
    });
    return new Response(answer, { headers: { "Content-Type": "application/json" } });
  }),
});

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
