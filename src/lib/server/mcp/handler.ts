import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import { sha256Hex } from "../../../../convex/lib/crypto";
import { exportLinkQuery } from "../export-links";
import { pagedHost } from "../paged-host";
import { type PagedOutcome, pagedCommentContext, renderGroups, runPagedCall } from "../paged-mcp";
import { shellStub } from "../paged-rpc";
import { OUT_OF_TIME } from "./batch";
import {
  type BrowserEnv,
  base64,
  imageToJpeg,
  OutOfTime,
  renderImages,
  renderPdf,
  SOCIAL_IMAGE_SIZE,
  screenshot,
  socialImage,
} from "./browser";
import { pinnedNodeIds, shapeCommentResult } from "./comments";
import { type ConvexEnv, convexOp, type FileRef, type Identity, KeyRefused } from "./convex";
import { fontFamilyInfo } from "./fonts";
import { GUIDES, IMAGE_GENERATION_OFF, SERVER_INSTRUCTIONS } from "./guides";
import { searchIconsTool } from "./icon-tools";
import { bearerChallenge } from "./oauth";
import { signRenderToken } from "./render-token";
import { type Content, data, errorResult, fileHeader, ToolError, type ToolResult, text } from "./results";
import type { RenderFont } from "./room-rpc";
import type { ExportItem, RenderJob, RoomOutcome } from "./room-tools";
import { TOOL_DEFINITIONS, type ToolDefinition } from "./tool-definitions";
import { invalidArgsMessage, validateArgs } from "./validate";
import { renderVideo } from "./video";

// The remote MCP server at /mcp: the core tools and their extensions over Streamable HTTP, stateless, one short-lived
// server per request (the official MCP TypeScript SDK's web-standard handler). Callers send
// `Authorization: Bearer <token>`: an access key from the Agents page, or an OAuth access token from signing in with
// a Straye account (./oauth.ts). Convex checks either on every request, so a revoked key or connection stops at its
// next call. An agent acts as its person with their role: a viewer's agent sees and runs only the read tools.
//
// Where each tool runs:
//   Convex        list_files, open_file, create_file, the comment tools (file and team data)
//   Rooms         node, page and token tools, on the live doc, so open editors see changes at once: shell tools in
//                 the file's FileShell, the rest in the room of the page they target, one room at a time
//                 (paged-mcp.ts)
//   Browser       get_screenshot, export, export_combined_pdf, get_fill_image (drawn from /api/render)
//   Worker        get_guide, get_font_family_info (with the team's uploaded fonts from Convex)

export type McpEnv = ConvexEnv &
  BrowserEnv & {
    /** A file's shell and page rooms (paged-mcp.ts routes its calls there). */
    FILE_SHELL: DurableObjectNamespace;
    PAGE_ROOM: DurableObjectNamespace;
    FILES: R2Bucket;
    ROOM_TOKEN_SECRET?: string;
  };

const SERVER_INFO = { name: "straye", title: "Straye", version: "1.0.0" };
const TOOL_TIMEOUT_MS = 60_000;
/** An export stops drawing this long before the call times out, to store its files and answer. */
const EXPORT_ANSWER_MS = 8_000;
/** And starts no new artboard this long before that: one page load takes a few seconds, at worst about twenty. */
const EXPORT_LAST_START_MS = 15_000;
const BY_NAME = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));

const COMMENT_TOOLS = new Set([
  "list_comment_threads",
  "get_comment_thread",
  "list_comment_thread_authors",
  "set_comment_thread_status",
]);
const canWrite = (identity: Identity) => identity.role !== "viewer";
const readOnly = (tool: ToolDefinition) => tool.annotations.readOnlyHint === true;

/** The tools a key may see: everything for editors and admins, the read tools for viewers. */
export function toolsFor(role: Identity["role"]): ToolDefinition[] {
  return TOOL_DEFINITIONS.filter((tool) => role !== "viewer" || readOnly(tool));
}

/**
 * 401 with the challenge that starts OAuth discovery (./oauth.ts), so an MCP client can offer "sign in with your
 * Straye account". A refused token is marked invalid_token, which is also what tells a client to refresh it.
 */
function unauthorized(origin: string, message: string, tokenSent: boolean): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32001, message }, id: null },
    {
      status: 401,
      headers: {
        "WWW-Authenticate": bearerChallenge(
          origin,
          tokenSent ? { code: "invalid_token", description: message } : undefined,
        ),
      },
    },
  );
}

function bearerKey(request: Request): string | null {
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/** A file ID from a bare ID, a /file/<id> path or a full URL, plus a page ID when the URL carries one. */
export function parseFileRef(value: string): { fileId: string; pageId?: string } | null {
  const trimmed = value.trim();
  const path = /\/file\/([\w-]+)(?:\/([\w-]+))?/.exec(trimmed);
  if (path?.[1]) return { fileId: path[1], ...(path[2] ? { pageId: path[2] } : {}) };
  return /^[\w-]+$/.test(trimmed) ? { fileId: trimmed } : null;
}

type Context = {
  env: McpEnv;
  identity: Identity;
  hash: string;
  origin: string;
  /** When the call in progress times out (ms since the epoch); see withTimeout. */
  deadline?: number;
};

async function fileFor(context: Context, fileId: unknown): Promise<FileRef> {
  return convexOp<FileRef>(context.env, "file", {
    hash: context.hash,
    ...(typeof fileId === "string" && fileId ? { fileId } : {}),
  });
}

/** Where a file's nodes are, from the call that named them. */
type Located = Pick<PagedOutcome, "pageOf" | "page" | "order">;

/** A file's rooms, for its MCP calls. */
function pagedFor(context: Context, fileId: string) {
  const { FILE_SHELL, PAGE_ROOM } = context.env;
  return pagedHost({ FILE_SHELL, PAGE_ROOM }, fileId, { agent: agentOf(context) });
}

async function roomCall(
  context: Context,
  file: FileRef,
  tool: string,
  args: Record<string, unknown>,
): Promise<RoomOutcome & { located: Located }> {
  const call = {
    tool,
    args,
    file: { id: file.id, name: file.name },
    focus: file.focus ? { pageId: file.focus.pageId, selection: file.focus.selection } : null,
    origin: context.origin,
    agent: agentOf(context),
  };
  // No room holds the whole file, so the call goes to the rooms holding what it names (paged-mcp.ts).
  const { pageOf, page, order, ...outcome } = await runPagedCall(pagedFor(context, file.id), call);
  return { ...outcome, located: { pageOf, page, order } };
}

/** The agent a key shows as in the file, named after the key, as version history and comments name it. */
function agentOf(context: Context) {
  return { keyId: context.identity.keyId, name: context.identity.keyName };
}

async function renderUrl(context: Context, fileId: string, nodeIds: string[], located: Located): Promise<string> {
  const secret = context.env.ROOM_TOKEN_SECRET?.trim() ?? "";
  if (!secret) throw new ToolError("Screenshots need ROOM_TOKEN_SECRET on the Worker.");
  // Nodes are drawn from their page rooms: one page by its id, several one after another.
  const groups = renderGroups(nodeIds, located);
  const where = groups.length === 1 ? { pageId: groups[0]?.pageId as string } : groups.length ? { pages: groups } : {};
  const token = await signRenderToken({ fileId, nodeIds, exp: Date.now() + 60_000, ...where }, secret);
  return `${context.origin}/api/render/${fileId}?token=${encodeURIComponent(token)}`;
}

function randomKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const safeName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Export";

/**
 * Exported files go to R2 under exports/ and download from /api/assets for an hour, through a signed link, since a
 * remote server can't write to the agent's disk.
 */
async function storeExport(
  context: Context,
  fileId: string,
  name: string,
  extension: string,
  contentType: string,
  bytes: Uint8Array,
) {
  const key = `exports/${fileId}/${randomKey()}.${extension}`;
  const filename = `${safeName(name)}.${extension}`;
  await context.env.FILES.put(key, bytes, {
    httpMetadata: { contentType, contentDisposition: `attachment; filename="${filename.replace(/"/g, "")}"` },
    customMetadata: { fileId, exportedBy: `agent:${context.identity.keyId}` },
  });
  // A signed link that lasts an hour (src/lib/server/export-links.ts), not a public one.
  const query = await exportLinkQuery(key, context.env.ROOM_TOKEN_SECRET?.trim() ?? "");
  return { filePath: `${context.origin}/api/assets/${key}?${query}`, fileName: filename };
}

const RASTER_PDF_NOTE =
  "PDF pages are pictures of the nodes at 2x, because the browser on this deployment can't print vector PDFs.";

const suffix = (scale: string) => (scale === "1x" ? "" : `@${scale.replace(/x$/, "x")}`);

/** The files an export made, in the order its items were asked for; items that failed are left out. */
export function inRequestOrder<I, E>(items: I[], made: Map<I, E>): E[] {
  return items.flatMap((item) => {
    const done = made.get(item);
    return done ? [done] : [];
  });
}

async function runJob(context: Context, file: FileRef, job: RenderJob, located: Located): Promise<ToolResult> {
  const env = context.env;
  if (job.kind === "screenshot") {
    try {
      const shot = await screenshot(
        env,
        await renderUrl(context, file.id, [job.nodeId], located),
        job.nodeId,
        job.scale,
      );
      const content: Content[] = [{ type: "image", data: shot.data, mimeType: "image/jpeg" }];
      if (shot.resized)
        content.push(text(`Note: Image was resized to ${shot.width}x${shot.height}px to fit size limits.`));
      if (shot.imagesPending)
        content.push(text("Note: Some images did not finish loading before the screenshot was taken."));
      return { content };
    } catch (error) {
      if (error instanceof ToolError) throw error;
      throw new ToolError(
        `Failed to capture screenshot of node "${job.nodeId}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (job.kind === "socialImage") {
    // The frame drawn at 1200 by 630 and kept for good with the file's uploads (assets/, purged with the file), so
    // the page's head can point at it; then the page's SEO takes it, as the editor's Render frame does.
    let bytes: Uint8Array;
    try {
      bytes = await socialImage(env, await renderUrl(context, file.id, [job.sourceId], located), job.sourceId);
    } catch (error) {
      throw new ToolError(
        `Failed to render frame "${job.sourceId}" as the social image: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const key = `assets/${file.id}/${randomKey()}.png`;
    await env.FILES.put(key, bytes, {
      httpMetadata: { contentType: "image/png", cacheControl: "public, max-age=31536000, immutable" },
      customMetadata: { fileId: file.id, uploadedBy: `agent:${context.identity.keyId}` },
    });
    const image = {
      url: `/api/assets/${key}`,
      frameId: job.sourceId,
      width: SOCIAL_IMAGE_SIZE.width,
      height: SOCIAL_IMAGE_SIZE.height,
      renderedAt: Date.now(),
      ...(job.alt ? { alt: job.alt } : {}),
    };
    const outcome = await roomCall(context, file, "set_page_seo", {
      fileId: file.id,
      nodeId: job.pageId,
      seo: { socialImage: image },
    });
    if (!outcome.result) throw new ToolError("Storing the social image didn't go through. Try again.");
    return outcome.result;
  }
  if (job.kind === "fill") {
    const source = await fetchImage(context, job.url);
    if (!source)
      throw new ToolError(
        `Failed to fetch image from node "${job.nodeId}". The image URL may be expired or inaccessible.`,
      );
    const image = await imageToJpeg(env, source.dataUrl);
    const originalUrl = job.url.startsWith("/") ? `${context.origin}${job.url}` : job.url;
    return {
      content: [
        { type: "image", data: image.data, mimeType: "image/jpeg" },
        text(
          JSON.stringify({
            originalUrl,
            mimeType: "image/jpeg",
            width: image.width,
            height: image.height,
            ...(image.resized ? { note: "Image was resized to fit size limits." } : {}),
          }),
        ),
      ],
    };
  }
  if (job.kind === "pdf") {
    if (!job.nodeIds.length) return { content: [data({ exports: [] })] };
    const pdf = await renderPdf(env, await renderUrl(context, file.id, job.nodeIds, located), job.nodeIds);
    if (!pdf.included.length) return { content: [data({ exports: [] })] };
    const stored = await storeExport(context, file.id, job.name, "pdf", "application/pdf", pdf.bytes);
    return {
      content: [
        data({
          ...(pdf.raster ? { note: RASTER_PDF_NOTE } : {}),
          exports: pdf.included.map((nodeId) => ({ nodeId, ...stored })),
        }),
      ],
    };
  }
  // Images and single-node PDFs, one page load per artboard. Files come back in the order they were asked for, so
  // agents can match them to their request, although SVGs and PDFs are made before the pictures.
  const made = new Map<ExportItem, { nodeId: string; filePath: string; fileName: string }>();
  let rasterPdf = false;
  const errors = [...job.errors];
  const raster = job.items.filter((item) => ["png", "jpg", "webp"].includes(item.format));
  // A big batch answers in time with what it made: drawing stops before the call's timeout, and the nodes it didn't
  // reach are listed in errors, to export again (batch.ts).
  const stopAt = (context.deadline ?? Date.now() + TOOL_TIMEOUT_MS) - EXPORT_ANSWER_MS;
  const startBy = stopAt - EXPORT_LAST_START_MS;
  const outOfTime = (item: ExportItem) => errors.push({ nodeId: item.nodeId, error: OUT_OF_TIME });
  for (const item of job.items) {
    const drawn = item.format === "pdf" || item.format === "mp4" || item.format === "webm";
    if (drawn && Date.now() >= startBy) {
      outOfTime(item);
      continue;
    }
    if (item.format === "svg" && item.svg) {
      made.set(item, {
        nodeId: item.nodeId,
        ...(await storeExport(
          context,
          file.id,
          `${item.name}${suffix(item.scale)}`,
          "svg",
          "image/svg+xml",
          new TextEncoder().encode(item.svg),
        )),
      });
    } else if (item.format === "pdf") {
      const pdf = await renderPdf(env, await renderUrl(context, file.id, [item.nodeId], located), [item.nodeId]);
      if (pdf.raster) rasterPdf = true;
      if (pdf.included.length)
        made.set(item, {
          nodeId: item.nodeId,
          ...(await storeExport(context, file.id, item.name, "pdf", "application/pdf", pdf.bytes)),
        });
      else errors.push({ nodeId: item.nodeId, error: "Cannot export node as pdf" });
    } else if (item.format === "avif") {
      errors.push({
        nodeId: item.nodeId,
        error: "AVIF export isn't available in Straye yet. Try png, jpg or webp.",
      });
    } else if (item.format === "mp4" || item.format === "webm") {
      try {
        const video = await renderVideo(
          env,
          await renderUrl(context, file.id, [item.nodeId], located),
          {
            nodeId: item.nodeId,
            format: item.format,
            scale: item.scale,
            durationSeconds: item.durationSeconds ?? 10,
            fps: 30,
          },
          item.background ?? "#F4F4F5",
        );
        made.set(item, {
          nodeId: item.nodeId,
          ...(await storeExport(context, file.id, item.name, item.format, video.contentType, video.bytes)),
        });
      } catch (error) {
        errors.push({ nodeId: item.nodeId, error: error instanceof Error ? error.message : String(error) });
      }
    } else if (!["png", "jpg", "webp"].includes(item.format)) {
      errors.push({ nodeId: item.nodeId, error: `Unsupported export format: ${item.format}` });
    }
  }
  if (raster.length) {
    const groups = new Map<string, ExportItem[]>();
    for (const item of raster) groups.set(item.nodeId, [...(groups.get(item.nodeId) ?? []), item]);
    const jobs = await Promise.all(
      [...groups.entries()].map(async ([nodeId, items]) => ({
        url: await renderUrl(context, file.id, [nodeId], located),
        items,
      })),
    );
    const rendered = await renderImages(env, jobs, { startBy, stopAt });
    // Stored side by side rather than one after another: dozens of R2 writes in a row added seconds to a big batch.
    await Promise.all(
      raster.map(async (item) => {
        const result = rendered.get(`${item.nodeId}|${item.format}|${item.scale}`);
        if (result instanceof OutOfTime) {
          outOfTime(item);
          return;
        }
        if (!result || result instanceof Error) {
          errors.push({
            nodeId: item.nodeId,
            error: result
              ? `No DOM element found for node ${item.nodeId}: ${result.message}`
              : `No DOM element found for node ${item.nodeId}`,
          });
          return;
        }
        made.set(item, {
          nodeId: item.nodeId,
          ...(await storeExport(
            context,
            file.id,
            `${item.name}${suffix(item.scale)}`,
            result.extension,
            result.contentType,
            result.bytes,
          )),
        });
      }),
    );
  }
  const exports = inRequestOrder(job.items, made);
  return {
    content: [data({ ...(rasterPdf ? { note: RASTER_PDF_NOTE } : {}), exports, ...(errors.length ? { errors } : {}) })],
  };
}

/** An image fill's bytes as a data: URL: uploads straight from R2, anything else fetched. */
async function fetchImage(context: Context, url: string): Promise<{ dataUrl: string } | null> {
  if (url.startsWith("data:")) return { dataUrl: url };
  let bytes: Uint8Array;
  let type: string;
  if (url.startsWith("/api/assets/")) {
    const object = await context.env.FILES.get(decodeURIComponent(url.slice("/api/assets/".length)));
    if (!object) return null;
    bytes = new Uint8Array(await object.arrayBuffer());
    type = object.httpMetadata?.contentType ?? "image/png";
  } else if (/^https?:\/\//.test(url)) {
    const response = await fetch(url).catch(() => null);
    if (!response?.ok) return null;
    bytes = new Uint8Array(await response.arrayBuffer());
    type = response.headers.get("Content-Type")?.split(";")[0] ?? "image/png";
  } else return null;
  return { dataUrl: `data:${type};base64,${base64(bytes)}` };
}

async function callTool(context: Context, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const tool = BY_NAME.get(name);
  if (!tool) return errorResult(`Unknown tool: ${name}`);
  const issues = validateArgs(tool.inputSchema, args);
  if (issues.length) return errorResult(invalidArgsMessage(name, issues));
  if (!readOnly(tool) && !canWrite(context.identity))
    return errorResult(
      context.identity.kind === "oauth"
        ? "You're a viewer on this team, so this agent can read files but not change them."
        : "This access key belongs to a viewer, so it can read files but not change them.",
    );

  if (name === "get_guide") {
    const topic = String(args.topic ?? "");
    if (topic === "image-generation") return { content: [text(IMAGE_GENERATION_OFF)] };
    const guide = GUIDES[topic];
    // An unknown topic is an error that lists the topics there are, so the agent can retry with a real one.
    if (!guide)
      return errorResult(`Unknown guide topic: "${topic}". Available topics: ${Object.keys(GUIDES).join(", ")}`);
    return { content: [text(guide.text)] };
  }
  // The icon library is the same for every file, so searching it needs none.
  if (name === "search_icons") return searchIconsTool(args);
  if (name === "get_font_family_info") {
    const names = Array.isArray(args.familyNames) ? args.familyNames.map(String) : [];
    const teamFonts = await convexOp<RenderFont[]>(context.env, "teamFonts", { hash: context.hash });
    return { content: [data(await fontFamilyInfo(names, teamFonts))] };
  }
  if (name === "list_files") {
    const limit = typeof args.limit === "number" ? args.limit : 50;
    type Listed = { id: string; name: string; updatedAt: number; createdAt: number; open?: boolean; active?: boolean };
    const listed = await convexOp<{ teamId: string; teamName: string; files: Listed[]; count: number }>(
      context.env,
      "listFiles",
      { hash: context.hash, limit },
    );
    const take = Math.min(Math.max(Math.floor(limit), 1), 200);
    // Convex hands objects back with sorted keys; rebuild them in the fixed field order agents rely on.
    return {
      content: [
        data({
          teamId: listed.teamId,
          teamName: listed.teamName,
          files: listed.files.map((file) => ({
            id: file.id,
            name: file.name,
            updatedAt: Math.round(file.updatedAt),
            createdAt: Math.round(file.createdAt),
            ...(file.open ? { open: true } : {}),
            ...(file.active ? { active: true } : {}),
          })),
          count: listed.count,
          ...(listed.count > listed.files.length
            ? {
                truncated: true,
                truncatedMessage: `Showing first ${take} of ${listed.count} files. Pass a larger limit (up to 200) to see more.`,
              }
            : {}),
        }),
      ],
    };
  }
  if (name === "create_file") {
    const created = await convexOp<{ id: string; name: string; clonedFrom: string | null }>(context.env, "createFile", {
      hash: context.hash,
      ...(typeof args.name === "string" ? { name: args.name } : {}),
      ...(typeof args.cloneFileId === "string" && args.cloneFileId
        ? { cloneFileId: parseFileRef(args.cloneFileId)?.fileId ?? args.cloneFileId }
        : {}),
    });
    // A copy is filled shell to shell, then page room by page room.
    if (created.clonedFrom)
      await shellStub(context.env.FILE_SHELL, created.id).cloneFrom(created.id, created.clonedFrom);
    return { content: [data({ fileId: created.id, url: `${context.origin}/file/${created.id}` })] };
  }
  if (name === "open_file") {
    const ref = parseFileRef(String(args.fileId ?? ""));
    if (!ref) return errorResult("Could not parse a file ID from the provided value");
    await convexOp(context.env, "openFile", { hash: context.hash, fileId: ref.fileId }).catch((error: unknown) => {
      if (error instanceof ToolError) throw new ToolError(`File not found: ${ref.fileId}`);
      throw error;
    });
    const file = await fileFor(context, ref.fileId);
    const pageId = typeof args.pageId === "string" && args.pageId.trim() ? args.pageId.trim() : ref.pageId;
    const outcome = await roomCall(context, file, "open_file", pageId ? { pageId } : {});
    return outcome.result ?? errorResult("Straye couldn't open that file.");
  }

  // Everything else acts on one file: the one named, or the one the key's owner is looking at.
  const file = await fileFor(context, args.fileId);
  if (COMMENT_TOOLS.has(name)) {
    // Threads live in Convex, the doc in the room: the room gives the page order for sorting, and afterwards the
    // page names and pinned nodes the results carry, read from the file's shell and, for each pinned node, the
    // room of the page it is on.
    const paged = pagedFor(context, file.id);
    const stub = {
      tokensHash: async () =>
        (
          await paged.shell.mcp({
            tool: "get_tokens",
            args: {},
            file: { id: file.id, name: file.name },
            focus: null,
            origin: context.origin,
            agent: agentOf(context),
          })
        ).header,
      commentContext: (nodeIds: string[], agent?: { keyId: string; name: string }) =>
        pagedCommentContext(paged, nodeIds, agent),
    };
    const hash = await stub.tokensHash();
    const header = typeof hash === "string" ? fileHeader({ id: file.id, name: file.name }, hash) : hash;
    const op =
      name === "list_comment_threads"
        ? "listCommentThreads"
        : name === "get_comment_thread"
          ? "getCommentThread"
          : name === "list_comment_thread_authors"
            ? "listCommentThreadAuthors"
            : "setCommentThreadStatus";
    const pages = name === "list_comment_threads" ? (await stub.commentContext([])).pages : [];
    const payload =
      name === "list_comment_threads"
        ? { query: { ...args, fileId: undefined }, pageOrder: pages.map((page) => page.id) }
        : name === "list_comment_thread_authors"
          ? typeof args.pageId === "string"
            ? { pageId: args.pageId }
            : {}
          : name === "get_comment_thread"
            ? { commentThreadId: String(args.commentThreadId ?? "") }
            : { commentThreadId: String(args.commentThreadId ?? ""), status: String(args.status ?? "") };
    try {
      const result = await convexOp<unknown>(context.env, op, { hash: context.hash, fileId: file.id, ...payload });
      const nodeIds = pinnedNodeIds(name, result);
      const pinned = nodeIds.length ? await stub.commentContext(nodeIds, agentOf(context)) : { pages: [], nodes: {} };
      return { content: [header, data(shapeCommentResult(name, result, pinned))] };
    } catch (error) {
      if (error instanceof ToolError) return errorResult(error.message, header);
      throw error;
    }
  }

  const outcome = await roomCall(context, file, name, args);
  if (outcome.result)
    return {
      content: [outcome.header, ...outcome.result.content],
      ...(outcome.result.isError ? { isError: true } : {}),
    };
  if (!outcome.job) return { content: [outcome.header, text("Unexpected result format")], isError: true };
  try {
    const result = await runJob(context, file, outcome.job, outcome.located);
    return { content: [outcome.header, ...result.content], ...(result.isError ? { isError: true } : {}) };
  } catch (error) {
    if (error instanceof ToolError) return errorResult(error.message, outcome.header);
    throw error;
  }
}

function withTimeout(work: Promise<ToolResult>, deadline: number): Promise<ToolResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<ToolResult>((resolve) => {
      timer = setTimeout(
        () => resolve(errorResult("Tool call timed out. Please check your file then try again.")),
        Math.max(0, deadline - Date.now()),
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

function buildServer(context: Context): Server {
  const server = new Server(SERVER_INFO, { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS });
  server.setRequestHandler("tools/list", async () => ({
    tools: toolsFor(context.identity.role).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema as { type: "object" },
      annotations: tool.annotations,
    })),
  }));
  server.setRequestHandler("tools/call", async (request) => {
    const name = request.params.name;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    try {
      // Every call is counted and re-checks the key, so a key revoked mid-session stops here.
      const deadline = Date.now() + TOOL_TIMEOUT_MS;
      context.identity = await convexOp<Identity>(context.env, "begin", { hash: context.hash, tool: name });
      return await withTimeout(callTool({ ...context, deadline }, name, args), deadline);
    } catch (error) {
      if (error instanceof ToolError || error instanceof KeyRefused) return errorResult(error.message);
      console.error("MCP tool failed", name, error);
      return errorResult(`${name} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  return server;
}

/** POST /mcp (and GET or DELETE, which a stateless server answers 405). */
export async function handleMcp(request: Request, env: McpEnv): Promise<Response> {
  const origin = new URL(request.url).origin;
  // An access key from the Agents page or an OAuth access token: Convex tells them apart by their hash.
  const key = bearerKey(request);
  if (!key)
    return unauthorized(
      origin,
      "Straye needs you to sign in: connect with OAuth, or send Authorization: Bearer <access key> made on the Agents page.",
      false,
    );
  const hash = await sha256Hex(key);

  let parsedBody: unknown;
  if (request.method === "POST") {
    parsedBody = await request
      .clone()
      .json()
      .catch(() => undefined);
  }
  const messages = Array.isArray(parsedBody) ? parsedBody : parsedBody ? [parsedBody] : [];
  const initialize = messages.find((message) => (message as { method?: string })?.method === "initialize") as
    | { params?: { clientInfo?: { name?: string } } }
    | undefined;

  let identity: Identity;
  try {
    identity = await convexOp<Identity>(env, "identify", {
      hash,
      ...(initialize?.params?.clientInfo?.name ? { clientName: initialize.params.clientInfo.name } : {}),
    });
  } catch (error) {
    if (error instanceof KeyRefused) return unauthorized(origin, error.message, true);
    throw error;
  }

  const context: Context = { env, identity, hash, origin };
  const handler = createMcpHandler(() => buildServer(context));
  return handler.fetch(request, parsedBody === undefined ? {} : { parsedBody });
}
