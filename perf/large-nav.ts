// Times moving around a large project (perfSeed:seedLarge: pages of dashboard screens, about 190 nested layers in
// each): opening it, panning and zooming at the zooms people work at, hovering, selecting and switching pages. For
// each it reports frame times (rAF), the main thread's busy time (Chrome's own TaskDuration, with its script, style and
// layout parts) and how long input waited.
//
//   PERF_BASE_URL=http://localhost:5175 bun perf/large-nav.ts [label] [canvas|pages]
//
// Needs a local backend and the app (a production build: the dev build times React's checks) on PERF_BASE_URL, and
// `bun scripts/seed-perf.ts` run against it. PERF_LARGE_BOARDS sets the artboards on each page (150,60,60). Results go to
// perf/.cache/large-<label>.json; PERF_PROFILE=<step> also writes that step's CPU profile there,
// PERF_TRACE=<step> prints where the main thread's time went, and PERF_STEPS=<text> runs only the steps naming it.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type CDPSession, chromium, type Page } from "@playwright/test";
import { convexRun } from "../scripts/seed-perf";
import { signedIn } from "./agents-session";
import { baseURL, cacheDir, email } from "./config";
import { quantile, round } from "./measure";

type Large = { fileId: string; pages: { pageId: string; nodeCount: number; artboardIds: string[] }[] };

const label = process.argv[2] ?? "run";
/** What to time: moving around one page (canvas), switching pages (pages), or both. */
const only = process.argv[3];
const profiled = process.env.PERF_PROFILE;
const traced = process.env.PERF_TRACE;
/** Only the canvas steps whose name holds this. */
const match = process.env.PERF_STEPS;
const boards = (process.env.PERF_LARGE_BOARDS ?? "150,60,60").split(",").map(Number);
const seedFile = join(cacheDir, "large.json");

async function seed(): Promise<Large> {
  if (existsSync(seedFile)) return JSON.parse(readFileSync(seedFile, "utf8")) as Large;
  const large = await convexRun<Large>("perfSeed:seedLarge", { email, boards });
  writeFileSync(seedFile, JSON.stringify(large));
  return large;
}

const COUNTERS = ["TaskDuration", "ScriptDuration", "RecalcStyleDuration", "LayoutDuration"] as const;
type Counters = Record<(typeof COUNTERS)[number], number>;

async function counters(cdp: CDPSession): Promise<Counters> {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(
    COUNTERS.map((name) => [name, (metrics.find((metric) => metric.name === name)?.value ?? 0) * 1000]),
  ) as Counters;
}

type Row = Record<string, number | string>;
const rows: Row[] = [];

/** Runs `act` while sampling frames, and adds what it cost to the table. */
async function step(page: Page, cdp: CDPSession, name: string, act: () => Promise<number>): Promise<void> {
  if (match && !name.includes(match)) return;
  if (traced === name)
    await browser.startTracing(page, { categories: ["devtools.timeline", "disabled-by-default-devtools.timeline"] });
  await page.evaluate(() => {
    // A list of its own for each step, so a step's sampler stops when the next one starts.
    const w = window as unknown as { __frames: number[] | null };
    const mine: number[] = [];
    w.__frames = mine;
    let last = performance.now();
    const frame = (now: number) => {
      if (w.__frames !== mine) return;
      mine.push(now - last);
      last = now;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  if (profiled === name) {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.start");
  }
  const before = await counters(cdp);
  const started = Date.now();
  const inputs = await act();
  const took = Date.now() - started;
  const after = await counters(cdp);
  if (profiled === name) {
    const { profile } = await cdp.send("Profiler.stop");
    writeFileSync(join(cacheDir, `large-${label}.cpuprofile`), JSON.stringify(profile));
  }
  if (traced === name) printTrace(await browser.stopTracing());
  const frames = await page.evaluate(() => {
    const w = window as unknown as { __frames: number[] | null };
    const mine = w.__frames ?? [];
    w.__frames = null;
    return mine.slice(1);
  });
  const per = (key: keyof Counters) => round((after[key] - before[key]) / inputs);
  const row: Row = {
    step: name,
    fps: Math.round((frames.length / took) * 1000),
    median: round(quantile(frames, 0.5)),
    p95: round(quantile(frames, 0.95)),
    worst: round(Math.max(...frames)),
    "task/input": per("TaskDuration"),
    "script/input": per("ScriptDuration"),
    "style/input": per("RecalcStyleDuration"),
    "layout/input": per("LayoutDuration"),
    nodes: await page.evaluate(() => document.querySelectorAll("[data-world] *").length),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}

type TraceEvent = {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
  tid: number;
  pid: number;
  args?: { data?: { nodeName?: string } };
};

/** The time spent in each kind of work on the page's main thread, its nested work left out, and the longest tasks. */
function printTrace(buffer: Buffer) {
  const { traceEvents } = JSON.parse(buffer.toString()) as { traceEvents: TraceEvent[] };
  const threads = new Map<string, number>();
  for (const event of traceEvents)
    if (event.name === "FunctionCall") {
      const key = `${event.pid}:${event.tid}`;
      threads.set(key, (threads.get(key) ?? 0) + 1);
    }
  const main = [...threads].sort((a, b) => b[1] - a[1])[0]?.[0];
  const events = traceEvents
    .filter((event) => event.ph === "X" && event.dur && `${event.pid}:${event.tid}` === main)
    .sort((a, b) => a.ts - b.ts || (b.dur as number) - (a.dur as number));
  const self = new Map<string, { ms: number; count: number; worst: number }>();
  const open: { end: number; name: string }[] = [];
  for (const event of events) {
    const dur = event.dur as number;
    while (open.length && (open[open.length - 1] as { end: number }).end <= event.ts) open.pop();
    const parent = open[open.length - 1];
    if (parent) (self.get(parent.name) as { ms: number }).ms -= dur / 1000;
    const entry = self.get(event.name) ?? { ms: 0, count: 0, worst: 0 };
    entry.ms += dur / 1000;
    entry.count++;
    entry.worst = Math.max(entry.worst, dur / 1000);
    self.set(event.name, entry);
    open.push({ end: event.ts + dur, name: event.name });
  }
  const painted = new Map<string, number>();
  for (const { name, args } of events) {
    if (name !== "Paint") continue;
    const node = (args?.data?.nodeName ?? "?").slice(0, 60);
    painted.set(node, (painted.get(node) ?? 0) + 1);
  }
  const most = [...painted].sort((a, b) => b[1] - a[1]).slice(0, 5);
  console.log(`  painted: ${most.map(([node, count]) => `${count} ${node}`).join("; ")}`);
  for (const [name, { ms, count, worst }] of [...self].sort((a, b) => b[1].ms - a[1].ms).slice(0, 12))
    console.log(`  ${name.padEnd(28)} ${round(ms)} ms self in ${count}, longest ${round(worst)} ms`);
}

/** Wheel events on the clock, a new one every frame whether or not the page keeps up, as a trackpad sends them. */
async function wheel(page: Page, count: number, delta: (i: number) => { x: number; y: number }, zoom = false) {
  if (zoom) await page.keyboard.down("Control");
  const started = Date.now();
  const sent: Promise<void>[] = [];
  for (let i = 0; i < count; i++) {
    const wait = started + i * 16 - Date.now();
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    const { x, y } = delta(i);
    sent.push(page.mouse.wheel(x, y));
  }
  await Promise.all(sent);
  if (zoom) await page.keyboard.up("Control");
  // What the gesture set off once it ended (redrawing sharp, mounting) counts too.
  await page.waitForTimeout(400);
  return count;
}

const zoomNow = (page: Page) =>
  page.evaluate(() => {
    const world = document.querySelector<HTMLElement>("[data-world]");
    return world ? new DOMMatrix(getComputedStyle(world).transform).a : 0;
  });

/** Zooms with the wheel until the canvas is within 5% of `target`. */
async function zoomTo(page: Page, target: number) {
  for (let i = 0; i < 40; i++) {
    const ratio = target / (await zoomNow(page));
    if (Math.abs(ratio - 1) < 0.05) break;
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, Math.max(-60, Math.min(60, -Math.log(ratio) * 100)));
    await page.keyboard.up("Control");
    await page.waitForTimeout(30);
  }
  await page.waitForTimeout(700);
}

const large = await seed();
const browser = await chromium.launch({ executablePath: process.env.PERF_CHROME || undefined });
const { context } = await signedIn(browser, { viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
const cdp = await context.newCDPSession(page);
await cdp.send("Performance.enable");

const shown = (ids: string[]) =>
  page.waitForFunction(
    (selector) => !!document.querySelector(selector),
    ids.map((id) => `[data-node-id="${id}"],[data-board-picture="${id}"],[data-board-placeholder="${id}"]`).join(","),
    { timeout: 60_000, polling: "raf" },
  );

const file = `${baseURL}/file/${large.fileId}`;
const [first, second, third] = large.pages;
if (!first || !second || !third) throw new Error("The large project needs three pages.");
console.log(`pages: ${large.pages.map((p) => `${p.artboardIds.length} artboards, ${p.nodeCount} layers`).join("; ")}`);

for (const name of ["open first", "open again"]) {
  const started = Date.now();
  await page.goto(file);
  await shown(first.artboardIds);
  rows.push({ step: name, ms: Date.now() - started });
  console.log(JSON.stringify(rows.at(-1)));
  await page.waitForTimeout(1500);
}

const canvas = await page.locator("[data-canvas]").boundingBox();
if (!canvas) throw new Error("No canvas.");
const centre = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };

if (only !== "pages") {
  await page.mouse.move(centre.x, centre.y);

  // Whole turns, so a pan ends where it started and never leaves the artboards.
  const swing = (i: number) => ({
    x: Math.sin((i / 30) * 2 * Math.PI) * 60,
    y: Math.cos((i / 45) * 2 * Math.PI) * 30,
  });
  await step(page, cdp, "pan fitted", () => wheel(page, 90, swing));
  await step(page, cdp, "zoom in and out", () => wheel(page, 120, (i) => ({ x: 0, y: i < 60 ? -7 : 7 }), true));
  for (const zoom of [0.3, 0.6, 1]) {
    await zoomTo(page, zoom);
    await step(page, cdp, `pan ${zoom * 100}%`, () => wheel(page, 90, swing));
    await step(page, cdp, `travel ${zoom * 100}%`, () =>
      wheel(page, 120, (i) => (i < 60 ? { x: 90, y: 20 } : { x: -90, y: -20 })),
    );
  }
  await step(page, cdp, "hover", async () => {
    for (let i = 0; i < 90; i++)
      await page.mouse.move(centre.x + Math.sin(i / 9) * 350, centre.y + Math.cos(i / 7) * 250);
    return 90;
  });
  await step(page, cdp, "select", async () => {
    for (let i = 0; i < 12; i++) {
      await page.mouse.click(centre.x + Math.sin(i) * 300, centre.y + Math.cos(i * 2) * 200);
      await page.waitForTimeout(60);
    }
    return 12;
  });
  await page.keyboard.press("Escape");
}

if (only !== "canvas") {
  const switches: number[] = [];
  for (const target of [second, third, first, second, third, first]) {
    const ms = await page.evaluate(
      ({ pageId, selector }) =>
        new Promise<number>((done) => {
          const row = document.querySelector<HTMLElement>(`[data-page="${CSS.escape(pageId)}"]`);
          if (!row) throw new Error("No page row.");
          const started = performance.now();
          row.click();
          const frame = () => {
            if (document.querySelector(selector)) requestAnimationFrame((now) => done(now - started));
            else requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        }),
      {
        pageId: target.pageId,
        selector: target.artboardIds
          .map((id) => `[data-node-id="${id}"],[data-board-picture="${id}"],[data-board-placeholder="${id}"]`)
          .join(","),
      },
    );
    switches.push(Math.round(ms));
    console.log(`switch ${Math.round(ms)} ms`);
    await page.waitForTimeout(700);
  }
  rows.push({ step: "page switch", ms: Math.round(quantile(switches, 0.5)), worst: Math.max(...switches) });
  console.log(JSON.stringify({ step: "page switch", runs: switches }));
}

if (process.env.PERF_SHOT) await page.screenshot({ path: process.env.PERF_SHOT });
await browser.close();
writeFileSync(join(cacheDir, `large-${label}.json`), JSON.stringify(rows, null, 2));
if (errors.length) console.error(`page errors: ${[...new Set(errors)].join("\n")}`);
