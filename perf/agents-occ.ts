// Counts write conflicts on the agents' working indicators: N simulated agents call the real docOpsData:working
// mutation the way agents call tools (one call every few hundred milliseconds, now and then two at once, and a release
// now and then), for longer than the indicator lasts so the expiry jobs run while they work. Reads the local
// backend's OCC counters (its /metrics) before and after, with an idle window of the same length first as the
// baseline for the backend's own background work.
//
//   bun perf/agents-occ.ts [agents=12] [seconds=90]
//
// Needs a local backend (`bunx convex dev`) and `bun scripts/seed-perf.ts` run against it.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { readSeed, root } from "./config";

const agents = Number(process.argv[2] ?? 12);
const seconds = Number(process.argv[3] ?? 90);
const { fileId, pageId } = readSeed().layers;
const backend = JSON.parse(readFileSync(join(root, ".convex/local/default/config.json"), "utf8")) as {
  adminKey: string;
  ports: { cloud: number };
};
const base = `http://127.0.0.1:${backend.ports.cloud}`;
const convex = new ConvexHttpClient(base);
(convex as unknown as { setAdminAuth(key: string): void }).setAdminAuth(backend.adminKey);
const working = makeFunctionReference<"mutation">("docOpsData:working");

/** The backend's OCC counters. */
async function counters() {
  const text = await (await fetch(`${base}/metrics`)).text();
  const read = (pattern: RegExp) => Number(text.match(pattern)?.[1] ?? 0);
  return {
    occErrors: read(/^convex_local_backend_errors_reported_total\{type="occ"\} (\S+)/m),
    occRetries: read(/^convex_local_backend_occ_retries_total_sum (\S+)/m),
    scheduledOcc: read(/^convex_local_backend_scheduled_job_result_total\{status="occ"\} (\S+)/m),
    udfRuns: read(/^convex_local_backend_run_udf_total(?:\{[^}]*\})? (\S+)/m),
  };
}
const diff = (a: Awaited<ReturnType<typeof counters>>, b: typeof a) =>
  Object.fromEntries(Object.entries(b).map(([key, value]) => [key, value - a[key as keyof typeof a]]));
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const artboards = Array.from({ length: 20 }, (_, i) => `perf-board-${i}`);

const idleStart = await counters();
await sleep((seconds + 45) * 1000);
const idle = diff(idleStart, await counters());

let calls = 0;
let failures = 0;
const call = (i: number, args: Record<string, unknown>) =>
  convex
    .mutation(working, { fileId, agent: { keyId: `occ-agent-${i}`, name: "Straye" }, pageId, ...args })
    .then(() => calls++)
    .catch(() => failures++);
const start = await counters();
const until = Date.now() + seconds * 1000;
await Promise.all(
  Array.from({ length: agents }, async (_, i) => {
    let n = 0;
    while (Date.now() < until) {
      const board = artboards[(i + Math.floor(n / 10)) % artboards.length] as string;
      n++;
      if (n % 25 === 0) await call(i, { touched: [], release: [board] });
      else if (Math.random() < 0.2)
        // Two tool calls at once, as agents send them.
        await Promise.all([call(i, { touched: [board] }), call(i, { touched: [board] })]);
      else await call(i, { touched: [board] });
      await sleep(200 + Math.random() * 400);
    }
  }),
);
// The last indicators run out while nothing else happens.
await sleep(45_000);
const busy = diff(start, await counters());
await Promise.all(Array.from({ length: agents }, (_, i) => call(i, { pageId: null, touched: [], release: "all" })));
console.log(JSON.stringify({ agents, seconds, calls, failures, idle, busy }));
