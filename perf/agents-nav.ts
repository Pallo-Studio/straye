// Times page switches in the editor while agents work: clicks pages in the Pages list of the 5,000-layer perf file
// (split once into four pages of five artboards, 1,250 layers each) with N simulated agents working on its artboards
// through the real docOpsData:working mutation, and reports click to first paint (the first frame showing the new
// page's artboards) and click to settled (the canvas quiet for 600 ms, its pictures drawn), median and p95.
//
//   PERF_BASE_URL=http://localhost:5174 bun perf/agents-nav.ts [0,12,30] [switches=20]
//
// Needs a local backend (`bunx convex dev`), the app on PERF_BASE_URL (the dev server: the split uses its modules)
// and `bun scripts/seed-perf.ts` run against it. PERF_SHOT=<prefix> also takes screenshots at 1440 and 390 wide.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { baseURL, email, password, readSeed, root } from "./config";

// `merge` puts every artboard back on the first page (for perf/agents-profile.ts) and stops.
const merging = process.argv[2] === "merge";
const counts = (merging ? "0" : (process.argv[2] ?? "0,12,30")).split(",").map(Number);
const switches = Number(process.argv[3] ?? 20);
const PAGES = 4;
const file = readSeed().layers;
const backend = JSON.parse(readFileSync(join(root, ".convex/local/default/config.json"), "utf8")) as {
  adminKey: string;
  ports: { cloud: number };
};
const convex = new ConvexHttpClient(`http://127.0.0.1:${backend.ports.cloud}`);
(convex as unknown as { setAdminAuth(key: string): void }).setAdminAuth(backend.adminKey);
const working = makeFunctionReference<"mutation">("docOpsData:working");

type Editor = {
  pages(): { id: string; name: string }[];
  childIds(parent: null, page?: string): string[];
  view: { pageId: string };
  shell: unknown;
  loadPage(id: string): Promise<{ childIds(parent: null, page: string): string[] }>;
  edit<T>(fn: (doc: { createPage(name: string): string }) => T): T;
  setPage(id: string): void;
};

async function signIn(page: Page) {
  await page.goto(`${baseURL}/sign-in`);
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Sign in with email" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"), { timeout: 60_000 });
}

async function open(page: Page) {
  await page.goto(`${baseURL}/file/${file.fileId}`);
  await page.waitForFunction(() => (window as unknown as { __editor?: unknown }).__editor, null, { timeout: 60_000 });
  await page.waitForTimeout(3000);
}

/** Splits the file's one page into PAGES pages of five artboards each, once; answers every page's artboards. */
async function split(page: Page): Promise<Map<string, string[]>> {
  const pages = await page.evaluate(async (count) => {
    const store = (window as unknown as { __editor: Editor }).__editor;
    // The dev server's module, the one the app runs: a variable, so tsc doesn't try to resolve the path.
    const pagesUrl = "/src/editor/pages.ts";
    const { moveNodesToPage } = (await import(/* @vite-ignore */ pagesUrl)) as {
      moveNodesToPage(store: Editor, ids: string[], pageId: string): Promise<void>;
    };
    // Resumable: a page made but not yet filled is filled on the next run.
    const first = store.pages()[0]?.id as string;
    const per = 5;
    for (let i = 1; i < count; i++) {
      const name = `Nav ${i + 1}`;
      const id = store.pages().find((p) => p.name === name)?.id ?? store.edit((doc) => doc.createPage(name));
      const target = await store.loadPage(id);
      if (target.childIds(null, id).length) continue;
      if (store.view.pageId !== first) store.setPage(first);
      await new Promise((done) => setTimeout(done, 1500));
      const boards = store.childIds(null, first);
      // The first page keeps five; each Nav page takes the next five still there.
      await moveNodesToPage(store, boards.slice(per, per * 2), id);
      console.log(`moved ${name}`);
    }
    const out: [string, string[]][] = [];
    for (const { id } of store.pages()) {
      const doc = id === store.view.pageId ? store : await store.loadPage(id);
      out.push([id, doc.childIds(null, id)]);
    }
    return out;
  }, PAGES);
  return new Map(pages);
}

/** Clicks a page in the Pages list and times the switch. */
async function switchTo(page: Page, pageId: string, boards: string[]) {
  return page.evaluate(
    ({ pageId, boards }) =>
      new Promise<{ firstPaint: number; settled: number }>((done) => {
        const row = document.querySelector<HTMLElement>(`[data-page="${CSS.escape(pageId)}"]`);
        const world = document.querySelector("[data-world]")?.parentElement as HTMLElement;
        if (!row || !world) throw new Error("No page row or canvas.");
        const selector = boards
          .map((id) => `[data-node-id="${id}"],[data-board-picture="${id}"],[data-board-placeholder="${id}"]`)
          .join(",");
        let clicked = 0;
        let shown = 0;
        let lastChange = 0;
        const observer = new MutationObserver(() => {
          lastChange = performance.now();
        });
        observer.observe(world, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
        const frame = (now: number) => {
          if (!shown && world.querySelector(selector)) {
            // The content is in this frame: it is painted by the next one.
            requestAnimationFrame((next) => {
              shown = next;
              requestAnimationFrame(frame);
            });
            return;
          }
          if (shown && now - Math.max(lastChange, shown) > 600) {
            observer.disconnect();
            const settledAt = Math.max(lastChange, shown);
            done({ firstPaint: shown - clicked, settled: settledAt - clicked });
            return;
          }
          if (now - clicked > 15_000) {
            observer.disconnect();
            done({ firstPaint: shown ? shown - clicked : Number.NaN, settled: Number.NaN });
            return;
          }
          requestAnimationFrame(frame);
        };
        row.addEventListener(
          "click",
          () => {
            clicked = performance.now();
            lastChange = clicked;
            requestAnimationFrame(frame);
          },
          { once: true, capture: true },
        );
        row.click();
      }),
    { pageId, boards },
  );
}

const agent = (i: number) => ({ keyId: `nav-agent-${i}`, name: "Straye" });

const browser = await chromium.launch({ executablePath: process.env.PERF_CHROME || undefined });
const viewport = { width: 1440, height: 900 };
const context = await browser.newContext({ viewport });
const page = await context.newPage();
await signIn(page);
const auth = await context.storageState();
await open(page);
page.setDefaultTimeout(0);
if (merging) {
  await page.evaluate(async () => {
    const store = (window as unknown as { __editor: Editor }).__editor;
    // The dev server's module, the one the app runs: a variable, so tsc doesn't try to resolve the path.
    const pagesUrl = "/src/editor/pages.ts";
    const { moveNodesToPage } = (await import(/* @vite-ignore */ pagesUrl)) as {
      moveNodesToPage(store: Editor, ids: string[], pageId: string): Promise<void>;
    };
    const first = store.pages()[0]?.id as string;
    for (const { id } of store.pages().slice(1)) {
      store.setPage(id);
      await new Promise((done) => setTimeout(done, 2500));
      const boards = store.childIds(null, id);
      if (boards.length) await moveNodesToPage(store, boards, first);
      console.log(`moved back ${boards.length}`);
    }
    store.setPage(first);
  });
  await page.waitForTimeout(5000);
  console.log("merged");
  await browser.close();
  process.exit(0);
}
page.on("console", (message) => message.text().startsWith("moved") && console.log(message.text()));
const pages = await split(page);
const ids = [...pages.keys()];
const boardPage = new Map([...pages].flatMap(([pageId, boards]) => boards.map((id) => [id, pageId] as const)));
const boards = [...boardPage.keys()];
console.log(`pages: ${[...pages.values()].map((list) => list.length).join(", ")} artboards`);

const release = (upTo: number) =>
  Promise.all(
    Array.from({ length: upTo }, (_, i) =>
      convex.mutation(working, { fileId: file.fileId, agent: agent(i), pageId: null, touched: [], release: "all" }),
    ),
  );
const touch = (n: number) =>
  Promise.all(
    Array.from({ length: n }, (_, i) => {
      const board = boards[i % boards.length] as string;
      return convex.mutation(working, {
        fileId: file.fileId,
        agent: agent(i),
        pageId: boardPage.get(board) ?? null,
        touched: [board],
      });
    }),
  );

const max = Math.max(...counts);
const pct = (list: number[], q: number) => {
  const sorted = list.filter(Number.isFinite).sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? Number.NaN);
};
const rows: Record<string, unknown>[] = [];
for (const n of counts) {
  await release(max);
  await touch(n);
  const keep = setInterval(() => void touch(n).catch(() => {}), 5_000);
  await open(page);
  // One visit to every page first, as someone who has looked around the file has.
  for (const id of ids) await switchTo(page, id, pages.get(id) ?? []);
  const firstPaint: number[] = [];
  const settled: number[] = [];
  for (let i = 0; i < switches; i++) {
    const id = ids[(i + 1) % ids.length] as string;
    const result = await switchTo(page, id, pages.get(id) ?? []);
    firstPaint.push(result.firstPaint);
    settled.push(result.settled);
  }
  const row = {
    agents: n,
    switches,
    firstPaintMedian: pct(firstPaint, 0.5),
    firstPaintP95: pct(firstPaint, 0.95),
    settledMedian: pct(settled, 0.5),
    settledP95: pct(settled, 0.95),
    tags: await page.evaluate(() => document.querySelectorAll("[data-working-tag]").length),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
  if (process.env.PERF_SHOT) {
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${process.env.PERF_SHOT}-nav-${n}-1440.png` });
    const phone = await (
      await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        storageState: auth,
      })
    ).newPage();
    await open(phone);
    await phone.waitForTimeout(3000);
    await phone.screenshot({ path: `${process.env.PERF_SHOT}-nav-${n}-390.png` });
    await phone.context().close();
  }
  clearInterval(keep);
}
await release(max);
console.table(rows);
await browser.close();
