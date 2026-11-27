import type { PageRoom } from "../page-room";
import { isRoomId, pageRoomName } from "../room-routes";
import { type ConvexEnv, convexOp } from "./convex";
import { verifyRenderToken } from "./render-token";
import type { RenderFont } from "./room-rpc";

// GET /api/render/:fileId?token=...: the page Browser Rendering screenshots for the MCP tools. It draws the nodes the
// token names (their artboards) from the file's live doc, with the canvas's own rules (@straye/doc render.ts), and
// the team's uploaded fonts. Nothing else can load it: the token is signed by the Worker, names one file and lasts
// a minute.

export type RenderEnv = ConvexEnv & {
  PAGE_ROOM: DurableObjectNamespace<PageRoom>;
  ROOM_TOKEN_SECRET?: string;
};

export const isRenderRoute = (pathname: string) => pathname.startsWith("/api/render/");

/** Marks each page's part of a joined render page; renderPdf stacks the parts so pages print in order. */
export const SEGMENT_ATTR = "data-straye-segment";

const WORLD_OPEN = '<div id="world">';
const WORLD_CLOSE = "</div></body></html>";

/**
 * Render pages of several pages (renderRoomHtml's, one per page room) as one: the first page's head with the other
 * heads' font links and styles added, and each page's drawing in its own absolutely placed part of the world, so
 * every page keeps its own coordinates. Parts overlap until the printer stacks them (browser.ts stackSegments).
 */
export function joinRenderHtml(pages: string[]): string {
  const [first, ...rest] = pages;
  if (first === undefined) throw new Error("joinRenderHtml needs at least one page.");
  if (!rest.length) return first;
  const split = (html: string) => {
    const headEnd = html.indexOf("</head>");
    const worldStart = html.indexOf(WORLD_OPEN);
    const worldEnd = html.lastIndexOf(WORLD_CLOSE);
    if (headEnd < 0 || worldStart < 0 || worldEnd < worldStart)
      throw new Error("A render page isn't in the form expected.");
    const headStart = html.indexOf("<head>") + "<head>".length;
    return {
      before: html.slice(0, headEnd),
      head: html.slice(headStart, headEnd),
      world: html.slice(worldStart + WORLD_OPEN.length, worldEnd),
    };
  };
  const parts = pages.map(split);
  const base = parts[0] as ReturnType<typeof split>;
  const links = new Set<string>(base.head.match(/<link [^>]*>/g) ?? []);
  const extra: string[] = [];
  for (const part of parts.slice(1)) {
    for (const link of part.head.match(/<link [^>]*>/g) ?? []) {
      if (links.has(link)) continue;
      links.add(link);
      extra.push(link);
    }
    extra.push(...(part.head.match(/<style>[\s\S]*?<\/style>/g) ?? []));
  }
  const worlds = parts
    .map((part, i) => `<div ${SEGMENT_ATTR}="${i}" style="position: absolute; left: 0; top: 0;">${part.world}</div>`)
    .join("");
  return `${base.before}${extra.join("")}</head><body>${WORLD_OPEN}${worlds}${WORLD_CLOSE}`;
}

export async function handleRender(request: Request, env: RenderEnv): Promise<Response> {
  const url = new URL(request.url);
  const fileId = url.pathname.slice("/api/render/".length);
  if (request.method !== "GET" || !/^[\w-]+$/.test(fileId)) return new Response("Not found", { status: 404 });
  const claims = await verifyRenderToken(url.searchParams.get("token") ?? "", env.ROOM_TOKEN_SECRET?.trim() ?? "");
  if (!claims || claims.fileId !== fileId) return new Response("This render link expired.", { status: 401 });
  // A missing font list draws the page with fallbacks rather than failing the screenshot.
  const fonts = await convexOp<RenderFont[]>(env, "fileFonts", { fileId }).catch((error: unknown) => {
    console.warn("render: team fonts unavailable", error);
    return [];
  });
  let html: string;
  if (claims.pages !== undefined) {
    // Nodes on several pages: each page's part from its room, one room after another, joined.
    if (!claims.pages.every((page) => isRoomId(page.pageId))) return new Response("Not found", { status: 404 });
    const parts: string[] = [];
    for (const { pageId, nodeIds } of claims.pages) {
      const page = env.PAGE_ROOM.get(env.PAGE_ROOM.idFromName(pageRoomName(fileId, pageId)));
      parts.push(await page.renderHtml({ fileId, pageId }, nodeIds, url.origin, fonts));
    }
    html = joinRenderHtml(parts);
  } else if (claims.pageId !== undefined) {
    // Nodes on one page (and a page room's own thumbnail): drawn from that page's room.
    if (!isRoomId(claims.pageId)) return new Response("Not found", { status: 404 });
    const page = env.PAGE_ROOM.get(env.PAGE_ROOM.idFromName(pageRoomName(fileId, claims.pageId)));
    html = await page.renderHtml({ fileId, pageId: claims.pageId }, claims.nodeIds, url.origin, fonts);
  } else {
    // Every render names the page or pages its nodes are on.
    return new Response("Not found", { status: 404 });
  }
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      // Only styles, fonts, images and video fills' clips (which MCP video exports play): the page never runs script.
      // Team fonts and uploaded clips come from this site's /api/assets.
      "Content-Security-Policy":
        "default-src 'none'; img-src * data: blob:; media-src 'self' https: blob:; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:",
    },
  });
}
