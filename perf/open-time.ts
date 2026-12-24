// Times what someone waits for over a real connection: opening the dashboard, a file never opened in this browser, the
// same file again, and its pages, on a project shaped like a big production one (perfSeed:seedLarge with components).
//
//   bun perf/slow-link.ts 3310:3210 3311:3211 &     (PERF_RTT_MS=150 PERF_MBPS=40)
//   VITE_CONVEX_URL=http://127.0.0.1:3310 VITE_CONVEX_SITE_URL=http://127.0.0.1:3311 bun run build
//   PERF_BASE_URL=http://localhost:5175 bun perf/open-time.ts [label]
//
// Local backends answer in under a millisecond, which hid every round trip. For each step it reports when something of
// the design first showed (`seen`: the file's picture or its layers), when its layers did (`drawn`), how much came down
// the socket, and how long the page was blocked.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { signedIn } from "./agents-session";
import { baseURL, cacheDir } from "./config";

type Shape = { fileId: string; pages: { pageId: string; nodeCount: number; artboardIds: string[] }[] };
const label = process.argv[2] ?? "run";
const file = join(cacheDir, "shape.json");
if (!existsSync(file)) throw new Error(`Seed the project first: convex run perfSeed:seedLarge ... > ${file}`);
const shape = JSON.parse(readFileSync(file, "utf8")) as Shape;
const [first, second, third] = shape.pages as [Shape["pages"][0], Shape["pages"][0], Shape["pages"][0]];

const browser = await chromium.launch({ executablePath: process.env.PERF_CHROME || undefined });
const { context: shared, auth } = await signedIn(browser, { viewport: { width: 1440, height: 900 } });
await shared.close();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState: auth });
await context.addInitScript(() => {
  const w = window as unknown as { __long: number };
  w.__long = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) w.__long += entry.duration;
  }).observe({ type: "longtask", buffered: true });
});
const page = await context.newPage();
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
let bytes = 0;
page.on("websocket", (socket) =>
  socket.on("framereceived", ({ payload }) => {
    bytes += payload.length;
  }),
);

const drawnSelector = (ids: string[]) =>
  ids.map((id) => `[data-node-id="${id}"],[data-board-picture="${id}"]`).join(",");

/** Waits, from `started` (Date.now), for the design to be seen and then drawn. */
async function design(on: Page, started: number, ids: string[]) {
  const when = async (selector: string) => {
    await on.waitForFunction((s) => !!document.querySelector(s), selector, { timeout: 30_000, polling: "raf" });
    return Date.now() - started;
  };
  const drawn = when(drawnSelector(ids));
  const seen = await when(`[data-page-preview],${drawnSelector(ids)}`);
  return { seen, drawn: await drawn };
}

const rows: Record<string, number | string>[] = [];
async function step(name: string, act: () => Promise<Record<string, number>>, settle = 3500) {
  const before = bytes;
  const long = await page.evaluate(() => (window as unknown as { __long?: number }).__long ?? 0);
  const result = await act();
  await page.waitForTimeout(settle);
  const after = await page.evaluate(() => (window as unknown as { __long?: number }).__long ?? 0);
  const row = {
    step: name,
    ...result,
    MB: Math.round((bytes - before) / 1e5) / 10,
    blocked: Math.round(after >= long ? after - long : after),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}

const card = () => page.getByText("Perf production shape", { exact: true }).first();
await step(
  "dashboard, first",
  async () => {
    const started = Date.now();
    await page.goto(`${baseURL}/files`);
    await card().waitFor({ timeout: 60_000 });
    return { seen: Date.now() - started };
  },
  2000,
);
await step(
  "dashboard, again",
  async () => {
    const started = Date.now();
    await page.goto(`${baseURL}/files`);
    await card().waitFor({ timeout: 60_000 });
    return { seen: Date.now() - started };
  },
  1000,
);
await step(
  "open file, first",
  async () => {
    // Straight to the click, as someone who knows where they are going: no hover to warm it.
    const box = await card().boundingBox();
    if (!box) throw new Error("No card.");
    const started = Date.now();
    await page.mouse.click(box.x + 40, box.y + box.height / 2);
    return design(page, started, first.artboardIds);
  },
  9000,
);
await step(
  "open file, again",
  async () => {
    await page.goto(`${baseURL}/files`);
    await card().waitFor();
    const started = Date.now();
    const box = await card().boundingBox();
    if (!box) throw new Error("No card.");
    await page.mouse.click(box.x + 40, box.y + box.height / 2);
    return design(page, started, first.artboardIds);
  },
  5000,
);
await step(
  "reload file",
  async () => {
    const started = Date.now();
    await page.reload();
    return design(page, started, first.artboardIds);
  },
  5000,
);
for (const [name, target] of [
  ["page 2, first", second],
  ["page 3, first", third],
  ["page 1, back", first],
] as const)
  await step(
    name,
    async () => {
      const started = Date.now();
      await page.evaluate(
        (id) => document.querySelector<HTMLElement>(`[data-page="${CSS.escape(id)}"]`)?.click(),
        target.pageId,
      );
      return design(page, started, target.artboardIds);
    },
    1500,
  );
await browser.close();
writeFileSync(join(cacheDir, `open-${label}.json`), JSON.stringify(rows, null, 2));
if (errors.length) console.error(`page errors: ${[...new Set(errors)].join("\n").slice(0, 600)}`);
