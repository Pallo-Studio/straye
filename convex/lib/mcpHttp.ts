import type { Identity } from "../../src/lib/server/mcp/convex";
import { handleMcp, type McpBackend } from "../../src/lib/server/mcp/handler";
import { handleOAuthDiscovery, ISSUER_METADATA_PATH } from "../../src/lib/server/mcp/oauth";
import { errorResult, type ToolResult } from "../../src/lib/server/mcp/results";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { createAuth } from "../auth";
import { siteUrl } from "./env";
import { callToolHere, cloudToolsOn, drawsWith, NEEDS_NODE } from "./mcpCloud";
import { mcpOp } from "./mcpOps";

// The MCP server's HTTP side on the Convex site (http.ts routes): POST/GET/DELETE /mcp and its OAuth discovery
// documents. The protocol and the bearer checks run here, in the default runtime, and so do most tool calls
// (lib/mcpCloud.ts); tools that draw run in a Node action (mcpTools.ts call), where the renderer is.

/** Convex actions take at most 16 MiB of arguments; a tool call's are passed as text, with room to spare. */
const MAX_ARGS_BYTES = 15 * 1024 * 1024;

/** Where the Convex site is reached: CONVEX_SITE_URL, which Convex sets, else the request's own origin. */
export function convexSite(request: Request): string {
  return (process.env.CONVEX_SITE_URL?.trim() || new URL(request.url).origin).replace(/\/+$/, "");
}

/** Browser-based MCP clients (an inspector, a web agent) call from other origins with a bearer, never cookies. */
export const MCP_CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

function headed(response: Response, extra: Record<string, string>): Response {
  const out = new Response(response.body, response);
  for (const [name, value] of Object.entries(extra)) out.headers.set(name, value);
  out.headers.set("X-Robots-Tag", "noindex, nofollow");
  return out;
}

export function mcpBackend(ctx: ActionCtx): McpBackend {
  return {
    identify: (hash, clientName) => mcpOp<Identity>(ctx, "identify", { hash, ...(clientName ? { clientName } : {}) }),
    begin: (hash, tool) => mcpOp<Identity>(ctx, "begin", { hash, tool }),
    async call({ hash, identity, name, args, deadline }): Promise<ToolResult> {
      const text = JSON.stringify(args);
      if (text.length > MAX_ARGS_BYTES)
        return errorResult(
          `That call's arguments are ${Math.round(text.length / 1024 / 1024)} MB, over the 15 MB a tool call can take. Split it, or pass large images as https URLs.`,
        );
      // Most tools run right here, in the default runtime (lib/mcpCloud.ts); ones that draw run in the Node action.
      if (cloudToolsOn() && !drawsWith(name, args)) {
        const here = await callToolHere(ctx, { hash, identity, name, args, deadline });
        if (here !== NEEDS_NODE) return here;
      }
      const answer: string = await ctx.runAction(internal.mcpTools.call, {
        hash,
        identity,
        name,
        args: text,
        deadline,
      });
      return JSON.parse(answer) as ToolResult;
    },
  };
}

/** POST, GET and DELETE /mcp. */
export async function serveMcp(ctx: ActionCtx, request: Request): Promise<Response> {
  return headed(await handleMcp(request, mcpBackend(ctx), convexSite(request)), MCP_CORS);
}

export const mcpPreflight = () => new Response(null, { status: 204, headers: MCP_CORS });

/** The OAuth discovery documents (RFC 9728 and RFC 8414), for the MCP server and Better Auth on this site. */
export async function serveDiscovery(ctx: ActionCtx, request: Request): Promise<Response> {
  const site = convexSite(request);
  const response = await handleOAuthDiscovery(request, {
    site,
    app: siteUrl(),
    // Better Auth's own metadata document, asked of its handler directly rather than over the network.
    authorizationServer: () =>
      createAuth(ctx).handler(
        new Request(`${site}${ISSUER_METADATA_PATH}`, { headers: { Accept: "application/json" } }),
      ),
  });
  return headed(response, {});
}
