import { env } from "cloudflare:workers";
import handler from "@tanstack/react-start/server-entry";
import { handleMcp, type McpEnv } from "./lib/server/mcp/handler";
import { handleOAuthDiscovery, isOAuthDiscoveryRoute } from "./lib/server/mcp/oauth";
import { handleRender, isRenderRoute, type RenderEnv } from "./lib/server/mcp/render-route";

/**
 * The Worker entry (wrangler.jsonc `main`). The MCP server, its OAuth discovery documents and its render page are
 * answered here, before TanStack Start: MCP clients speak JSON-RPC, not pages. Live docs, presence, uploads, assets,
 * libraries, fonts and email are in Convex. Everything else is TanStack Start's handler. Canvas is an internal tool,
 * so every response asks search engines to stay out.
 */
export default {
  async fetch(request: Request, ...rest: unknown[]): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") return robots(await handleMcp(request, env as unknown as McpEnv));
    if (isOAuthDiscoveryRoute(pathname)) return robots(await handleOAuthDiscovery(request, env as unknown as McpEnv));
    if (isRenderRoute(pathname)) return robots(await handleRender(request, env as unknown as RenderEnv));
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
