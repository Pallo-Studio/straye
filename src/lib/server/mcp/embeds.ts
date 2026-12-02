import { RIVE_RUNTIME_PATH, RIVE_RUNTIME_VERSION, RIVE_SCRIPT_INTEGRITY } from "@straye/doc";
import { riveScene, riveStill } from "../../rive-scene";
import { nameShim, type RenderPage } from "../render/page";
import { drawPageSplines } from "./spline-embeds";

// Embeds on the render page the renderer screenshots (src/lib/server/render): Rive's here, Spline's in
// spline-embeds.ts, both under one deadline per page.
// Rive embeds on the render page the renderer screenshots (src/lib/server/render). The page carries embed layers as
// canvases with their settings (data-rive, @straye/doc render.ts), but runs no script of its own (RENDER_CSP), so the
// server puts the runtime in through the DevTools protocol, as it does the shader renderer (shaders.ts):
//   - the runtime's script is fetched from this deployment's own origin (SITE_URL, at the pinned path the app serves,
//     scripts/rive-runtime.ts), never a CDN, and evaluated in the page;
//   - its wasm loads from the same place, which RENDER_CSP's script-src 'wasm-unsafe-eval' lets compile (and nothing
//     else run);
//   - the scene code is the editor's own (src/lib/rive-scene.ts), so stills match the canvas: each embed drawn at
//     its poster time, or for video export, stepped to each frame's moment.

/** Where this deployment serves the app, which serves the runtime: SITE_URL. Empty when unset. */
export function runtimeOrigin(env: Record<string, string | undefined> = process.env): string {
  return (env.SITE_URL ?? "").trim().replace(/\/+$/, "");
}

const sources = new Map<string, Promise<string>>();

/** The runtime's script from `origin`, fetched once per origin. Throws when it isn't there. */
export function riveRuntimeSource(origin: string, fetcher: typeof fetch = fetch): Promise<string> {
  let source = sources.get(origin);
  if (!source) {
    source = (async () => {
      if (!origin) throw new Error("SITE_URL isn't set, so the Rive runtime can't be fetched from this deployment");
      const url = `${origin}${RIVE_RUNTIME_PATH}/rive.js`;
      const response = await fetcher(url, { signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`the Rive runtime at ${url} answered ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      // It runs in every render page, so only the pinned build is taken: its hash is the one copied HTML pins too.
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-384", bytes));
      if (`sha384-${btoa(String.fromCharCode(...digest))}` !== RIVE_SCRIPT_INTEGRITY)
        throw new Error(`${url} isn't the pinned Rive runtime ${RIVE_RUNTIME_VERSION}`);
      return new TextDecoder().decode(bytes);
    })();
    sources.set(origin, source);
    source.catch(() => sources.delete(origin));
  }
  return source;
}

/** Whether a render page carries any embed, read from its HTML (so pages without one cost nothing). */
export function hasEmbeds(html: string): boolean {
  return html.includes("data-embed-layer");
}

export type EmbedPageResult = { layers: number; drawn: number; errors: string[] };

/**
 * Runs in the render page, with the runtime loaded as `window.rive`: draws every embed layer. `seconds` null draws
 * each at its poster time from a fresh scene; a number keeps a scene per layer and steps it on to that moment, for
 * video frames (going back starts it over). `toPictures` swaps each canvas for an <img> of it, for printing.
 */
async function drawEmbeds(
  makeScene: typeof riveScene,
  still: typeof riveStill,
  wasm: string,
  ratio: number,
  toPictures: boolean,
  seconds: number | null,
): Promise<EmbedPageResult> {
  type Runtime = Parameters<typeof riveScene>[0];
  type RiveFile = Parameters<typeof riveScene>[1];
  type Playing = {
    scene: ReturnType<typeof riveScene>;
    renderer: ReturnType<Runtime["makeRenderer"]>;
    at: number;
  };
  const page = window as unknown as {
    rive?: {
      RuntimeLoader: {
        setWasmUrl(url: string): void;
        setWasmFallbackUrl(url: string | null): void;
        setWasmThreadsUrl(url: string | null): void;
        awaitInstance(): Promise<Runtime>;
      };
    };
    __strayeRiveFiles?: Map<string, Promise<RiveFile>>;
    __strayeRivePlaying?: Map<HTMLCanvasElement, Playing>;
    __strayeEmbedDeadline?: Promise<void>;
    __strayeEmbedLate?: Set<string>;
  };
  const layers = Array.from(document.querySelectorAll<HTMLCanvasElement>("canvas[data-embed-layer][data-rive]"));
  const result: EmbedPageResult = { layers: layers.length, drawn: 0, errors: [] };
  if (!layers.length) return result;
  if (!page.rive) {
    result.errors.push("the Rive runtime isn't in the page");
    return result;
  }
  // A wasm or .riv that never arrives leaves its embed blank instead of holding the picture: on a REST renderer this
  // runs inside every call, which waits only so long for the page (30 s, two image waits of up to 5 s included). So
  // the page has one deadline for all of it, set by its first draw, and whatever missed it is skipped at once by a
  // later draw in the same page (a PDF's, a larger export's) rather than waited on again. Work that had finished
  // (a live page's next video frame) still wins the race after the deadline.
  page.__strayeEmbedDeadline ??= new Promise((resolve) => setTimeout(resolve, 12_000));
  page.__strayeEmbedLate ??= new Set();
  const deadline = page.__strayeEmbedDeadline;
  const late = page.__strayeEmbedLate;
  const within = <T>(work: () => Promise<T>, key: string, what: string): Promise<T> => {
    const tooLong = () => new Error(`${what} took too long`);
    if (late.has(key)) return Promise.reject(tooLong());
    const working = work();
    let settled = false;
    working.then(
      () => (settled = true),
      () => (settled = true),
    );
    return Promise.race([
      working,
      deadline.then(() => {
        if (!settled) late.add(key);
        throw tooLong();
      }),
    ]);
  };
  page.rive.RuntimeLoader.setWasmUrl(`${wasm}/rive.wasm`);
  page.rive.RuntimeLoader.setWasmFallbackUrl(`${wasm}/rive_fallback.wasm`);
  page.rive.RuntimeLoader.setWasmThreadsUrl(null);
  const loader = page.rive.RuntimeLoader;
  let runtime: Runtime;
  try {
    runtime = await within(() => loader.awaitInstance(), "wasm", "the Rive runtime's wasm");
  } catch (error) {
    result.errors.push(error instanceof Error ? error.message : String(error));
    return result;
  }
  page.__strayeRiveFiles ??= new Map();
  page.__strayeRivePlaying ??= new Map();
  const files = page.__strayeRiveFiles;
  const playing = page.__strayeRivePlaying;
  const fileOf = (asset: string) => {
    let file = files.get(asset);
    if (!file) {
      file = fetch(asset).then(async (response) => {
        if (!response.ok) throw new Error(`the Rive file answered ${response.status}`);
        return runtime.load(new Uint8Array(await response.arrayBuffer()), undefined, false);
      });
      files.set(asset, file);
      // Awaited below, maybe only after it fails: that is no unhandled rejection.
      file.catch(() => {});
    }
    return file;
  };
  // Every file is asked for before any is waited on, so they arrive together within the one deadline.
  for (const canvas of layers) {
    try {
      const asset = JSON.parse(canvas.getAttribute("data-rive") ?? "null")?.asset;
      if (asset && !late.has(asset)) fileOf(asset);
    } catch {
      // Said below, for its layer.
    }
  }
  for (const canvas of layers) {
    try {
      const embed = JSON.parse(canvas.getAttribute("data-rive") ?? "null");
      if (!embed?.asset) continue;
      const file = await within(() => fileOf(embed.asset), embed.asset, "the Rive file");
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (seconds === null) {
        still(runtime, file, embed, canvas, width, height, ratio, Number(embed.posterTime) || 0, makeScene);
      } else {
        let current = playing.get(canvas);
        if (!current || current.at > seconds) {
          current?.scene.dispose();
          current = { scene: makeScene(runtime, file, embed), renderer: runtime.makeRenderer(canvas), at: 0 };
          current.scene.advance(0);
          playing.set(canvas, current);
        }
        let left = seconds - current.at;
        while (left > 1e-9) {
          const dt = Math.min(1 / 60, left);
          current.scene.advance(dt);
          left -= dt;
        }
        current.at = seconds;
        canvas.width = Math.max(1, Math.round(width * ratio));
        canvas.height = Math.max(1, Math.round(height * ratio));
        current.scene.draw(current.renderer, canvas.width, canvas.height, ratio);
        runtime.resolveAnimationFrame();
      }
      result.drawn++;
      if (toPictures) {
        const picture = document.createElement("img");
        picture.setAttribute("data-embed-layer", "");
        picture.style.cssText = canvas.style.cssText;
        picture.src = canvas.toDataURL("image/png");
        await picture.decode().catch(() => {});
        canvas.replaceWith(picture);
      }
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  return result;
}

/** The expression that puts the runtime's script in the page, as `window.rive`. */
export function runtimeInstallScript(source: string): string {
  // The bundle is UMD: with no module system around, it sets this.rive. It ends in a line comment (its source map),
  // hence the line break before the closing brace.
  return `(() => { if (!globalThis.rive) (function () {\n${source}\n}).call(globalThis); return !!globalThis.rive; })()`;
}

/**
 * Puts the runtime in the page once: every draw needs it, but a REST renderer replays each step on every call, and a
 * second copy of the 700 KB script would ride along with each later draw (a larger export's redraw, a PDF's).
 */
async function installRuntime(page: RenderPage, origin: string): Promise<void> {
  await page.runOnce("rive-runtime", runtimeInstallScript(await riveRuntimeSource(origin)));
}

/** The expression that draws the page's embeds (drawEmbeds), with its inputs. */
export function embedPageScript(origin: string, ratio: number, toPictures: boolean, seconds: number | null): string {
  const code = [drawEmbeds, riveScene, riveStill].map((fn) => fn.toString());
  const args = [`${origin}${RIVE_RUNTIME_PATH}`, ratio, toPictures, seconds].map((value) => JSON.stringify(value));
  return `(() => { ${nameShim(code.join("\n"))} return (${code[0]})(${code[1]}, ${code[2]}, ${args.join(", ")}); })()`;
}

/**
 * Draws the render page's embeds at their poster time, at `ratio` device pixels per CSS pixel (`toPictures` swaps
 * each for an <img> of itself, for printing). Pages without embeds cost nothing. On a live tab it answers what was
 * drawn, and why anything wasn't; embeds that can't be drawn stay blank rather than failing the picture.
 */
export async function drawPageEmbeds(
  page: RenderPage,
  html: string,
  ratio: number,
  toPictures = false,
  origin = runtimeOrigin(),
): Promise<EmbedPageResult | null> {
  if (!hasEmbeds(html)) return null;
  const results = [
    hasRiveEmbeds(html) ? await drawPageRives(page, ratio, toPictures, origin) : null,
    await drawPageSplines(page, html, toPictures, origin),
  ].filter((result): result is EmbedPageResult => result !== null);
  if (!results.length) return null;
  return {
    layers: results.some((result) => result.layers < 0) ? -1 : results.reduce((sum, result) => sum + result.layers, 0),
    drawn: results.reduce((sum, result) => sum + result.drawn, 0),
    errors: results.flatMap((result) => result.errors),
  };
}

/** Whether a render page carries a Rive embed, read from its HTML. */
function hasRiveEmbeds(html: string): boolean {
  return html.includes("data-rive=");
}

async function drawPageRives(
  page: RenderPage,
  ratio: number,
  toPictures: boolean,
  origin: string,
): Promise<EmbedPageResult | null> {
  try {
    await installRuntime(page, origin);
    const draw = embedPageScript(origin, ratio, toPictures, null);
    if (page.live) return await page.evaluate<EmbedPageResult>(draw);
    // A REST renderer replays only what was run for its later screenshot or print: a read would draw in a page of
    // its own and leave the picture without the embeds.
    await page.run(draw);
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Rive embeds weren't drawn (runtime ${RIVE_RUNTIME_VERSION}): ${message}`);
    return { layers: -1, drawn: 0, errors: [message] };
  }
}

/**
 * Puts the Rive runtime in a live page for video export; then embedFrameScript steps its embeds frame by frame.
 * Spline scenes run on their own clock and can't be stepped: they keep the poster frame load drew.
 */
export async function installPageEmbeds(page: RenderPage, html: string, origin = runtimeOrigin()): Promise<boolean> {
  if (!hasRiveEmbeds(html)) return false;
  await installRuntime(page, origin);
  return true;
}

/** The expression that steps every embed to `seconds` of play and draws it (video frames). */
export function embedFrameScript(ratio: number, seconds: number, origin = runtimeOrigin()): string {
  return embedPageScript(origin, ratio, false, seconds);
}
