// A real MCP client signing in to Straye with OAuth, through the MCP SDK's own auth flow: discovery from the
// 401, dynamic registration, PKCE, consent, token exchange, then tool calls, a refresh and a check after revoking.
//
//   bun scripts/mcp-oauth.ts connect [--browser]      sign in, save the session (MCP_OAUTH_STORE, default in tmp)
//   bun scripts/mcp-oauth.ts call '<json [[tool,args],...]>'   call tools with the saved session
//   bun scripts/mcp-oauth.ts refresh                  spoil the access token and let the SDK refresh it
//
// MCP_URL (default <VITE_CONVEX_SITE_URL>/mcp). `connect` signs in as MCP_EMAIL with MCP_PASSWORD by driving the same
// HTTP calls the sign-in and consent pages make; with --browser it prints the authorize URL instead and waits for a
// person (or a browser automation) to sign in and press Allow.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Client,
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthTokens,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";

const [command = "call", ...rest] = process.argv.slice(2);
// The MCP server is on the Convex site; bun reads VITE_CONVEX_SITE_URL from .env.local.
const url = new URL(process.env.MCP_URL ?? `${process.env.VITE_CONVEX_SITE_URL ?? "http://127.0.0.1:3211"}/mcp`);
// Tokens live outside the repo, so they can't be committed by accident.
const STORE = process.env.MCP_OAUTH_STORE ?? join(tmpdir(), "straye-mcp-oauth.json");
const PORT = Number(process.env.MCP_CALLBACK_PORT ?? 43117);
const redirectUrl = `http://127.0.0.1:${PORT}/callback`;

type Saved = { client?: OAuthClientInformationMixed; tokens?: OAuthTokens; verifier?: string };
const load = (): Saved => (existsSync(STORE) ? (JSON.parse(readFileSync(STORE, "utf8")) as Saved) : {});
const save = (patch: Partial<Saved>) => writeFileSync(STORE, JSON.stringify({ ...load(), ...patch }, null, 2));

let pendingAuthorization: URL | null = null;

const provider: OAuthClientProvider = {
  get redirectUrl() {
    return redirectUrl;
  },
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: process.env.MCP_CLIENT_NAME ?? "OAuth probe (straye)",
      redirect_uris: [redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  },
  clientInformation: () => load().client,
  saveClientInformation: (client) => save({ client }),
  tokens: () => load().tokens,
  saveTokens: (tokens) => save({ tokens }),
  redirectToAuthorization: (authorizationUrl) => {
    pendingAuthorization = authorizationUrl;
  },
  saveCodeVerifier: (verifier) => save({ verifier }),
  codeVerifier: () => load().verifier ?? "",
};

function cookieOf(response: Response, jar: Map<string, string>) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const at = pair?.indexOf("=") ?? -1;
    if (pair && at > 0) jar.set(pair.slice(0, at), pair.slice(at + 1));
  }
}
const cookieHeader = (jar: Map<string, string>) => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

/** What a person does in the browser: open the authorize URL, sign in, press Allow. Returns the callback URL. */
async function signInAndAllow(authorizationUrl: URL): Promise<string> {
  const email = process.env.MCP_EMAIL;
  const password = process.env.MCP_PASSWORD;
  if (!email || !password) throw new Error("Set MCP_EMAIL and MCP_PASSWORD, or pass --browser.");
  const jar = new Map<string, string>();
  // Sign-in and consent go where the authorization server is (Better Auth's baseURL), like a browser would.
  const origin = authorizationUrl.origin;
  // A browser's top-level navigation, which Better Auth answers with a real redirect rather than JSON.
  const authorize = await fetch(authorizationUrl, {
    redirect: "manual",
    headers: { Accept: "text/html", "Sec-Fetch-Mode": "navigate" },
  });
  const signInPage = new URL(authorize.headers.get("Location") ?? "", origin);
  console.log(`authorize -> ${authorize.status} ${signInPage.pathname}`);
  const oauthQuery = signInPage.search.slice(1);
  const signIn = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ email, password, oauth_query: oauthQuery }),
  });
  cookieOf(signIn, jar);
  const next = (await signIn.json()) as { url?: string };
  console.log(`sign-in -> ${signIn.status} ${next.url?.split("?")[0]}`);
  const consentPage = new URL(next.url ?? "", origin);
  const consent = await fetch(`${origin}/api/auth/oauth2/consent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookieHeader(jar) },
    body: JSON.stringify({ accept: true, oauth_query: consentPage.search.slice(1) }),
  });
  const done = (await consent.json()) as { url?: string };
  console.log(`consent -> ${consent.status} ${done.url?.split("?")[0]}`);
  return done.url ?? "";
}

function waitForCallback(): Promise<URLSearchParams> {
  return new Promise((resolve) => {
    const server = createServer((request, response) => {
      response.end("Straye is connected. You can close this tab.");
      server.close();
      resolve(new URL(request.url ?? "/", redirectUrl).searchParams);
    });
    server.listen(PORT, "127.0.0.1");
  });
}

async function connectClient(name = "mcp-oauth"): Promise<Client> {
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(url, { authProvider: provider }));
  return client;
}

if (command === "connect") {
  writeFileSync(STORE, "{}");
  const transport = new StreamableHTTPClientTransport(url, { authProvider: provider });
  const client = new Client({ name: "claude-code", version: "1.0.0" });
  try {
    await client.connect(transport);
    console.log("connected without signing in (unexpected)");
  } catch (error) {
    if (!(error instanceof UnauthorizedError) || !pendingAuthorization) throw error;
    const authorization = pendingAuthorization as URL;
    console.log(`registered client ${JSON.stringify(load().client?.client_id)}`);
    const params = authorization.searchParams;
    console.log(
      `authorize: scope=${params.get("scope")} resource=${params.get("resource")} pkce=${params.get("code_challenge_method")}`,
    );
    const callback = waitForCallback();
    if (rest.includes("--browser")) console.log(`OPEN ${authorization.href}`);
    else await fetch(await signInAndAllow(authorization));
    const result = await callback;
    await transport.finishAuth(result);
    const tokens = load().tokens;
    console.log(
      `tokens: access ${tokens?.access_token.slice(0, 6)}... refresh ${tokens?.refresh_token?.slice(0, 6)}... expires_in ${tokens?.expires_in} scope "${tokens?.scope}"`,
    );
    const again = await connectClient("claude-code");
    const tools = await again.listTools();
    console.log(`tools/list: ${tools.tools.length} tools`);
    await again.close();
  }
} else if (command === "refresh") {
  const saved = load();
  const before = saved.tokens?.access_token;
  save({ tokens: { ...(saved.tokens as OAuthTokens), access_token: "pc_at_spoiled" } });
  const client = await connectClient();
  const listed = await client.listTools();
  const after = load().tokens?.access_token;
  console.log(
    `refreshed: ${after !== "pc_at_spoiled" && after !== before ? "yes, new access token" : "no"}; tools ${listed.tools.length}`,
  );
  await client.close();
} else {
  const calls = JSON.parse(rest[0]?.startsWith("@") ? readFileSync(rest[0].slice(1), "utf8") : (rest[0] ?? "[]")) as [
    string,
    Record<string, unknown>,
  ][];
  const client = await connectClient(process.env.MCP_CLIENT ?? "claude-code");
  for (const [name, args] of calls) {
    if (name === "__list") {
      const tools = await client.listTools();
      console.log(`### tools/list (${tools.tools.length}) ${tools.tools.map((tool) => tool.name).join(", ")}`);
      continue;
    }
    const result = (await client.callTool({ name, arguments: args })) as {
      content: { type: string; text?: string }[];
      isError?: boolean;
    };
    console.log(`\n### ${name}${result.isError ? " (isError)" : ""}`);
    for (const block of result.content) if (block.type === "text") console.log((block.text ?? "").slice(0, 800));
  }
  await client.close();
}
