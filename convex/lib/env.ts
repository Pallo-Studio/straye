// Deployment env vars, set with `bunx convex env set NAME value`. See ENV.md for what each one powers.

export function siteUrl(): string {
  return (process.env.SITE_URL?.trim() || "https://app.straye.dev").replace(/\/+$/, "");
}

/**
 * The deployed app Worker that holds the EMAIL binding. Separate from SITE_URL on purpose: the dev deployment's
 * SITE_URL is localhost (the browser origin for passkeys), which Convex cloud can't reach.
 */
export function gatewayUrl(): string | null {
  return process.env.GATEWAY_URL?.trim().replace(/\/+$/, "") || null;
}

/**
 * Where email images load from. Mail clients fetch them from the reader's device, so a localhost SITE_URL shows
 * broken images; the deployed Worker serves the same public files, so it wins whenever it is set.
 */
export function assetOrigin(): string {
  return gatewayUrl() ?? siteUrl();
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
