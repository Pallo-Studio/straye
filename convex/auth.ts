import { oauthProvider } from "@better-auth/oauth-provider";
import { passkey } from "@better-auth/passkey";
import { createClient, type GenericCtx } from "@convex-dev/better-auth";
import { convex, crossDomain } from "@convex-dev/better-auth/plugins";
import { APIError, createAuthMiddleware, sendVerificationEmailFn } from "better-auth/api";
import { type BetterAuthOptions, betterAuth } from "better-auth/minimal";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { query } from "./_generated/server";
import authConfig from "./auth.config";
import authSchema from "./betterAuth/schema";
import { resetPasswordEmail } from "./emails/resetPassword";
import { verifyEmailEmail } from "./emails/verifyEmail";
import { controllerFor, getAccess, pausedFor, teamKind } from "./lib/access";
import { deliverLink } from "./lib/delivery";
import { authBaseUrl, isLocalSite, openSignUp, passkeyRpId, siteUrl } from "./lib/env";
import { abilities } from "./lib/features";
import {
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKEN_TTL_SECONDS,
  OAUTH_SCOPES,
  REFRESH_TOKEN_PREFIX,
  REFRESH_TOKEN_TTL_SECONDS,
  storedTokenHash,
} from "./lib/oauth";
import { nameFromEmail, normalizeEmail } from "./lib/text";
import { role, teamKind as teamKindValidator } from "./schema";

export const authComponent = createClient<DataModel, typeof authSchema>(components.betterAuth, {
  local: { schema: authSchema },
});

export const MIN_PASSWORD = 8;

const LOCAL_DEV_PORTS = [5174, 5175, 5176, 5177, 5178, 5179];

/** Which auth endpoints are limited, and by what (lib/limits.ts). */
const LIMITED: Record<string, "signUp" | "signIn" | "emailLink"> = {
  "/sign-up/email": "signUp",
  "/sign-in/email": "signIn",
  "/request-password-reset": "emailLink",
  "/send-verification-email": "emailLink",
};

/**
 * Spends one attempt from the endpoint's limit: sign-ups by client address, the others by the address typed. A 429
 * when it is used up. Only where the context can write (the HTTP routes); anything else isn't a browser request.
 */
async function limitAuth(
  ctx: GenericCtx<DataModel>,
  endpoint: { path?: string; body?: unknown; headers?: Headers; request?: Request },
) {
  const kind = endpoint.path ? LIMITED[endpoint.path] : undefined;
  if (!kind || !("runMutation" in ctx)) return;
  const headers = endpoint.headers ?? endpoint.request?.headers;
  const body = (endpoint.body ?? {}) as { email?: unknown };
  const key =
    kind === "signUp"
      ? (headers?.get("cf-connecting-ip") ?? headers?.get("x-forwarded-for")?.split(",")[0] ?? "").trim()
      : typeof body.email === "string"
        ? normalizeEmail(body.email)
        : "";
  if (kind !== "signUp" && !key) return;
  try {
    await ctx.runMutation(internal.limits.authAttempt, { kind, key });
  } catch (error) {
    const data = (error as { data?: { code?: string; message?: string } }).data;
    if (data?.code === "rate_limited") throw new APIError("TOO_MANY_REQUESTS", { message: data.message });
    throw error;
  }
}

/** How long a link in the confirm-your-email message works. */
const VERIFY_EMAIL_TTL_SECONDS = 24 * 60 * 60;

const inviteRequired = () =>
  new APIError("FORBIDDEN", {
    code: "INVITE_REQUIRED",
    message: "Straye is invite only. Open the link from your invite email.",
  });

/**
 * The component's adapter, with one fix for the OAuth provider. It claims a refresh token exactly once with an
 * update filtered on `revoked eq null`, and creates the row without a `revoked` field at all. SQL reads a missing
 * column as NULL, but the Convex adapter compares the field as `undefined`, which never equals null, so every
 * refresh failed with "invalid refresh token". Writing the null explicitly on create makes the filter match.
 */
function oauthSafeAdapter(ctx: GenericCtx<DataModel>): ReturnType<typeof authComponent.adapter> {
  const factory = authComponent.adapter(ctx);
  return (options) => {
    const adapter = factory(options);
    const create: typeof adapter.create = (args) =>
      adapter.create(
        args.model === "oauthRefreshToken"
          ? { ...args, data: { revoked: null, ...args.data } as typeof args.data }
          : args,
      );
    return { ...adapter, create };
  };
}

// Kept free of required env access: the component also calls this, only to learn the schema and plugin shape.
//
// Better Auth runs on the Convex site (CONVEX_SITE_URL, e.g. https://api.straye.dev) and the app is a static page on
// SITE_URL (https://app.straye.dev): two origins. The cross-domain plugin bridges them. The browser keeps Better
// Auth's cookies itself (localStorage, crossDomainClient in src/lib/auth-client.ts) and sends them in a
// Better-Auth-Cookie header, which the plugin turns back into a Cookie header here; answers carry
// Set-Better-Auth-Cookie instead of Set-Cookie. http.ts registers the routes with CORS for the trusted origins.
export const createAuthOptions = (ctx: GenericCtx<DataModel>) => {
  const site = siteUrl();
  return {
    baseURL: authBaseUrl(),
    // SITE_URL, plus (local only) the ports parallel checkouts run their dev servers on against the one dev
    // deployment. Password sign-in works on all of them; passkeys stay bound to SITE_URL's exact origin.
    // EXTRA_TRUSTED_ORIGINS (comma separated, set on the dev deployment only) adds a staging app (ENV.md). These
    // are also the origins CORS lets call /api/auth/* from a browser.
    trustedOrigins: [
      site,
      ...(isLocalSite(site) ? LOCAL_DEV_PORTS.map((port) => `http://localhost:${port}`) : []),
      ...(process.env.EXTRA_TRUSTED_ORIGINS ?? "")
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean),
    ],
    secret: process.env.BETTER_AUTH_SECRET,
    database: oauthSafeAdapter(ctx),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD,
      // Sign-in works before the address is confirmed, so an invite link (which proved the address already) signs
      // straight in. An account made without one has no workspace access until it confirms (lib/access.ts
      // getAccess), and the app shows a check-your-email screen meanwhile.
      requireEmailVerification: false,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      // The link opens the app's own page with the token rather than Better Auth's redirect on the Convex site.
      // resetPassword refuses a spent or expired token, and the page says so.
      sendResetPassword: async ({ user, token }) => {
        const url = `${site}/reset-password?token=${encodeURIComponent(token)}`;
        await deliverLink(ctx, "password reset", { to: user.email, ...resetPasswordEmail({ url }) }, url);
      },
    },
    emailVerification: {
      // Sent by the sign-up hook below, only to accounts made without an invite.
      sendOnSignUp: false,
      autoSignInAfterVerification: true,
      expiresIn: VERIFY_EMAIL_TTL_SECONDS,
      // The link opens the app's own page with the token (like a password reset), which confirms it from there.
      sendVerificationEmail: async ({ user, token }) => {
        const url = `${site}/verify-email?token=${encodeURIComponent(token)}`;
        await deliverLink(ctx, "email confirmation", { to: user.email, ...verifyEmailEmail({ url }) }, url);
      },
    },
    hooks: {
      // A sign-up that carries an invite token must carry a live one for this exact address, so knowing someone's
      // email is not enough to claim their seat before they do. Without a token, anyone may sign up when sign-up
      // is open (SIGNUP, lib/env.ts); the account gets its own workspace and confirms its address by email.
      before: createAuthMiddleware(async (endpoint) => {
        await limitAuth(ctx, endpoint);
        if (endpoint.path !== "/sign-up/email") return;
        const body = (endpoint.body ?? {}) as { email?: unknown; inviteToken?: unknown };
        const email = typeof body.email === "string" ? normalizeEmail(body.email) : "";
        const token = typeof body.inviteToken === "string" ? body.inviteToken : "";
        if (!email) throw inviteRequired();
        if (!token) {
          if (!openSignUp()) throw inviteRequired();
          return;
        }
        const allowed = await ctx.runQuery(internal.invites.signUpAllowed, { email, token });
        if (!allowed) throw inviteRequired();
      }),
      after: createAuthMiddleware(async (endpoint) => {
        if (endpoint.path !== "/sign-up/email") return;
        const user = endpoint.context.newSession?.user;
        if (user && !user.emailVerified) await sendVerificationEmailFn(endpoint, user);
      }),
    },
    databaseHooks: {
      user: {
        create: {
          // Backstop for any path that creates a user. An address is confirmed only by a live invite token for it
          // (the link went to that inbox); anything else starts unconfirmed, and needs open sign-up.
          before: async (user, endpoint) => {
            const email = normalizeEmail(user.email);
            const body = (endpoint?.body ?? {}) as { inviteToken?: unknown };
            const token = typeof body.inviteToken === "string" ? body.inviteToken : "";
            const invited = token ? await ctx.runQuery(internal.invites.signUpAllowed, { email, token }) : false;
            if (!invited && !openSignUp()) return false;
            const name = user.name.trim() || nameFromEmail(email);
            return { data: { ...user, email, name, emailVerified: invited } };
          },
          // Invited: joins the teams its invites were for, with a Scratchpad. Otherwise: its own workspace. Invites
          // for an address that hasn't been confirmed wait until it is, so typing someone's email can't spend them.
          after: async (user) => {
            if (!("runMutation" in ctx)) return;
            const args = { userId: user.id, email: normalizeEmail(user.email), name: user.name };
            if (user.emailVerified) await ctx.runMutation(internal.onboarding.acceptInvite, args);
            else await ctx.runMutation(internal.onboarding.createPersonalWorkspace, args);
          },
        },
      },
    },
    plugins: [
      // The ceremony runs on SITE_URL's page, so that is the origin. The RP ID may be the registrable domain covering
      // the app and the Convex site (PASSKEY_RP_ID, production: straye.dev); unset, it is SITE_URL's hostname.
      passkey({ rpID: passkeyRpId(site), rpName: "Straye", origin: site }),
      convex({ authConfig }),
      // "Sign in with your Straye account" for MCP clients (Claude Code, Claude Desktop): an OAuth 2.1 server with
      // dynamic client registration and PKCE. Its endpoints live under <CONVEX_SITE_URL>/api/auth/oauth2/*, which is
      // also its issuer; http.ts serves the authorization server metadata at the site's root as well. Sign-in and
      // consent are pages of the app on SITE_URL, so they are given as absolute URLs. See ENV.md.
      oauthProvider({
        loginPage: `${site}/sign-in`,
        consentPage: `${site}/oauth/consent`,
        scopes: [...OAUTH_SCOPES],
        clientRegistrationDefaultScopes: [...OAUTH_SCOPES],
        grantTypes: ["authorization_code", "refresh_token"],
        // MCP clients register themselves (RFC 7591) before anyone signs in, as the MCP spec expects.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // The MCP endpoint is the one resource tokens are for (RFC 8707 `resource`).
        validAudiences: [`${site}/mcp`, `${process.env.CONVEX_SITE_URL}/mcp`],
        // Opaque tokens, checked in the database on every MCP call, so revoking a connection or removing the
        // person stops the agent at its next call. The Convex plugin's JWT is for the browser session only.
        disableJwtPlugin: true,
        storeTokens: { hash: storedTokenHash },
        prefix: { opaqueAccessToken: ACCESS_TOKEN_PREFIX, refreshToken: REFRESH_TOKEN_PREFIX },
        accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
        refreshTokenExpiresIn: REFRESH_TOKEN_TTL_SECONDS,
        // A grant belongs to the team the person is on when they approve it, recorded as the consent's
        // referenceId and carried by every token. Someone on no team can't connect an agent at all.
        postLogin: {
          page: `${site}/oauth/consent`,
          shouldRedirect: () => false,
          consentReferenceId: async ({ user }) => {
            const found = await ctx.runQuery(internal.agentGrants.teamOf, { userId: user.id });
            if ("refused" in found)
              throw new APIError("FORBIDDEN", { error: "access_denied", error_description: found.refused });
            return found.teamId;
          },
        },
        silenceWarnings: { oauthAuthServerConfig: true },
      }),
      // Last, so its after hook sees every cookie the plugins above set (the convex plugin's Convex token included) and
      // moves them all from Set-Cookie to Set-Better-Auth-Cookie.
      crossDomain({ siteUrl: site }),
    ],
  } satisfies BetterAuthOptions;
};

export const createAuth = (ctx: GenericCtx<DataModel>) => betterAuth(createAuthOptions(ctx));

/**
 * The signed-in person and the workspace they're working in, or null when signed out. `team` is null for an
 * account on no workspace at all (removed, or the team was deleted): the app shows a "no access" screen for it.
 * `team.paused` means the workspace is paused for them: the app shows the paused screen instead of the dashboard.
 * `controller` is their standing as a controller admin, whichever workspace they're in.
 */
export const me = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      userId: v.string(),
      name: v.string(),
      email: v.string(),
      /** Whether the address is confirmed: until it is, the app shows the check-your-email screen. */
      verified: v.boolean(),
      team: v.union(
        v.null(),
        v.object({
          id: v.id("teams"),
          name: v.string(),
          role,
          kind: teamKindValidator,
          pinned: v.boolean(),
          paused: v.boolean(),
          /** What the app offers this person here, after the controller's settings (lib/features.ts). */
          can: v.object({ agents: v.boolean(), fontUploads: v.boolean(), clientWorkspaces: v.boolean() }),
        }),
      ),
      controller: v.boolean(),
    }),
  ),
  handler: async (ctx) => {
    const user = await authComponent.safeGetAuthUser(ctx);
    if (!user) return null;
    const access = await getAccess(ctx);
    return {
      userId: user._id,
      name: user.name || nameFromEmail(user.email),
      email: user.email,
      verified: user.emailVerified,
      team: access
        ? {
            id: access.team._id,
            name: access.team.name,
            role: access.member.role,
            kind: teamKind(access.team),
            pinned: access.member.pinned === true,
            paused: pausedFor(access),
            can: abilities(access.team, access.member),
          }
        : null,
      controller: (await controllerFor(ctx, user._id)) !== null,
    };
  },
});
