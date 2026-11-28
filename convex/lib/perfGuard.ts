import { isLocalSite } from "./env";

// The perf suite's seeding (convex/perfSeed.ts, convex/perfSeedData.ts) writes accounts and files straight into the
// database. It is internal only (no public endpoint), and on top of that refuses to run anywhere but a local
// backend: the deployment itself must be on localhost (CONVEX_CLOUD_URL, set by Convex) and so must the app
// (SITE_URL). A cloud dev or prod deployment never has both, so an admin key pointed at the wrong place does nothing.

export function isLocalDeployment(cloudUrl = process.env.CONVEX_CLOUD_URL ?? ""): boolean {
  try {
    const { protocol, hostname } = new URL(cloudUrl);
    return protocol === "http:" && (hostname === "127.0.0.1" || hostname === "localhost");
  } catch {
    return false;
  }
}

export function assertPerfSeedAllowed(): void {
  if (!isLocalDeployment() || !isLocalSite())
    throw new Error("Perf seeding only runs on a local deployment (localhost CONVEX_CLOUD_URL and SITE_URL).");
}
