import { env } from "cloudflare:workers";
import handler from "@tanstack/react-start/server-entry";
import { type FontBindings, handleFontRoute, isFontRoute } from "./lib/server/fonts";
import { handleMcp, type McpEnv } from "./lib/server/mcp/handler";
import { handleOAuthDiscovery, isOAuthDiscoveryRoute } from "./lib/server/mcp/oauth";
import { handleRender, isRenderRoute, type RenderEnv } from "./lib/server/mcp/render-route";
import { handleProjectIcon } from "./lib/server/project-icons";
import { handleRoomRoute, isRoomRoute, type RoomBindings } from "./lib/server/rooms";

// The Durable Object classes this Worker hosts (wrangler.jsonc durable_objects).
export { FileShell } from "./lib/server/file-shell";
export { PageRoom } from "./lib/server/page-room";

/**
 * The Worker entry (wrangler.jsonc `main`). Live-file routes (sync sockets, uploads, assets), the MCP server, its
 * OAuth discovery documents and its render page are answered here, before TanStack Start: a WebSocket upgrade has to reach its room
 * untouched, and MCP clients speak JSON-RPC, not pages. Everything else is TanStack Start's handler. Canvas is an
 * internal tool, so every response asks search engines to stay out.
 */
export default {
  async fetch(request: Request, ...rest: unknown[]): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/project-icon") return robots(await handleProjectIcon(request));
    if (isRoomRoute(pathname)) {
      const response = await handleRoomRoute(request, env as unknown as RoomBindings);
      // A 101 carries the socket; its headers can't be rewrapped.
      if (response.status === 101) return response;
      return robots(response);
    }
    if (pathname === "/mcp") return robots(await handleMcp(request, env as unknown as McpEnv));
    if (isOAuthDiscoveryRoute(pathname)) return robots(await handleOAuthDiscovery(request, env as unknown as McpEnv));
    if (isRenderRoute(pathname)) return robots(await handleRender(request, env as unknown as RenderEnv));
    if (isFontRoute(pathname)) return robots(await handleFontRoute(request, env as unknown as FontBindings));
    const response: Response = await (handler.fetch as (request: Request, ...rest: unknown[]) => Promise<Response>)(
      request,
      ...rest,
    );
    const page = robots(response);
    // Pages are rendered for the person asking and carry their session and Convex token: never kept by a cache.
    if (page.headers.get("content-type")?.includes("text/html")) page.headers.set("Cache-Control", "private, no-store");
    return page;
  },
};

function robots(response: Response): Response {
  const headed = new Response(response.body, response);
  headed.headers.set("X-Robots-Tag", "noindex, nofollow");
  return headed;
}
