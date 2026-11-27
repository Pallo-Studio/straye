import handler from "@tanstack/react-start/server-entry";

/**
 * The Worker entry (wrangler.jsonc `main`): TanStack Start's handler. Live docs, presence, uploads, assets,
 * libraries, fonts, email, the MCP server and its OAuth discovery, and rendering are all in Convex now
 * (`<CONVEX_SITE_URL>/mcp`). Canvas is an internal tool, so every response asks search engines to stay out.
 */
export default {
  async fetch(request: Request, ...rest: unknown[]): Promise<Response> {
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
