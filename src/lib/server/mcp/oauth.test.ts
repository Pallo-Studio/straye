import { afterEach, describe, expect, it, vi } from "vitest";
import { bearerChallenge, handleOAuthDiscovery, isOAuthDiscoveryRoute } from "./oauth";

// OAuth discovery for the MCP server: the 401 challenge points at the protected resource metadata, which points at
// Better Auth's issuer, whose own metadata the Worker relays from Convex.

afterEach(() => vi.restoreAllMocks());

const ORIGIN = "https://app.straye.test";

describe("MCP OAuth discovery", () => {
  it("challenges with the resource metadata URL, and marks a refused token invalid", () => {
    expect(bearerChallenge(ORIGIN)).toBe(
      `Bearer realm="Straye", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp", scope="canvas offline_access"`,
    );
    expect(bearerChallenge(ORIGIN, { code: "invalid_token", description: 'Revoked "now"' })).toContain(
      `error="invalid_token", error_description="Revoked now"`,
    );
  });

  it("serves the protected resource metadata at the RFC 9728 path and the root", async () => {
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      expect(isOAuthDiscoveryRoute(path)).toBe(true);
      const response = await handleOAuthDiscovery(new Request(`${ORIGIN}${path}`), {});
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(await response.json()).toMatchObject({
        resource: `${ORIGIN}/mcp`,
        authorization_servers: [`${ORIGIN}/api/auth`],
        scopes_supported: ["canvas", "offline_access"],
      });
    }
    expect(isOAuthDiscoveryRoute("/.well-known/oauth-protected-resource/other")).toBe(false);
  });

  it("relays the authorization server metadata from Better Auth on Convex", async () => {
    const metadata = { issuer: `${ORIGIN}/api/auth`, token_endpoint: `${ORIGIN}/api/auth/oauth2/token` };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(metadata));
    const response = await handleOAuthDiscovery(
      new Request(`${ORIGIN}/.well-known/oauth-authorization-server/api/auth`),
      { CONVEX_SITE_URL: "https://example.convex.site/" },
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.convex.site/api/auth/.well-known/oauth-authorization-server",
      expect.anything(),
    );
    expect(await response.json()).toEqual(metadata);
    const post = await handleOAuthDiscovery(
      new Request(`${ORIGIN}/.well-known/oauth-authorization-server`, { method: "POST" }),
      {},
    );
    expect(post.status).toBe(405);
  });
});
