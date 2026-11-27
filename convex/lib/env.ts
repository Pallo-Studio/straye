// Deployment env vars, set with `bunx convex env set NAME value`. See ENV.md for what each one powers.

export function siteUrl(): string {
  return (process.env.SITE_URL?.trim() || "https://app.straye.dev").replace(/\/+$/, "");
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
