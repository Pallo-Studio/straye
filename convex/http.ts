import { httpRouter } from "convex/server";
import { ConvexError } from "convex/values";
import { MANIFEST_FORMAT } from "../src/lib/server/version-manifest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { httpAction } from "./_generated/server";
import { authComponent, createAuth } from "./auth";
import { blobStore } from "./lib/blobStore";
import { bearerMatches } from "./lib/crypto";
import { isLocalSite, siteUrl } from "./lib/env";
import { thumbnailFormatOf } from "./lib/thumbnails";

const http = httpRouter();

// Better Auth's endpoints (/api/auth/*). The app proxies its own /api/auth/* here, so cookies stay first-party.
authComponent.registerRoutes(http, createAuth);

// The Worker reports thumbnails and libraries here and runs doc operations, with the INTERNAL_API_SECRET both sides
// hold.
const internalOnly = (request: Request) =>
  bearerMatches(request.headers.get("Authorization"), process.env.INTERNAL_API_SECRET?.trim() ?? "");

http.route({
  path: "/rooms/thumbnail",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (!internalOnly(request)) return new Response("Unauthorized", { status: 401 });
    const body = (await request.json().catch(() => null)) as {
      fileId?: unknown;
      key?: unknown;
      format?: unknown;
    } | null;
    if (typeof body?.fileId !== "string" || typeof body.key !== "string") {
      return new Response("Bad request", { status: 400 });
    }
    const previous = await ctx.runMutation(internal.rooms.setThumbnail, {
      fileId: body.fileId,
      key: body.key,
      // Workers from before formats send none: their pictures are format 1.
      format: thumbnailFormatOf(body.format),
    });
    return Response.json({ ok: true, previous });
  }),
});

// Team libraries (convex/libraries.ts): the Worker records a version it stored in R2, and asks where one is before
// serving it to another file of the team.
http.route({
  path: "/rooms/library",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (!internalOnly(request)) return new Response("Unauthorized", { status: 401 });
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (
      typeof body?.fileId !== "string" ||
      typeof body.key !== "string" ||
      typeof body.userId !== "string" ||
      typeof body.componentCount !== "number" ||
      typeof body.tokenCount !== "number"
    ) {
      return new Response("Bad request", { status: 400 });
    }
    const result = await ctx.runMutation(internal.libraries.record, {
      fileId: body.fileId,
      key: body.key,
      userId: body.userId,
      componentCount: body.componentCount,
      tokenCount: body.tokenCount,
      ...(typeof body.note === "string" ? { note: body.note } : {}),
    });
    return result ? Response.json({ ok: true, ...result }) : new Response("Not found", { status: 404 });
  }),
});

http.route({
  path: "/rooms/library-read",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (!internalOnly(request)) return new Response("Unauthorized", { status: 401 });
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (typeof body?.fileId !== "string" || typeof body.libraryFileId !== "string" || typeof body.userId !== "string") {
      return new Response("Bad request", { status: 400 });
    }
    const result = await ctx.runQuery(internal.libraries.readable, {
      fileId: body.fileId,
      libraryFileId: body.libraryFileId,
      userId: body.userId,
    });
    return result ? Response.json({ ok: true, ...result }) : new Response("Not found", { status: 404 });
  }),
});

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

// Team fonts: the Worker stores the file in R2, then records it here (and hands back keys to delete from R2).
http.route({
  path: "/fonts/register",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (!internalOnly(request)) return new Response("Unauthorized", { status: 401 });
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const text = (name: string) => (typeof body?.[name] === "string" ? (body[name] as string) : null);
    const teamId = text("teamId");
    const userId = text("userId");
    const family = text("family");
    const key = text("key");
    const fileName = text("fileName");
    const style = text("style");
    const format = text("format");
    const weight = typeof body?.weight === "number" ? body.weight : null;
    const size = typeof body?.size === "number" ? body.size : null;
    if (
      !teamId ||
      !userId ||
      !family ||
      !key ||
      fileName === null ||
      weight === null ||
      size === null ||
      (style !== "normal" && style !== "italic") ||
      (format !== "woff2" && format !== "woff" && format !== "ttf" && format !== "otf")
    ) {
      return new Response("Bad request", { status: 400 });
    }
    const result = await ctx.runMutation(internal.fonts.register, {
      teamId,
      userId,
      family,
      weight,
      style,
      key,
      format,
      fileName,
      size,
    });
    return Response.json({ ok: true, ...result });
  }),
});

http.route({
  path: "/fonts/unregister",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    if (!internalOnly(request)) return new Response("Unauthorized", { status: 401 });
    const body = (await request.json().catch(() => null)) as {
      teamId?: unknown;
      family?: unknown;
      fontId?: unknown;
    } | null;
    if (typeof body?.teamId !== "string" || (typeof body.family !== "string" && typeof body.fontId !== "string")) {
      return new Response("Bad request", { status: 400 });
    }
    const keys = await ctx.runMutation(internal.fonts.unregister, {
      teamId: body.teamId,
      family: typeof body.family === "string" ? body.family : undefined,
      fontId: typeof body.fontId === "string" ? body.fontId : undefined,
    });
    return Response.json({ ok: true, keys });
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
