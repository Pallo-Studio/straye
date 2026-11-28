// `bun run perf`: the whole perf run from nothing. Starts a local anonymous Convex backend (or reuses one already
// serving this checkout), sets the env it needs, seeds it (scripts/seed-perf.ts), builds the app against it, serves
// dist with `vite preview` on PERF_PORT (5175), runs the Playwright suite (playwright.config.ts), and stops what it
// started. Arguments after `--` go to `playwright test`.
//
// Setup steps retry; the measurements never do (playwright.config.ts). The exit code is Playwright's.

import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { convexRun, localEnv, retry, seedPerf } from "../scripts/seed-perf";
import { baseURL, email, port, root } from "./config";

const started: ChildProcess[] = [];
const log = (message: string) => console.log(`[perf] ${message}`);

function stopAll() {
  for (const child of started.reverse()) {
    if (child.exitCode !== null || !child.pid) continue;
    try {
      // Each was started in its own process group (detached), so this stops what it started too (the backend).
      process.kill(-child.pid, "SIGTERM");
    } catch {}
  }
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    stopAll();
    process.exit(130);
  });

function run(command: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  return new Promise((done, fail) =>
    execFile(
      command,
      args,
      { cwd: root, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 },
      (error, out, err) =>
        error ? fail(new Error(`${command} ${args.join(" ")}: ${err.trim() || error.message}`)) : done(out),
    ),
  );
}

/** Starts a long-running command and resolves once its output matches `ready`. */
function startUntil(name: string, command: string, args: string[], ready: RegExp, timeoutMs: number, env = {}) {
  return new Promise<ChildProcess>((done, fail) => {
    const child = spawn(command, args, {
      cwd: root,
      env: { ...process.env, ...env },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    started.push(child);
    let output = "";
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGTERM");
      } catch {}
      fail(new Error(`${name} wasn't ready after ${timeoutMs / 1000} s:\n${output}`));
    }, timeoutMs);
    const onData = (chunk: Buffer) => {
      const text = chunk.toString();
      output += text;
      if (process.env.PERF_VERBOSE) process.stdout.write(`[${name}] ${text}`);
      // CI forces colour, which puts escape codes inside the words a ready line is matched on.
      if (ready.test(stripVTControlCharacters(output))) {
        clearTimeout(timer);
        done(child);
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`${name} exited (${code}) before it was ready:\n${output}`));
    });
  });
}

async function reachable(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

/** The backend this run started (its process group holds the Node action executor too); null when one was reused. */
let startedBackend: ChildProcess | null = null;

/** CPU time, in clock ticks, used so far by every process in a process group (Linux: /proc/<pid>/stat). */
function groupTicks(group: number): number {
  let ticks = 0;
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      // Fields after the command (which may hold spaces) start at state: pgrp is the 3rd, utime and stime the 12th and 13th.
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (Number(fields[2]) === group) ticks += Number(fields[11]) + Number(fields[12]);
    } catch {}
  }
  return ticks;
}

/**
 * Waits for a backend this run started to go quiet. Seeding a fresh backend leaves work queued behind it (compacting
 * the 5,000-layer page, saving versions, drawing thumbnails), and measuring while it runs times the backend's backlog
 * rather than the app: on a small CI runner queries even ran past their one-second limit. A reused backend has done
 * that work already.
 */
async function settle(): Promise<void> {
  const group = startedBackend?.pid;
  if (!group || process.platform !== "linux") return;
  const startedAt = Date.now();
  const sampleMs = 2_000;
  let quiet = 0;
  let before = groupTicks(group);
  while (quiet < 3 && Date.now() - startedAt < 180_000) {
    await new Promise((done) => setTimeout(done, sampleMs));
    const now = groupTicks(group);
    // Clock ticks are 1/100 s on Linux: cores busy over the sample.
    const busy = (now - before) / 100 / (sampleMs / 1000);
    before = now;
    quiet = busy < 0.15 ? quiet + 1 : 0;
  }
  log(`backend settled after ${Math.round((Date.now() - startedAt) / 1000)} s${quiet < 3 ? " (gave up waiting)" : ""}`);
}

async function backend(): Promise<void> {
  const existing = existsSync(join(root, ".env.local")) ? localEnv().VITE_CONVEX_URL : undefined;
  if (existing && (await reachable(`${existing}/version`))) {
    // Someone's `convex dev` is serving this checkout already, and pushes its functions as they change.
    log(`reusing the Convex backend at ${existing}`);
    return;
  }
  // `convex dev --once` would push and then stop the local backend with it, so the long-running form is kept up for
  // the whole run. Anonymous mode needs no Convex account; the backend binary is cached in ~/.cache/convex.
  await retry("start the Convex backend", async () => {
    log("starting a local anonymous Convex backend (convex dev)");
    startedBackend = await startUntil(
      "convex",
      "bunx",
      ["convex", "dev", "--tail-logs", "disable", "--typecheck", "disable"],
      /Convex functions ready/,
      10 * 60_000,
      { CONVEX_AGENT_MODE: "anonymous" },
    );
  });
  log(`backend up at ${localEnv().VITE_CONVEX_URL}`);
}

/** SITE_URL and the admin allowlist always; secrets only when unset, so a rerun keeps sessions valid. */
async function convexEnv(): Promise<void> {
  const current = await retry("read env", () => run("bunx", ["convex", "env", "list"]));
  const has = (name: string) => new RegExp(`^${name}=`, "m").test(current);
  const wanted: Record<string, string> = { SITE_URL: new URL(baseURL).origin, ADMIN_EMAILS: email };
  for (const name of ["BETTER_AUTH_SECRET", "ROOM_TOKEN_SECRET"])
    if (!has(name)) wanted[name] = randomBytes(32).toString("hex");
  for (const [name, value] of Object.entries(wanted)) {
    if (current.includes(`${name}=${value}\n`)) continue;
    await retry(`set ${name}`, () => run("bunx", ["convex", "env", "set", name, value]));
  }
  log(`convex env: SITE_URL=${wanted.SITE_URL}, ADMIN_EMAILS=${email}, secrets set`);
}

async function main(): Promise<number> {
  const startedAt = Date.now();
  await backend();
  await convexEnv();
  // A no-op that fails loudly if the guard would refuse (a non-local deployment), before anything else runs.
  await convexRun("perfSeedData:memberOf", { email });
  await seedPerf(new URL(baseURL).origin);

  if (!process.env.PERF_SKIP_BUILD) {
    log("building the app (vite build) against the local backend");
    await run("bun", ["run", "build"]);
  }
  await settle();
  if (await reachable(`${baseURL}/`))
    throw new Error(`Something is already serving ${baseURL}; stop it or set PERF_PORT.`);
  await retry("start vite preview", () =>
    startUntil("preview", "bunx", ["vite", "preview", "--port", String(port), "--strictPort"], /Local:/, 60_000),
  );
  log(`serving dist at ${baseURL} (setup took ${Math.round((Date.now() - startedAt) / 1000)} s)`);

  const extra = process.argv.slice(2);
  const code = await new Promise<number>((done) => {
    const child = spawn("bunx", ["playwright", "test", ...extra], { cwd: root, stdio: "inherit" });
    child.on("exit", (exit) => done(exit ?? 1));
  });
  if (existsSync(join(root, "perf-results.json")))
    log(`results: ${JSON.stringify(JSON.parse(readFileSync(join(root, "perf-results.json"), "utf8")).status)}`);
  return code;
}

main()
  .then((code) => {
    stopAll();
    process.exit(code);
  })
  .catch((error) => {
    console.error(`[perf] setup failed: ${(error as Error).message}`);
    stopAll();
    process.exit(2);
  });
