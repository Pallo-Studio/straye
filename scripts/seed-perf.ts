// Seeds the local Convex deployment for the perf suite (perf/): the admin account through the setup invite, ~30
// dashboard files with thumbnails, a file with a few artboards and a file with 5,000 layers, then writes what it made
// to perf/.cache/seed.json for the tests. Safe to run again: everything is found by name and reused.
//
//   bun scripts/seed-perf.ts
//
// The seeding itself is internal Convex functions (convex/perfSeed.ts) run with `bunx convex run`, which only works
// with the deployment's admin key, and they refuse anything but a local deployment. Nothing public is added.

import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cacheDir, email, password, root, type Seed, seedFile } from "../perf/config";

const dashboardFiles = Number(process.env.PERF_DASHBOARD_FILES ?? 30);
const layers = Number(process.env.PERF_LAYERS ?? 5000);

/** The deployment's URLs, as `bunx convex dev` wrote them to .env.local. */
export function localEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of readFileSync(join(root, ".env.local"), "utf8").split("\n")) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match?.[1]) env[match[1]] = (match[2] ?? "").replace(/^"(.*)"$/, "$1");
  }
  return env;
}

/** `bunx convex run`, answering the function's JSON result. */
export async function convexRun<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const out = await new Promise<string>((done, fail) =>
    execFile(
      "bunx",
      ["convex", "run", fn, JSON.stringify(args)],
      { cwd: root, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) =>
        error ? fail(new Error(`convex run ${fn} failed: ${stderr.trim() || error.message}`)) : done(stdout),
    ),
  );
  // A function answering null prints nothing.
  return (out.trim() ? JSON.parse(out) : null) as T;
}

/** Retries a setup step (never a measurement) a few times, for a backend still settling after its first push. */
export async function retry<T>(what: string, step: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await step();
    } catch (error) {
      if (attempt >= attempts) throw error;
      console.warn(`[perf] ${what} failed (attempt ${attempt}/${attempts}), retrying: ${(error as Error).message}`);
      await new Promise((done) => setTimeout(done, 2000 * attempt));
    }
  }
}

/** The admin: a setup invite for the address, spent by signing up through Better Auth as the join page does. */
async function ensureAdmin(siteUrl: string, appOrigin: string): Promise<void> {
  const token = await retry("setup invite", () => convexRun<string | null>("perfSeed:setupInvite", { email }));
  if (!token) {
    console.log(`[perf] ${email} is already on the team`);
    return;
  }
  const response = await fetch(`${siteUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: appOrigin },
    body: JSON.stringify({ email, password, name: "Perf Admin", inviteToken: token }),
  });
  if (!response.ok) throw new Error(`Sign-up answered ${response.status}: ${await response.text()}`);
  console.log(`[perf] signed up ${email} through the setup invite`);
}

export async function seedPerf(appOrigin: string): Promise<Seed> {
  const env = localEnv();
  const siteUrl = env.VITE_CONVEX_SITE_URL;
  if (!siteUrl) throw new Error("No VITE_CONVEX_SITE_URL in .env.local: start the backend with `bunx convex dev`.");
  await ensureAdmin(siteUrl, appOrigin);
  const started = Date.now();
  const seed = await retry("seed", () => convexRun<Seed>("perfSeed:seed", { email, dashboardFiles, layers }));
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(seedFile, `${JSON.stringify(seed, null, 2)}\n`);
  console.log(
    `[perf] seeded in ${Date.now() - started} ms: ${seed.dashboard.length} dashboard files, ` +
      `${seed.artboards.artboardIds.length} artboards, ${seed.layers.nodeCount} layers -> ${seedFile}`,
  );
  return seed;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { baseURL } = await import("../perf/config");
  await seedPerf(new URL(baseURL).origin);
}
