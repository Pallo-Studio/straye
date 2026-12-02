import { fitExtent, pageExtent, THUMBNAIL_BOX, THUMBNAIL_DENSITY } from "../../page-thumbnail";
import { NO_RENDERER, type Renderer, type RenderPage } from "../render/page";
import { freezePageAnimations } from "./animations";
import { OUT_OF_TIME, runBatch } from "./batch";
import { drawPageEmbeds } from "./embeds";
import { imagePdf, layOutPrintSheets, type PdfPage, printSheets } from "./pdf";
import { ToolError } from "./results";
import { drawPageShaders } from "./shaders";

// Pictures of nodes for get_screenshot, export, export_combined_pdf, get_fill_image, social images and server-drawn
// thumbnails, drawn by the deployment's renderer (src/lib/server/render: Cloudflare Browser Rendering's REST API or a
// self-hosted Chromium) from the render page's HTML, made from the live doc in Convex (convex/docOps.ts renderHtml).

/** The renderer, or null when the deployment has none (the tools then say what to set up). */
export type BrowserEnv = { renderer: Renderer | null };

/** The size cap for images handed to agents, so they fit a model's image input: 2000 px long side, 4.5 MB base64. */
const MAX_SIDE = 2000;
const MAX_BASE64 = 4_500_000;

function rendererOf(env: BrowserEnv): Renderer {
  if (!env.renderer) throw new ToolError(NO_RENDERER);
  return env.renderer;
}

export async function withPage<T>(env: BrowserEnv, work: (page: RenderPage) => Promise<T>): Promise<T> {
  const page = await rendererOf(env).newPage();
  try {
    return await work(page);
  } finally {
    await page.close().catch(() => {});
  }
}

export type Rect = { x: number; y: number; width: number; height: number };

/** Runs in the render page: waits for its fonts, and up to 5 s for its images. */
async function waitForAssets(): Promise<void> {
  await document.fonts.ready;
  const pending = Array.from(document.images).filter((image) => !image.complete);
  await Promise.race([
    Promise.all(
      pending.map((image) => new Promise((resolve) => image.addEventListener("load", resolve, { once: true }))),
    ),
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]);
}

/**
 * Puts a render page in the tab, waits for its fonts and images, draws its shader fills and embeds (at 2x, embeds at
 * their poster time) and holds its CSS animations still: each at its poster time, or every one at `time` (ms) when
 * given (get_screenshot's time).
 */
export async function load(page: RenderPage, html: string, options: { time?: number } = {}): Promise<void> {
  await page.setViewport({ width: 1600, height: 1200, deviceScaleFactor: 1 });
  await page.setContent(html);
  await page.run(waitForAssets);
  // Shader fills draw once the page is in (at 2x, enough for screenshots and most exports).
  await drawPageShaders(page, 2);
  // Rive embeds too, with the runtime the server puts in the page (embeds.ts).
  await drawPageEmbeds(page, html, 2);
  await freezePageAnimations(page, options.time);
}

/** Runs in the render page: a node's box in page coordinates, and whether any image is still loading. */
function measureNode(id: string) {
  const element = document.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
  const imagesPending = Array.from(document.images).some((image) => !image.complete);
  if (!element) return { rect: null, imagesPending };
  const box = element.getBoundingClientRect();
  return {
    rect: { x: box.left + window.scrollX, y: box.top + window.scrollY, width: box.width, height: box.height },
    imagesPending,
  };
}

/** Where a node is on the page (or why it can't be pictured), and whether images were still loading. */
export async function placeOf(page: RenderPage, nodeId: string): Promise<{ rect: Rect; imagesPending: boolean }> {
  const found = await page.evaluate<ReturnType<typeof measureNode>>(measureNode, nodeId);
  const rect = found.rect;
  if (!rect) throw new Error("the node isn't on the page");
  if (rect.width < 0.5 || rect.height < 0.5) throw new Error("the node has no size (it may be hidden)");
  return { rect, imagesPending: found.imagesPending };
}

export async function rectOf(page: RenderPage, nodeId: string): Promise<Rect> {
  return (await placeOf(page, nodeId)).rect;
}

async function fitViewport(page: RenderPage, rect: Rect, scale: number) {
  await page.setViewport({
    width: Math.max(1, Math.ceil(rect.x + rect.width)),
    height: Math.max(1, Math.ceil(rect.y + rect.height)),
    deviceScaleFactor: scale,
  });
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export type Shot = { data: string; width: number; height: number; resized: boolean; imagesPending: boolean };

/**
 * get_screenshot: a JPEG of one node at 1x or 2x, capped at MAX_SIDE and MAX_BASE64. `time` (ms) shows every CSS
 * animation at that moment instead of its poster time.
 */
export async function screenshot(
  env: BrowserEnv,
  html: string,
  nodeId: string,
  scale: 1 | 2,
  time?: number,
): Promise<Shot> {
  return withPage(env, async (page) => {
    await load(page, html, time !== undefined ? { time } : {});
    const { rect, imagesPending } = await placeOf(page, nodeId);
    let ratio = scale;
    let resized = false;
    const side = Math.max(rect.width, rect.height) * ratio;
    if (side > MAX_SIDE) {
      ratio = (MAX_SIDE / side) * ratio;
      resized = true;
    }
    for (let attempt = 0; attempt < 8; attempt++) {
      await fitViewport(page, rect, ratio);
      for (const quality of [92, 75, 60, 45]) {
        const data = base64(await page.screenshot({ type: "jpeg", quality, clip: rect }));
        if (data.length <= MAX_BASE64) {
          return {
            data,
            width: Math.round(rect.width * ratio),
            height: Math.round(rect.height * ratio),
            resized: resized || quality !== 92,
            imagesPending,
          };
        }
      }
      ratio /= 2;
      resized = true;
    }
    const data = base64(await page.screenshot({ type: "jpeg", quality: 50, clip: rect }));
    return {
      data,
      width: Math.round(rect.width * ratio),
      height: Math.round(rect.height * ratio),
      resized: true,
      imagesPending,
    };
  });
}

/** The social card size (og:image) X, LinkedIn, Facebook and iMessage show large. */
export const SOCIAL_IMAGE_SIZE = { width: 1200, height: 630 } as const;

/**
 * A frame as a page's social image, as the editor draws it (src/editor/seo/social-image.ts): 1200 by 630 PNG, the
 * frame scaled to cover it, centred across and kept to the top, where a page's hero is.
 */
export async function socialImage(env: BrowserEnv, html: string, nodeId: string): Promise<Uint8Array> {
  return withPage(env, async (page) => {
    await load(page, html);
    const rect = await rectOf(page, nodeId);
    const { width, height } = SOCIAL_IMAGE_SIZE;
    const scale = Math.max(width / rect.width, height / rect.height);
    await fitViewport(page, rect, scale);
    const clip = {
      x: rect.x + (rect.width - width / scale) / 2,
      y: rect.y,
      width: width / scale,
      height: height / scale,
    };
    return page.screenshot({ type: "png", clip });
  });
}

/**
 * A dashboard thumbnail drawn on the server, for files only agents edit: the whole first page as the editor draws
 * it (src/editor/thumbnails.ts, math in src/lib/page-thumbnail.ts). The render page draws the page's top-level nodes
 * in their places; their measured boxes give the extent, the world is moved and zoomed to fit the box, and the box
 * is captured at 2x on the page's background, or on nothing when the page uses the canvas colour.
 */
export async function thumbnailImage(env: BrowserEnv, html: string, nodeIds: string[], background: string) {
  return withPage(env, async (page) => {
    await load(page, html);
    const rects = await page.evaluate<Rect[]>((ids: string[]) => {
      return ids.flatMap((id) => {
        const element = document.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
        if (!element) return [];
        const box = element.getBoundingClientRect();
        return [{ x: box.left + window.scrollX, y: box.top + window.scrollY, width: box.width, height: box.height }];
      });
    }, nodeIds);
    const extent = pageExtent(rects);
    if (!extent) throw new Error("the first page has nothing with a size to draw");
    const fit = fitExtent(extent);
    await page.run(
      (transform: string, fill: string) => {
        const world = document.getElementById("world");
        if (!world) return;
        world.style.transformOrigin = "0 0";
        world.style.transform = transform;
        document.documentElement.style.background = fill;
        document.body.style.background = fill;
        document.body.style.overflow = "hidden";
      },
      `translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})`,
      background || "transparent",
    );
    await page.setViewport({ ...THUMBNAIL_BOX, deviceScaleFactor: THUMBNAIL_DENSITY });
    return page.screenshot({
      type: "webp",
      quality: 85,
      clip: { x: 0, y: 0, ...THUMBNAIL_BOX },
      omitBackground: !background,
    });
  });
}

export type Rendered = { bytes: Uint8Array; contentType: string; extension: string };

/** The device scale an export needs: "2x", or a target width, height or shortest side in pixels. */
export function ratioFor(scale: string, rect: Rect): number {
  const match = /^(\d+(?:\.\d+)?)(x|w|h|p)$/.exec(scale);
  if (!match) throw new ToolError(`Unsupported export scale: ${scale}`);
  const value = Number(match[1]);
  const ratio =
    match[2] === "x"
      ? value
      : match[2] === "w"
        ? value / rect.width
        : match[2] === "h"
          ? value / rect.height
          : value / Math.min(rect.width, rect.height);
  if (!(ratio > 0) || ratio * Math.max(rect.width, rect.height) > 16_384)
    throw new ToolError(`Export scale ${scale} is too large for this node.`);
  return ratio;
}

/** Tabs (or, with the REST API, calls) an export draws artboards in at once. */
export const RENDER_TABS = 4;

/** An export item the batch ran out of time for (batch.ts). */
export class OutOfTime extends Error {
  constructor() {
    super(OUT_OF_TIME);
  }
}

type ImageJob = { html: string; items: { nodeId: string; format: string; scale: string }[] };

/**
 * export: PNG, JPG or WebP files of nodes, one page load per artboard, RENDER_TABS artboards at a time. Artboards
 * not started by `startBy`, or not finished by `stopAt`, come back as OutOfTime; one whose page didn't load comes
 * back as that error, and the rest of the batch carries on.
 */
export async function renderImages(
  env: BrowserEnv,
  jobs: ImageJob[],
  budget: { startBy?: number; stopAt?: number; concurrency?: number } = {},
): Promise<Map<string, Rendered | Error>> {
  const keyOf = (item: ImageJob["items"][number]) => `${item.nodeId}|${item.format}|${item.scale}`;
  const made = new Map<string, Rendered | Error>();
  const renderer = rendererOf(env);
  const tabs: RenderPage[] = [];
  try {
    const { done, unfinished } = await runBatch(
      jobs,
      { concurrency: budget.concurrency ?? RENDER_TABS, startBy: budget.startBy, stopAt: budget.stopAt },
      async (job, slot) => {
        tabs[slot] ??= await renderer.newPage();
        const page = tabs[slot] as RenderPage;
        await load(page, job.html);
        for (const item of job.items) {
          try {
            const rect = await rectOf(page, item.nodeId);
            const ratio = ratioFor(item.scale, rect);
            await fitViewport(page, rect, ratio);
            // Larger exports redraw shader fills at their own density rather than stretching the 2x drawing.
            if (ratio > 2) {
              await drawPageShaders(page, ratio);
              await drawPageEmbeds(page, job.html, ratio);
            }
            const type = item.format === "jpg" ? "jpeg" : (item.format as "png" | "webp");
            const bytes = await page.screenshot({
              type,
              clip: rect,
              omitBackground: type !== "jpeg",
              ...(type === "png" ? {} : { quality: 92 }),
            });
            made.set(keyOf(item), {
              bytes,
              contentType: `image/${type}`,
              extension: item.format,
            });
          } catch (error) {
            made.set(keyOf(item), error instanceof Error ? error : new Error(String(error)));
          }
        }
      },
    );
    const out = new Map<string, Rendered | Error>();
    for (const [job, result] of done)
      for (const item of job.items) {
        const one = made.get(keyOf(item));
        out.set(keyOf(item), one ?? (result instanceof Error ? result : new Error("the node wasn't drawn")));
      }
    for (const job of unfinished) for (const item of job.items) out.set(keyOf(item), new OutOfTime());
    return out;
  } finally {
    await Promise.all(tabs.map((tab) => tab.close().catch(() => {})));
  }
}

/**
 * The page order for combined PDFs, reading order across the canvas: rows by top edge (15% overlap joins a row),
 * left to right in a row.
 */
export function pdfOrder<T extends { rect: Rect }>(entries: T[]): T[] {
  const sorted = [...entries].sort((a, b) => a.rect.y - b.rect.y);
  const rows: T[][] = [];
  for (const entry of sorted) {
    const row = rows[rows.length - 1];
    const anchor = row?.[0];
    if (anchor) {
      const overlap =
        Math.min(anchor.rect.y + anchor.rect.height, entry.rect.y + entry.rect.height) -
        Math.max(anchor.rect.y, entry.rect.y);
      if (overlap >= 0.15 * Math.min(anchor.rect.height, entry.rect.height)) {
        row.push(entry);
        continue;
      }
    }
    rows.push([entry]);
  }
  return rows.flatMap((row) => row.sort((a, b) => a.rect.x - b.rect.x));
}

/** The first Chromium seen to keep OpenType alternates (tabular figures and the like) in a PDF's text layer. */
export const TEXT_LAYER_FIXED_IN = 151;

/**
 * Runs in the render page before printing. Chromium before TEXT_LAYER_FIXED_IN writes no Unicode for glyphs an
 * OpenType feature swapped in, so "48,216" set in tabular figures came out of the PDF's text layer as ","
 * (Browser Rendering prints with Chromium 128; 126 does the same, 151 and later don't). Each such text gets a copy
 * in default figures laid over it at 0.4% opacity: invisible, but copyable and searchable. Newer browsers are left
 * alone, so their text layer isn't doubled.
 */
export function addPdfTextLayer(fixedIn: number): number {
  const major = Number(/Chrome\/(\d+)/.exec(navigator.userAgent)?.[1] ?? 0);
  if (!major || major >= fixedIn) return 0;
  let added = 0;
  for (const element of Array.from(document.querySelectorAll<HTMLElement>("#world *"))) {
    if (!element.childNodes.length || Array.from(element.childNodes).some((node) => node.nodeType !== Node.TEXT_NODE))
      continue;
    const style = getComputedStyle(element);
    const swapped =
      style.fontVariantNumeric !== "normal" ||
      style.fontVariantCaps !== "normal" ||
      style.fontFeatureSettings !== "normal";
    if (!swapped || !element.textContent?.trim()) continue;
    if (style.position === "static") element.style.position = "relative";
    const copy = document.createElement("span");
    copy.textContent = element.textContent;
    copy.style.cssText =
      "position: absolute; inset: 0; color: rgba(0, 0, 0, 0.004); font-variant: normal; font-feature-settings: normal; white-space: inherit; pointer-events: none;";
    element.appendChild(copy);
    added++;
  }
  return added;
}

/**
 * Chromium's printToPDF never answers under the local Browser Rendering emulator (a blank page times out too), so
 * after one failure this isolate draws PDFs as pictures instead of asking again.
 */
let printing: "unknown" | "works" | "broken" = "unknown";
const PRINT_TIMEOUT_MS = 12_000;

/** How long printing `pages` pages may take: 12 s, and half a second more a page past the first, up to 30 s. */
export function printTimeout(pages: number): number {
  return Math.min(30_000, PRINT_TIMEOUT_MS + Math.max(0, pages - 1) * 500);
}

export type RenderedPdf = { bytes: Uint8Array; included: string[]; raster: boolean };

/** The space between one page's drawing and the next in a joined render page. */
export const SEGMENT_GAP = 400;

/**
 * How far down each part of a joined render page moves (render-html.ts joinRenderHtml), given each part's vertical
 * extent: every part starts below the one before, so the reading order (pdfOrder) prints a combined PDF page of
 * the file after page of the file, each in its own order, and no part's pictures overlap another's.
 */
export function segmentShifts(extents: ({ top: number; bottom: number } | null)[], gap = SEGMENT_GAP): number[] {
  let bottom: number | null = null;
  return extents.map((extent) => {
    if (!extent) return 0;
    const shift: number = bottom === null ? 0 : bottom + gap - extent.top;
    bottom = extent.bottom + shift;
    return shift;
  });
}

/**
 * Runs in the render page before measuring: stacks the parts of a joined render page (segmentShifts, repeated here
 * because page.evaluate needs a self-contained function). A page with one part, or none, is left alone.
 */
export function stackSegments(gap: number): number {
  const segments = Array.from(document.querySelectorAll<HTMLElement>("[data-straye-segment]"));
  if (segments.length < 2) return 0;
  let bottom: number | null = null;
  let moved = 0;
  for (const segment of segments) {
    let top = Number.POSITIVE_INFINITY;
    let low = Number.NEGATIVE_INFINITY;
    for (const child of Array.from(segment.children)) {
      const rect = child.getBoundingClientRect();
      top = Math.min(top, rect.top + window.scrollY);
      low = Math.max(low, rect.bottom + window.scrollY);
    }
    if (!Number.isFinite(top)) continue;
    const shift: number = bottom === null ? 0 : bottom + gap - top;
    if (shift) {
      segment.style.top = `${shift}px`;
      moved++;
    }
    bottom = low + shift;
  }
  return moved;
}

/**
 * export (pdf) and export_combined_pdf: one PDF page per node, each page the node's own size. Printed as vector
 * pages when the browser can print, otherwise each page is a 2x picture of the node.
 */
export async function renderPdf(env: BrowserEnv, html: string, nodeIds: string[]): Promise<RenderedPdf> {
  return withPage(env, async (page) => {
    await load(page, html);
    // Nodes from several pages of a paged file: each page's drawing goes below the last before anything is measured.
    await page.run(stackSegments, SEGMENT_GAP);
    const measured: { id: string; rect: Rect }[] = [];
    for (const id of nodeIds) {
      try {
        measured.push({ id, rect: await rectOf(page, id) });
      } catch {
        // Zero-size nodes are left out: there is nothing to picture.
      }
    }
    const ordered = pdfOrder(measured);
    const included = ordered.map((entry) => entry.id);
    if (!ordered.length) return { bytes: new Uint8Array(), included, raster: false };

    // Pictures of the pages, from the page in its normal layout. Only drawn when printing doesn't work: taking them
    // ahead of every print, in case, cost a screenshot per page on each fresh isolate.
    const pictures = async (): Promise<PdfPage[]> => {
      const out: PdfPage[] = [];
      for (const entry of ordered) {
        const ratio = Math.min(2, 4000 / Math.max(entry.rect.width, entry.rect.height));
        await fitViewport(page, entry.rect, ratio);
        const jpeg = await page.screenshot({ type: "jpeg", quality: 90, clip: entry.rect });
        out.push({
          jpeg,
          pixelWidth: Math.round(entry.rect.width * ratio),
          pixelHeight: Math.round(entry.rect.height * ratio),
          width: entry.rect.width,
          height: entry.rect.height,
        });
      }
      return out;
    };
    if (printing === "broken") return { bytes: imagePdf(await pictures()), included, raster: true };
    const known = printing;

    await page.run(addPdfTextLayer, TEXT_LAYER_FIXED_IN);
    // Printed pages are clones of the drawing, and a cloned canvas is blank: shader fills and embeds become pictures
    // first.
    await drawPageShaders(page, 2, true);
    await drawPageEmbeds(page, html, 2, true);
    // Each printed page shows a copy of the artboard holding its node, shifted so the node sits at the page's top
    // left. Copying the whole drawing for every page made a combined PDF of n artboards print n * n of them, which
    // ran past the print timeout for a few dozen frames.
    await page.run(layOutPrintSheets, printSheets(ordered));
    try {
      const bytes = await page.pdf({
        preferCSSPageSize: true,
        printBackground: true,
        timeout: printTimeout(ordered.length),
      });
      printing = "works";
      return { bytes, included, raster: false };
    } catch (error) {
      if (known === "works") throw error;
      console.warn("The renderer couldn't print a PDF; drawing pages as pictures from now on.", error);
      printing = "broken";
      // The page was rebuilt for printing: load it again for the pictures.
      await load(page, html);
      return { bytes: imagePdf(await pictures()), included, raster: true };
    }
  });
}
/** get_fill_image: any image as a JPEG an agent can read, capped like screenshots, with its real size. */
export async function imageToJpeg(
  env: BrowserEnv,
  dataUrl: string,
): Promise<{ data: string; width: number; height: number; resized: boolean }> {
  return withPage(env, async (page) => {
    await page.setContent(`<img id="i" src="${dataUrl.replace(/"/g, "%22")}">`);
    return page.evaluate<{ data: string; width: number; height: number; resized: boolean }>(
      async (maxSide: number, maxBase64: number) => {
        const image = document.getElementById("i") as HTMLImageElement;
        await image.decode();
        const width = image.naturalWidth;
        const height = image.naturalHeight;
        let scale = Math.min(1, maxSide / Math.max(width, height));
        let resized = scale < 1;
        for (let attempt = 0; attempt < 8; attempt++) {
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(width * scale));
          canvas.height = Math.max(1, Math.round(height * scale));
          const context = canvas.getContext("2d") as CanvasRenderingContext2D;
          context.fillStyle = "#ffffff";
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          for (const quality of [0.92, 0.75, 0.6, 0.45]) {
            const data = canvas.toDataURL("image/jpeg", quality).split(",")[1] ?? "";
            if (data.length <= maxBase64)
              return { data, width: canvas.width, height: canvas.height, resized: resized || quality !== 0.92 };
          }
          scale /= 2;
          resized = true;
        }
        throw new Error("The image is too large to hand over.");
      },
      MAX_SIDE,
      MAX_BASE64,
    );
  });
}

export { base64 };
