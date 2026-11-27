import { parseSetCookieHeader } from "better-auth/cookies";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toBase64Url } from "./lib/crypto";
import { CONVEX_SITE, envForTests, invite, setup, type T, team } from "./test.setup";

// The static app on SITE_URL calls Better Auth on the Convex site, another origin, in cross-domain mode: the
// browser keeps Better Auth's cookies itself and sends them as a Better-Auth-Cookie header (convex/auth.ts). These
// go through the real HTTP routes the way the app's auth client does.

const SITE = "http://localhost:5177";
const password = "correct horse battery";
const REDIRECT = "http://127.0.0.1:43110/callback";

// Before Convex's modules load (test.setup.ts loads them in beforeAll): the HTTP router works out which origins CORS
// allows once, from the auth options it was registered with, as a deployment does from its env at startup.
vi.stubEnv("SITE_URL", SITE);

let warnings: string[] = [];
beforeEach(() => {
  for (const [name, value] of Object.entries({ ...envForTests, SITE_URL: SITE, CONVEX_SITE_URL: CONVEX_SITE }))
    vi.stubEnv(name, value);
  warnings = [];
  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** What crossDomainClient keeps: the cookies from Set-Better-Auth-Cookie, sent back as one header. */
function jar(answer: Response, previous = ""): string {
  const cookies = new Map(
    previous
      .split("; ")
      .filter(Boolean)
      .map((pair) => [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)] as const),
  );
  for (const [name, cookie] of parseSetCookieHeader(answer.headers.get("Set-Better-Auth-Cookie") ?? ""))
    cookies.set(name, cookie.value);
  return [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
}

function call(t: T, path: string, body: unknown, cookie = "") {
  return t.fetch(`/api/auth${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: SITE, "Better-Auth-Cookie": cookie },
    body: JSON.stringify(body),
  });
}

async function joined(t: T) {
  const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
  const { token } = await invite(t, teamId, "maya@fieldnote.app");
  const answer = await call(t, "/sign-up/email", {
    email: "maya@fieldnote.app",
    password,
    name: "Maya",
    inviteToken: token,
  });
  expect(answer.status).toBe(200);
  return jar(answer);
}

describe("Better Auth across origins", () => {
  it("lets the app's origin call it with the cookie header, and no one else", async () => {
    const t = setup();
    const preflight = (origin: string) =>
      t.fetch("/api/auth/sign-in/email", {
        method: "OPTIONS",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type, better-auth-cookie",
        },
      });
    const ours = await preflight(SITE);
    expect(ours.headers.get("Access-Control-Allow-Origin")).toBe(SITE);
    expect(ours.headers.get("Access-Control-Allow-Headers")?.toLowerCase()).toContain("better-auth-cookie");
    const theirs = await preflight("https://evil.example");
    expect(theirs.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("answers with Set-Better-Auth-Cookie instead of Set-Cookie, and reads the session back from it", async () => {
    const t = setup();
    const cookie = await joined(t);
    // The session, and the Convex token the app's first session read signs its socket in with (lib/session.ts).
    expect(cookie).toMatch(/better-auth\.session_token=/);
    expect(cookie).toMatch(/better-auth\.convex_jwt=ey/);
    const session = await t.fetch("/api/auth/get-session", { headers: { Origin: SITE, "Better-Auth-Cookie": cookie } });
    expect(session.headers.get("Set-Cookie")).toBeNull();
    expect(session.headers.get("Set-Better-Auth-Cookie")).toMatch(/convex_jwt=/);
    expect(((await session.json()) as { user: { email: string } }).user.email).toBe("maya@fieldnote.app");
    // The Convex token the app's socket signs in with.
    const token = await t.fetch("/api/auth/convex/token", { headers: { Origin: SITE, "Better-Auth-Cookie": cookie } });
    expect(((await token.json()) as { token?: string }).token).toMatch(/^ey/);
  });

  it("emails a reset link to the app's own page, which resets the password", async () => {
    const t = setup();
    await joined(t);
    const asked = await call(t, "/request-password-reset", {
      email: "maya@fieldnote.app",
      redirectTo: "/reset-password",
    });
    expect(asked.status).toBe(200);
    const line = warnings.find((warning) => warning.includes("local password reset link"));
    const link = new URL(line?.split(": ").pop() ?? "");
    expect(`${link.origin}${link.pathname}`).toBe(`${SITE}/reset-password`);
    const reset = await call(t, "/reset-password", {
      newPassword: "a brand new password",
      token: link.searchParams.get("token"),
    });
    expect(reset.status).toBe(200);
    const signIn = await call(t, "/sign-in/email", { email: "maya@fieldnote.app", password: "a brand new password" });
    expect(signIn.status).toBe(200);
  });

  it("sends MCP sign-ins to the app's pages and continues from a session the browser already has", async () => {
    const t = setup();
    const cookie = await joined(t);
    const metadata = await t.fetch("/.well-known/oauth-authorization-server/api/auth");
    expect(await metadata.json()).toMatchObject({ issuer: `${CONVEX_SITE}/api/auth` });

    const registered = await t.fetch("/api/auth/oauth2/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Test agent",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
      }),
    });
    const { client_id } = (await registered.json()) as { client_id: string };
    const verifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = toBase64Url(
      new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    );
    const query = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: REDIRECT,
      scope: "canvas offline_access",
      state: "xyz",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${SITE}/mcp`,
    });
    // The browser's visit to the Convex site carries no cookies at all, so it always lands on the app's sign-in.
    const authorize = await t.fetch(`/api/auth/oauth2/authorize?${query}`);
    expect(authorize.status).toBe(302);
    const signIn = new URL(authorize.headers.get("Location") ?? "");
    expect(`${signIn.origin}${signIn.pathname}`).toBe(`${SITE}/sign-in`);

    // Already signed in there: the page continues the request with the session it holds, on to consent.
    const continued = await call(
      t,
      "/oauth2/continue",
      { postLogin: true, oauth_query: signIn.search.slice(1) },
      cookie,
    );
    expect(continued.status).toBe(200);
    const consent = new URL(((await continued.json()) as { url: string }).url);
    expect(`${consent.origin}${consent.pathname}`).toBe(`${SITE}/oauth/consent`);

    const approved = await call(t, "/oauth2/consent", { accept: true, oauth_query: consent.search.slice(1) }, cookie);
    const back = new URL(((await approved.json()) as { url: string }).url);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get("iss")).toBe(`${CONVEX_SITE}/api/auth`);
    const tokens = await t.fetch("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: back.searchParams.get("code") ?? "",
        code_verifier: verifier,
        redirect_uri: REDIRECT,
        client_id,
        resource: `${SITE}/mcp`,
      }).toString(),
    });
    expect(tokens.status).toBe(200);
    expect(((await tokens.json()) as { access_token?: string }).access_token).toMatch(/^pc_at_/);
  });
});
