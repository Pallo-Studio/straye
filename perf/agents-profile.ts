// Profiles the editor while agents are working on the page: N simulated agents (the real docOpsData:working mutation,
// called with the local deployment's admin key) each working on an artboard of the 5,000-layer perf page, one other
// person's cursor moving over the canvas, and the camera panned and zoomed at 7.4 % the way a trackpad does. Prints
// frame times, long tasks and how often the presence and working-tag components rendered, per agent count.
//
//   PERF_BASE_URL=http://localhost:5174 bun perf/agents-profile.ts [1,4,12,30]
//
// Needs a local backend (`bunx convex dev`), the app on PERF_BASE_URL and `bun scripts/seed-perf.ts` run against it.
// The React counts come from a stub of the devtools hook, so they work on the dev build and on a production one.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { baseURL, email, password, readSeed, root } from "./config";

const counts = (process.argv[2] ?? "0,1,4,12,30").split(",").map(Number);
const ZOOM = 0.074;
const PAN_MS = 3000;
const ZOOM_MS = 2000;
const IDLE_MS = 2000;

const seed = readSeed();
const file = seed.layers;
const backend = JSON.parse(readFileSync(join(root, ".convex/local/default/config.json"), "utf8")) as {
  adminKey: string;
  ports: { cloud: number };
};
const convex = new ConvexHttpClient(`http://127.0.0.1:${backend.ports.cloud}`);
(convex as unknown as { setAdminAuth(key: string): void }).setAdminAuth(backend.adminKey);
const working = makeFunctionReference<"mutation">("docOpsData:working");

const agent = (i: number) => ({ keyId: `perf-agent-${i}`, name: "Straye" });
async function touch(n: number, artboards: string[]) {
  await Promise.all(
    Array.from({ length: n }, (_, i) =>
      convex.mutation(working, {
        fileId: file.fileId,
        agent: agent(i),
        pageId: file.pageId,
        touched: [artboards[i % artboards.length] as string],
      }),
    ),
  );
}
async function releaseAll(upTo: number) {
  await Promise.all(
    Array.from({ length: upTo }, (_, i) =>
      convex.mutation(working, { fileId: file.fileId, agent: agent(i), pageId: null, touched: [], release: "all" }),
    ),
  );
}

/** Counts React renders by component: a stand-in for the devtools hook, walking only the subtrees a commit touched. */
function installRenderCounter() {
  const counts = new Map<string, number>();
  let commits = 0;
  const w = window as unknown as Record<string, unknown>;
  const nameOf = (fiber: { type?: unknown }) => {
    let type = fiber.type as { name?: string; displayName?: string; type?: unknown; render?: unknown } | undefined;
    if (type && typeof type === "object") type = (type.type ?? type.render) as typeof type;
    return (type && (type.displayName || type.name)) || "?";
  };
  type Fiber = { tag: number; flags: number; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null };
  const walk = (fiber: Fiber | null) => {
    for (let f = fiber; f; f = f.sibling) {
      // Function, forwardRef, memo and simple memo components that ran this commit (PerformedWork).
      if ((f.tag === 0 || f.tag === 11 || f.tag === 14 || f.tag === 15 || f.tag === 1) && f.flags & 1) {
        const name = nameOf(f as never);
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
      // A subtree the commit didn't reach keeps the same child fiber as before.
      if (f.alternate && f.child === f.alternate.child) continue;
      walk(f.child);
    }
  };
  w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    renderers: new Map(),
    supportsFiber: true,
    isDisabled: false,
    inject(renderer: unknown) {
      const id = (this as { renderers: Map<number, unknown> }).renderers.size + 1;
      (this as { renderers: Map<number, unknown> }).renderers.set(id, renderer);
      return id;
    },
    checkDCE() {},
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id: number, root: { current: Fiber }) {
      commits++;
      walk(root.current.child);
    },
  };
  w.__renders = {
    reset() {
      counts.clear();
      commits = 0;
    },
    read: () => ({ commits, counts: Object.fromEntries(counts) }),
  };
}

/** Frames, long tasks and long animation frames from now until read. */
function startRecording() {
  const w = window as unknown as Record<string, unknown>;
  const frames: number[] = [];
  const longTasks: number[] = [];
  let last = performance.now();
  let running = true;
  let covered = 0;
  const step = (now: number) => {
    covered = Math.max(covered, document.querySelectorAll("[data-board-covered]").length);
    frames.push(now - last);
    last = now;
    if (running) requestAnimationFrame(step);
  };
  requestAnimationFrame((now) => {
    last = now;
    requestAnimationFrame(step);
  });
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) longTasks.push(entry.duration);
  });
  observer.observe({ type: "longtask", buffered: false });
  (w.__renders as { reset(): void }).reset();
  w.__stopRecording = () => {
    running = false;
    observer.disconnect();
    return { frames, longTasks, covered, renders: (w.__renders as { read(): unknown }).read() };
  };
}

/** Pans right then back, then zooms out and in about the centre: one wheel event a frame, as a trackpad sends. */
async function gesture(page: Page, kind: "pan" | "zoom" | "idle", ms: number) {
  await page.evaluate(
    ({ kind, ms }) =>
      new Promise<void>((done) => {
        const target = document.querySelector("[data-world]")?.parentElement as HTMLElement;
        const box = target.getBoundingClientRect();
        const start = performance.now();
        const step = (now: number) => {
          const t = (now - start) / ms;
          if (t >= 1) return done();
          if (kind !== "idle") {
            const back = t >= 0.5 ? -1 : 1;
            target.dispatchEvent(
              new WheelEvent("wheel", {
                bubbles: true,
                cancelable: true,
                clientX: box.left + box.width / 2,
                clientY: box.top + box.height / 2,
                ctrlKey: kind === "zoom",
                deltaX: kind === "pan" ? 12 * back : 0,
                deltaY: kind === "zoom" ? 4 * back : 0,
              }),
            );
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    { kind, ms },
  );
}

type Recording = {
  frames: number[];
  longTasks: number[];
  covered: number;
  renders: { commits: number; counts: Record<string, number> };
};

function summarise(recording: Recording) {
  const frames = recording.frames.slice(1).sort((a, b) => a - b);
  const at = (q: number) => frames[Math.min(frames.length - 1, Math.floor(q * frames.length))] ?? 0;
  const c = recording.renders.counts;
  const total = Object.values(c).reduce((sum, n) => sum + n, 0);
  return {
    frames: frames.length,
    covered: recording.covered,
    medianMs: +at(0.5).toFixed(1),
    p95Ms: +at(0.95).toFixed(1),
    maxMs: +(frames.at(-1) ?? 0).toFixed(1),
    over33: frames.filter((f) => f > 34).length,
    longTasks: recording.longTasks.length,
    longTaskMs: Math.round(recording.longTasks.reduce((sum, n) => sum + n, 0)),
    commits: recording.renders.commits,
    renders: total,
    PeersLayer: c.PeersLayer ?? 0,
    WorkingTag: c.WorkingTag ?? 0,
    Cursor: c.Cursor ?? 0,
    PageNodes: c.PageNodes ?? 0,
    NodeView: c.NodeView ?? 0,
  };
}

async function signIn(page: Page) {
  await page.goto(`${baseURL}/sign-in`);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Sign in with email" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"), { timeout: 60_000 });
}

async function placeCamera(page: Page) {
  await page.evaluate((zoom) => {
    const store = (
      window as unknown as { __editor: { set(v: unknown): void; viewportSize: { width: number; height: number } } }
    ).__editor;
    const { width, height } = store.viewportSize;
    // The page's 20 artboards: 5 across of 1520, 4 down of 980.
    store.set({ camera: { zoom, x: width / 2 - 3800 * zoom, y: height / 2 - 1960 * zoom } });
  }, ZOOM);
}

const browser = await chromium.launch({
  executablePath: process.env.PERF_CHROME || undefined,
  args: ["--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4"],
});
const viewport = { width: 1440, height: 900 };
const context = await browser.newContext({ viewport });
await context.addInitScript(installRenderCounter);
// Experiments: PERF_CSS adds a style sheet.
if (process.env.PERF_CSS)
  await context.addInitScript(
    (css) =>
      document.addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = css;
        document.head.append(style);
      }),
    process.env.PERF_CSS,
  );
// PERF_NO_SPIN stops the working tags' spinners.
if (process.env.PERF_NO_SPIN)
  await context.addInitScript(() =>
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = ".animate-spin{animation:none!important}";
      document.head.append(style);
    }),
  );
const page = await context.newPage();
await signIn(page);
// One sign-in (sign-ins are rate limited); the other browsers reuse its session.
const auth = await context.storageState();
await page.goto(`${baseURL}/file/${file.fileId}`);
await page.waitForFunction(() => (window as unknown as { __editor?: unknown }).__editor, null, { timeout: 60_000 });
await page.waitForTimeout(3000);
const artboards = await page.evaluate(
  (pageId) =>
    (window as unknown as { __editor: { childIds(parent: null, page: string): string[] } }).__editor.childIds(
      null,
      pageId,
    ),
  file.pageId,
);

// The other person: the same account in another browser, its pointer circling over the canvas.
const other = await (await browser.newContext({ viewport, storageState: auth })).newPage();
await other.goto(`${baseURL}/file/${file.fileId}`);
await other.waitForFunction(() => (window as unknown as { __editor?: unknown }).__editor, null, { timeout: 60_000 });
let circling = !process.env.PERF_NO_CURSOR;
const circle = (async () => {
  let t = 0;
  while (circling) {
    t += 0.05;
    await other.mouse.move(720 + Math.cos(t) * 250, 450 + Math.sin(t) * 180).catch(() => {});
    await new Promise((done) => setTimeout(done, 16));
  }
})();

const max = Math.max(...counts);
await releaseAll(max);
const results: Record<string, unknown>[] = [];
for (const n of counts) {
  await releaseAll(max);
  await touch(n, artboards);
  // Agents keep calling tools while they work: each touches its artboard again every few seconds.
  const keepWorking = setInterval(() => void touch(n, artboards).catch(() => {}), 5_000);
  await page.waitForFunction(
    (n) => document.querySelectorAll("[data-peer-working], .animate-spin").length >= Math.min(n, 1) || n === 0,
    n,
    { timeout: 30_000 },
  );
  await placeCamera(page);
  await page.waitForTimeout(4000);
  const tags = await page.evaluate(() => document.querySelectorAll(".animate-spin").length);
  for (const kind of ["idle", "pan", "zoom"] as const) {
    await placeCamera(page);
    await page.waitForTimeout(800);
    await page.evaluate(startRecording);
    await gesture(page, kind, kind === "pan" ? PAN_MS : kind === "zoom" ? ZOOM_MS : IDLE_MS);
    const recording = (await page.evaluate(() =>
      (window as unknown as { __stopRecording(): Recording }).__stopRecording(),
    )) as Recording;
    const row = { agents: n, tags, gesture: kind, ...summarise(recording) };
    results.push(row);
    console.log(JSON.stringify(row));
  }
  if (process.env.PERF_TRACE) {
    for (const kind of ["pan", "zoom"] as const) {
      await placeCamera(page);
      await page.waitForTimeout(800);
      await browser.startTracing(page, {
        categories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "blink", "cc", "viz"],
      });
      await gesture(page, kind, kind === "pan" ? PAN_MS : ZOOM_MS);
      const trace = JSON.parse((await browser.stopTracing()).toString()) as {
        traceEvents: { name: string; ph: string; dur?: number; pid: number; tid: number; args?: { name?: string } }[];
      };
      // Time on the renderer's main thread by top event kind, and on the compositor and raster threads.
      const threads = new Map<string, string>();
      for (const e of trace.traceEvents)
        if (e.name === "thread_name" && e.args?.name) threads.set(`${e.pid}:${e.tid}`, e.args.name);
      const byName = new Map<string, number>();
      for (const e of trace.traceEvents) {
        if (e.ph !== "X" || !e.dur) continue;
        const thread = threads.get(`${e.pid}:${e.tid}`) ?? "?";
        if (!/CrRendererMain|Compositor|Raster|VizCompositor|CrGpuMain/.test(thread)) continue;
        const key = `${thread.replace(/\d+/g, "")} ${e.name}`;
        byName.set(key, (byName.get(key) ?? 0) + e.dur / 1000);
      }
      if (process.env.PERF_TRACE_FILE)
        (await import("node:fs")).writeFileSync(
          `${process.env.PERF_TRACE_FILE}-${n}-${kind}.json`,
          JSON.stringify(trace),
        );
      const top = [...byName].sort((a, b) => b[1] - a[1]).slice(0, 18);
      console.log(`trace agents=${n} ${kind}:`, top.map(([k, ms]) => `${k}=${Math.round(ms)}`).join(" | "));
    }
  }
  const live = await page.evaluate(() => ({
    liveNodes: document.querySelectorAll("[data-world] [data-node-id]").length,
    pictures: document.querySelectorAll("[data-board-picture]").length,
    placeholders: document.querySelectorAll("[data-board-placeholder]").length,
  }));
  console.log(`dom agents=${n}`, JSON.stringify(live));
  clearInterval(keepWorking);
  if (process.env.PERF_SHOT) {
    // At rest, and in the middle of a pan (where others' artboards are drawn from their pictures).
    await placeCamera(page);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${process.env.PERF_SHOT}-${n}-1440-rest.png` });
    const panning = gesture(page, "pan", 1200);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${process.env.PERF_SHOT}-${n}-1440-pan.png` });
    await panning;
    const phone = await (
      await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        storageState: auth,
      })
    ).newPage();
    await phone.goto(`${baseURL}/file/${file.fileId}`);
    await phone.waitForTimeout(6000);
    await phone.screenshot({ path: `${process.env.PERF_SHOT}-${n}-390.png` });
    await phone.context().close();
  }
}
await releaseAll(max);
circling = false;
await circle;
console.table(results);
await browser.close();
