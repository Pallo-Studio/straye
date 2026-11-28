// Deployment env vars, set with `bunx convex env set NAME value`. See ENV.md for what each one powers.

export function siteUrl(): string {
  return (process.env.SITE_URL?.trim() || "https://app.straye.dev").replace(/\/+$/, "");
}

/**
 * Where Better Auth runs: this deployment's own HTTP actions (`/api/auth/*` on its .convex.site URL or a custom
 * domain such as https://api.straye.dev), which Convex sets as CONVEX_SITE_URL. Undefined only where Convex runs
 * code without it (the component's schema pass); Better Auth then falls back to the request's URL.
 */
export function authBaseUrl(): string | undefined {
  return process.env.CONVEX_SITE_URL?.trim().replace(/\/+$/, "") || undefined;
}

/**
 * The passkey relying party ID: PASSKEY_RP_ID when set (a registrable domain SITE_URL's hostname belongs to, such
 * as straye.dev for app.straye.dev), else SITE_URL's hostname. Changing it orphans every passkey made under the old.
 */
export function passkeyRpId(site = siteUrl()): string {
  return process.env.PASSKEY_RP_ID?.trim() || new URL(site).hostname;
}

/**
 * Where email images load from (public/email/ on the app). Mail clients fetch them from the reader's device, so on a
 * localhost SITE_URL they show broken, which dev accepts.
 */
export function assetOrigin(): string {
  return siteUrl();
}

export function isLocalSite(site = siteUrl()): boolean {
  const { protocol, hostname } = new URL(site);
  return protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1");
}

// The admin allowlist lives in one env var so bootstrap access can change without a deploy:
//   bunx convex env set ADMIN_EMAILS "tamsin@straye.dev,soren@straye.dev"
export function adminEmails(): Set<string> {
  return new Set(
    (process.env.ADMIN_EMAILS ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isAllowlisted(email: string | null | undefined): boolean {
  return !!email && adminEmails().has(email.trim().toLowerCase());
}

/**
 * Whether anyone may make an account (SIGNUP unset or "open"), or only people with an invite (SIGNUP=invite, for a
 * private self-hosted deployment). Invited sign-ups work either way.
 */
export function openSignUp(): boolean {
  return (process.env.SIGNUP?.trim().toLowerCase() || "open") !== "invite";
}
