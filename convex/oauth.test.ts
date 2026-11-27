import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex, toBase64Url } from "./lib/crypto";
import { ACCESS_TOKEN_PREFIX, REFRESH_TOKEN_PREFIX } from "./lib/oauth";
import { peopleOf } from "./lib/people";
import { CONVEX_SITE, envForTests, invite, SITE, setup, signUp, type T, team } from "./test.setup";

// "Sign in with your Straye account" for MCP clients, through Better Auth's real HTTP routes: dynamic registration,
// the authorize and consent round trip with PKCE, token issue and refresh, revocation (by the client, from the
// Agents page, and by removing the person), and the person's live role deciding what the agent may do.

beforeEach(() => {
  for (const [name, value] of Object.entries({
    ...envForTests,
    CONVEX_SITE_URL: CONVEX_SITE,
    INTERNAL_API_SECRET: "internal",
  }))
    vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const REDIRECT = "http://127.0.0.1:43110/callback";
const RESOURCE = `${SITE}/mcp`;

type Tokens = { access_token: string; refresh_token?: string; expires_in: number; scope: string; token_type: string };

/** A person invited onto the team with `role`, signed up through the real route: their session cookie. */
async function signedUpAs(t: T, teamId: Id<"teams">, email: string, name: string, role: "editor" | "viewer") {
  const { token } = await invite(t, teamId, email, { role });
  const response = await signUp(t, { email, password: "correct horse battery", name, inviteToken: token });
  expect(response.status).toBe(200);
  const cookie = response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
  const member = (await t.run((ctx) => ctx.db.query("members").collect())).find((row) => row.email === email);
  if (!member) throw new Error("no member");
  const session = (await t.run((ctx) =>
    ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "session",
      where: [{ field: "userId", value: member.userId }],
    }),
  )) as { _id: string };
  return { cookie, member, as: t.withIdentity({ subject: member.userId, sessionId: session._id, email }) };
}

async function register(t: T, name = "Claude Code (straye)") {
  const response = await t.fetch("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(response.ok).toBe(true);
  return ((await response.json()) as { client_id: string }).client_id;
}

async function pkce() {
  const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge: toBase64Url(digest) };
}

/** Authorize and approve on the consent screen: the code and PKCE verifier the MCP client ends up holding. */
async function approve(t: T, clientId: string, cookie: string) {
  const { verifier, challenge } = await pkce();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: "canvas offline_access",
    state: "xyz",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  const authorize = await t.fetch(`/api/auth/oauth2/authorize?${query}`, { headers: { Cookie: cookie } });
  expect(authorize.status).toBe(302);
  const consentPage = new URL(authorize.headers.get("Location") ?? "");
  // Approved before (and not revoked since): straight back to the client with a code, no consent screen.
  if (consentPage.href.startsWith(REDIRECT))
    return { code: consentPage.searchParams.get("code") ?? "", verifier, skippedConsent: true };
  // The consent screen is a page of the app, on SITE_URL, not of the Convex site Better Auth runs on.
  expect(`${consentPage.origin}${consentPage.pathname}`).toBe(`${SITE}/oauth/consent`);

  const consent = await t.fetch("/api/auth/oauth2/consent", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie, Origin: SITE },
    body: JSON.stringify({ accept: true, oauth_query: consentPage.search.slice(1) }),
  });
  expect(consent.status).toBe(200);
  const { url } = (await consent.json()) as { url: string };
  const back = new URL(url);
  expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
  expect(back.searchParams.get("state")).toBe("xyz");
  return { code: back.searchParams.get("code") ?? "", verifier, skippedConsent: false };
}

/** Authorize, approve, and trade the code: what an MCP client does after registering. */
async function connect(t: T, clientId: string, cookie: string) {
  const { code, verifier } = await approve(t, clientId, cookie);
  const tokens = await token(t, {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT,
    client_id: clientId,
    resource: RESOURCE,
  });
  expect(tokens.status).toBe(200);
  return tokens.body as Tokens;
}

async function token(t: T, form: Record<string, string>) {
  const response = await t.fetch("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const identify = async (t: T, bearer: string) =>
  t.mutation(internal.mcp.identify, { hash: await sha256Hex(bearer), clientName: "claude-code" });

async function oauthRows(t: T, model: "oauthAccessToken" | "oauthRefreshToken" | "oauthConsent") {
  return t.run(async (ctx) => {
    const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model,
      paginationOpts: { numItems: 100, cursor: null },
    })) as { page: unknown[] };
    return result.page.length;
  });
}

describe("OAuth sign-in for MCP clients", () => {
  it("advertises itself and registers public clients without a session", async () => {
    const t = setup();
    const metadata = await t.fetch("/api/auth/.well-known/oauth-authorization-server");
    expect(metadata.status).toBe(200);
    expect(await metadata.json()).toMatchObject({
      issuer: `${CONVEX_SITE}/api/auth`,
      authorization_endpoint: `${CONVEX_SITE}/api/auth/oauth2/authorize`,
      token_endpoint: `${CONVEX_SITE}/api/auth/oauth2/token`,
      registration_endpoint: `${CONVEX_SITE}/api/auth/oauth2/register`,
      revocation_endpoint: `${CONVEX_SITE}/api/auth/oauth2/revoke`,
      code_challenge_methods_supported: ["S256"],
      scopes_supported: ["canvas", "offline_access"],
    });
    expect(await register(t)).toMatch(/^[A-Za-z]{32}$/);
  });

  it("issues tokens that act as the person, named after the client and them", async () => {
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    const { cookie, member, as: dan } = await signedUpAs(t, teamId, "dan@linewise.io", "Dan Okafor", "editor");
    const tokens = await connect(t, await register(t), cookie);
    expect(tokens.access_token.startsWith(ACCESS_TOKEN_PREFIX)).toBe(true);
    expect(tokens.refresh_token?.startsWith(REFRESH_TOKEN_PREFIX)).toBe(true);
    expect(tokens).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "canvas offline_access" });

    const who = await identify(t, tokens.access_token);
    expect(who).toMatchObject({
      kind: "oauth",
      role: "editor",
      userId: member.userId,
      teamId,
      keyName: "Claude Code for Dan",
    });
    // The agent is listed next to access keys, and history names it.
    const grants = await dan.query(api.agentGrants.list, {});
    expect(grants).toMatchObject([{ name: "Claude Code for Dan", clientName: "Claude Code (straye)", mine: true }]);
    const credited = await t.run(async (ctx) => (await peopleOf(ctx, teamId))(`agent:${who.keyId}`));
    expect(credited).toEqual({
      userId: `agent:${who.keyId}`,
      name: "Claude Code for Dan",
      email: null,
      kind: "agent",
      guest: false,
    });

    // Tool calls count toward the week and the grant.
    for (let i = 0; i < 2; i++)
      await t.mutation(internal.mcp.begin, { hash: await sha256Hex(tokens.access_token), tool: "get_basic_info" });
    const admin = users["tamsin@straye.dev"].as;
    expect(await admin.query(api.accessKeys.weeklyToolCalls, {})).toBe(2);
    const [listed] = await admin.query(api.agentGrants.list, {});
    expect(listed).toMatchObject({ callCount: 2, personName: "Dan Okafor", mine: false });
  });

  it("refreshes, rotating the refresh token, and the new access token works", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    const { cookie } = await signedUpAs(t, teamId, "dan@linewise.io", "Dan", "editor");
    const clientId = await register(t);
    const first = await connect(t, clientId, cookie);
    const refreshed = await token(t, {
      grant_type: "refresh_token",
      refresh_token: first.refresh_token ?? "",
      client_id: clientId,
      resource: RESOURCE,
    });
    expect(refreshed.body).toMatchObject({ token_type: "Bearer" });
    expect(refreshed.status).toBe(200);
    const next = refreshed.body as Tokens;
    expect(next.access_token).not.toBe(first.access_token);
    expect(next.refresh_token).not.toBe(first.refresh_token);
    const a = await identify(t, first.access_token);
    const b = await identify(t, next.access_token);
    // One connection, one agent, however many tokens it goes through.
    expect(b.keyId).toBe(a.keyId);
    // The old refresh token is spent.
    const replay = await token(t, {
      grant_type: "refresh_token",
      refresh_token: first.refresh_token ?? "",
      client_id: clientId,
    });
    expect(replay.status).toBe(400);
  });

  it("stops a token the client revokes", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    const { cookie } = await signedUpAs(t, teamId, "dan@linewise.io", "Dan", "editor");
    const clientId = await register(t);
    const tokens = await connect(t, clientId, cookie);
    await identify(t, tokens.access_token);
    const revoked = await t.fetch("/api/auth/oauth2/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: tokens.access_token, client_id: clientId }).toString(),
    });
    expect(revoked.status).toBe(200);
    await expect(identify(t, tokens.access_token)).rejects.toThrow(/isn't valid/);
    const refreshRevoked = await t.fetch("/api/auth/oauth2/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: tokens.refresh_token ?? "",
        client_id: clientId,
        token_type_hint: "refresh_token",
      }).toString(),
    });
    expect(refreshRevoked.status).toBe(200);
    const refresh = await token(t, {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token ?? "",
      client_id: clientId,
    });
    expect(refresh.status).toBe(400);
  });

  it("disconnects from the Agents page: tokens, refresh and consent all go", async () => {
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    const { cookie, as: dan } = await signedUpAs(t, teamId, "dan@linewise.io", "Dan", "editor");
    const clientId = await register(t);
    const tokens = await connect(t, clientId, cookie);
    const who = await identify(t, tokens.access_token);
    // Someone else's agent is an admin's to disconnect, not a teammate's.
    const [grant] = await dan.query(api.agentGrants.list, {});
    await users["tamsin@straye.dev"].as.mutation(api.agentGrants.revoke, { grantId: grant?._id as never });
    await expect(identify(t, tokens.access_token)).rejects.toThrow(/isn't valid|revoked/);
    const refresh = await token(t, {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token ?? "",
      client_id: clientId,
    });
    expect(refresh.status).toBe(400);
    expect(await dan.query(api.agentGrants.list, {})).toEqual([]);
    expect(await oauthRows(t, "oauthConsent")).toBe(0);
    // History still names it.
    const people = await t.run(async (ctx) => (await peopleOf(ctx, teamId))(`agent:${who.keyId}`));
    expect(people).toMatchObject({ name: "Claude Code for Dan", kind: "agent" });
    // Reconnecting means approving again, and makes a new agent.
    const again = await connect(t, clientId, cookie);
    expect((await identify(t, again.access_token)).keyId).not.toBe(who.keyId);
  });

  it("follows the person's live role: a viewer's agent reads but can't write", async () => {
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    const { cookie, member } = await signedUpAs(t, teamId, "dan@linewise.io", "Dan", "editor");
    const tokens = await connect(t, await register(t), cookie);
    const hash = await sha256Hex(tokens.access_token);
    await t.mutation(internal.mcp.identify, { hash });
    await expect(t.mutation(internal.mcp.createFile, { hash, name: "Allowed" })).resolves.toMatchObject({
      name: "Allowed",
    });
    await users["tamsin@straye.dev"].as.mutation(api.members.changeRole, { memberId: member._id, role: "viewer" });
    expect((await t.mutation(internal.mcp.identify, { hash })).role).toBe("viewer");
    await expect(t.mutation(internal.mcp.createFile, { hash, name: "Nope" })).rejects.toThrow(/viewer/);
    await expect(t.query(internal.mcp.listFiles, { hash })).resolves.toMatchObject({ teamName: "Straye team" });
    // And back: unlike an access key, a signed-in agent is never capped at an older role.
    await users["tamsin@straye.dev"].as.mutation(api.members.changeRole, { memberId: member._id, role: "admin" });
    expect((await t.mutation(internal.mcp.identify, { hash })).role).toBe("admin");
  });

  it("revokes everything a member connected when they are removed from the team", async () => {
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    const { cookie, member } = await signedUpAs(t, teamId, "dan@linewise.io", "Dan", "editor");
    const clientId = await register(t);
    const tokens = await connect(t, clientId, cookie);
    await identify(t, tokens.access_token);
    expect(await oauthRows(t, "oauthAccessToken")).toBe(1);
    await users["tamsin@straye.dev"].as.mutation(api.members.remove, { memberId: member._id });
    expect(await oauthRows(t, "oauthAccessToken")).toBe(0);
    expect(await oauthRows(t, "oauthRefreshToken")).toBe(0);
    expect(await oauthRows(t, "oauthConsent")).toBe(0);
    await expect(identify(t, tokens.access_token)).rejects.toThrow(/isn't valid/);
    const refresh = await token(t, {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token ?? "",
      client_id: clientId,
    });
    expect(refresh.status).toBe(400);
  });

  it("refuses PKCE-less codes, wrong verifiers and unknown resources", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    const { cookie } = await signedUpAs(t, teamId, "dan@linewise.io", "Dan", "editor");
    const clientId = await register(t);
    const noPkce = await t.fetch(
      `/api/auth/oauth2/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, scope: "canvas" })}`,
      { headers: { Cookie: cookie } },
    );
    expect(new URL(noPkce.headers.get("Location") ?? "").searchParams.get("error")).toBe("invalid_request");
    const { code } = await approve(t, clientId, cookie);
    const wrongVerifier = await token(t, {
      grant_type: "authorization_code",
      code,
      code_verifier: (await pkce()).verifier,
      redirect_uri: REDIRECT,
      client_id: clientId,
    });
    expect(wrongVerifier.status).toBeGreaterThanOrEqual(400);
    expect(wrongVerifier.body).not.toHaveProperty("access_token");
    // The consent stands, so the next authorize skips the screen.
    expect((await approve(t, clientId, cookie)).skippedConsent).toBe(true);
    const tokens = await connect(t, clientId, cookie);
    expect(tokens.access_token).toBeTruthy();
    const badResource = await token(t, {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token ?? "",
      client_id: clientId,
      resource: "https://elsewhere.example/mcp",
    });
    expect(badResource.status).toBe(400);
  });

  it("won't grant anything to someone who is on no team", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    const { cookie, member } = await signedUpAs(t, teamId, "dan@linewise.io", "Dan", "editor");
    await t.run((ctx) => ctx.db.delete(member._id));
    const { challenge } = await pkce();
    const authorize = await t.fetch(
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: await register(t),
        redirect_uri: REDIRECT,
        scope: "canvas offline_access",
        code_challenge: challenge,
        code_challenge_method: "S256",
      })}`,
      { headers: { Cookie: cookie } },
    );
    expect(authorize.status).toBe(403);
    expect(await oauthRows(t, "oauthConsent")).toBe(0);
  });
});
