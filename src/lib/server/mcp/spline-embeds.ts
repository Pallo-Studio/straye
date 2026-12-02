import { SPLINE_RUNTIME_PATH, SPLINE_RUNTIME_VERSION, SPLINE_SCRIPT, SPLINE_SCRIPT_INTEGRITY } from "@straye/doc";
import { nameShim, type RenderPage } from "../render/page";

// Spline embeds on the render page the renderer screenshots (src/lib/server/render). The page carries each as a
// canvas with its settings (data-spline, @straye/doc render.ts) but runs no script of its own (RENDER_CSP), so the
// server puts the runtime in, as it does Rive's (embeds.ts), with two differences:
//   - delivery: the runtime is about 2.3 MB of script, three times Rive's 0.7 MB, and a REST renderer (Cloudflare)
//     sends every script step with every call. So it isn't inlined: the page loads it by URL from this deployment's
//     own origin (SITE_URL, the pinned path scripts/spline-runtime.ts serves), with its SRI hash
//     (SPLINE_SCRIPT_INTEGRITY), so the browser refuses any other bytes. The step that adds it is a few hundred
//     bytes. The self-hosted renderer (Chromium) lets the page load scripts from that path alone (render/network.ts
//     renderCsp), and fetches them itself, as it does every file of the deployment's.
//   - drawing: the runtime runs its own clock, so a scene can't be stepped to a moment. Each scene loads (its load
//     event: the load() promise), runs for its poster time, then holds (stop), with preserveDrawingBuffer so the
//     held frame can be read. The canvas then becomes an <img> of that frame and the scene is disposed, so a live
//     tab doesn't keep a WebGL context for every scene it has drawn.
// Every embed shares the page's one deadline with Rive's (12 s from the first draw), and whatever misses it is left
// blank: a scene that doesn't load never fails the picture.

export type SplinePageResult = { layers: number; drawn: number; errors: string[] };

/** The runtime's URL on this deployment. */
export function splineScriptUrl(origin: string): string {
  return `${origin}${SPLINE_RUNTIME_PATH}/${SPLINE_SCRIPT}`;
}

/** Whether a render page carries a Spline embed, read from its HTML. */
export function hasSplineEmbeds(html: string): boolean {
  return html.includes("data-spline=");
}

/**
 * Runs in the render page: adds the runtime's <script> (by URL, with its SRI hash) and waits for it, within the
 * page's embed deadline. Never throws, since a REST renderer runs every step in one script whose failure would skip
 * the steps after it: a runtime that doesn't come is noted for the draw to report.
 */
async function installSpline(url: string, integrity: string): Promise<boolean> {
  const page = window as unknown as {
    __strayeSpline?: unknown;
    __strayeSplineError?: string;
    __strayeEmbedDeadline?: Promise<void>;
  };
  if (page.__strayeSpline) return true;
  page.__strayeEmbedDeadline ??= new Promise((resolve) => setTimeout(resolve, 12_000));
  const deadline = page.__strayeEmbedDeadline;
  try {
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = url;
      script.integrity = integrity;
      script.crossOrigin = "anonymous";
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`the Spline runtime at ${url} didn't load`));
      document.head.appendChild(script);
      deadline.then(() => reject(new Error("the Spline runtime took too long")));
    });
  } catch (error) {
    page.__strayeSplineError = error instanceof Error ? error.message : String(error);
  }
  return !!page.__strayeSpline;
}

/**
 * Runs in the render page, with the runtime in it as `__strayeSpline`: draws every Spline layer at its poster time
 * after its scene loads, four at a time (each is a WebGL context while it draws). Each drawn canvas becomes an
 * <img> of its frame and its scene is disposed, giving its context back. A layer drawn already keeps its picture: a
 * scene can't be drawn again at another density or moment.
 */
async function drawSplines(wasm: string): Promise<SplinePageResult> {
  type App = {
    load(url: string, variables?: Record<string, unknown>): Promise<void>;
    setZoom(zoom: number): void;
    stop(): void;
    dispose(): void;
  };
  const page = window as unknown as {
    __strayeSpline?: { Application: new (canvas: HTMLCanvasElement, options: Record<string, unknown>) => App };
    __strayeSplineError?: string;
    __strayeSplineDrawn?: Map<HTMLCanvasElement, Promise<void>>;
    __strayeEmbedDeadline?: Promise<void>;
    __strayeEmbedLate?: Set<string>;
  };
  const layers = Array.from(document.querySelectorAll<HTMLCanvasElement>("canvas[data-embed-layer][data-spline]"));
  const result: SplinePageResult = { layers: layers.length, drawn: 0, errors: [] };
  if (!layers.length) return result;
  const runtime = page.__strayeSpline;
  if (!runtime) {
    result.errors.push(page.__strayeSplineError ?? "the Spline runtime isn't in the page");
    return result;
  }
  page.__strayeEmbedDeadline ??= new Promise((resolve) => setTimeout(resolve, 12_000));
  page.__strayeEmbedLate ??= new Set();
  page.__strayeSplineDrawn ??= new Map();
  const deadline = page.__strayeEmbedDeadline;
  const late = page.__strayeEmbedLate;
  const drawn = page.__strayeSplineDrawn;
  const within = <T>(work: Promise<T>, key: string, what: string): Promise<T> => {
    const tooLong = () => new Error(`${what} took too long`);
    if (late.has(key)) return Promise.reject(tooLong());
    let settled = false;
    work.then(
      () => (settled = true),
      () => (settled = true),
    );
    return Promise.race([
      work,
      deadline.then(() => {
        if (!settled) late.add(key);
        throw tooLong();
      }),
    ]);
  };
  const draw = async (canvas: HTMLCanvasElement) => {
    const embed = JSON.parse(canvas.getAttribute("data-spline") ?? "null") as {
      scene?: string;
      variables?: Record<string, unknown>;
      zoom?: number;
      posterTime?: number;
    } | null;
    if (!embed?.scene) return;
    // Taken before the runtime does, which adopts it: the held frame stays readable.
    canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      stencil: true,
    });
    const app = new runtime.Application(canvas, {
      renderMode: "auto",
      renderer: "webgl",
      wasmPath: wasm,
      htmlContentMode: "none",
    });
    await within(app.load(embed.scene, embed.variables), embed.scene, "the Spline scene");
    if (typeof embed.zoom === "number") app.setZoom(embed.zoom);
    const poster = Math.max(50, Number(embed.posterTime) || 0);
    await within(new Promise((resolve) => setTimeout(resolve, poster)), embed.scene, "the Spline scene's poster time");
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    app.stop();
    const picture = document.createElement("img");
    picture.setAttribute("data-embed-layer", "");
    picture.style.cssText = canvas.style.cssText;
    picture.src = canvas.toDataURL("image/png");
    await picture.decode().catch(() => {});
    canvas.replaceWith(picture);
    app.dispose();
  };
  const queue = [...layers];
  const worker = async () => {
    for (let canvas = queue.shift(); canvas; canvas = queue.shift()) {
      let work = drawn.get(canvas);
      if (!work) {
        work = draw(canvas);
        drawn.set(canvas, work);
      }
      try {
        await work;
        result.drawn++;
      } catch (error) {
        result.errors.push(error instanceof Error ? error.message : String(error));
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return result;
}

/** The expression that puts the runtime in the page. */
export function splineInstallScript(origin: string): string {
  const args = [splineScriptUrl(origin), SPLINE_SCRIPT_INTEGRITY].map((value) => JSON.stringify(value));
  const source = installSpline.toString();
  return `(() => { ${nameShim(source)} return (${source})(${args.join(", ")}); })()`;
}

/** The expression that draws the page's Spline embeds (drawSplines). */
export function splinePageScript(origin: string): string {
  const args = [`${origin}${SPLINE_RUNTIME_PATH}`].map((value) => JSON.stringify(value));
  const source = drawSplines.toString();
  return `(() => { ${nameShim(source)} return (${source})(${args.join(", ")}); })()`;
}

/**
 * Draws the render page's Spline embeds, each at its poster time after its scene loads. On a live tab it answers
 * what was drawn and why anything wasn't; scenes that can't be drawn stay blank rather than failing the picture.
 */
export async function drawPageSplines(
  page: RenderPage,
  html: string,
  origin: string,
): Promise<SplinePageResult | null> {
  if (!hasSplineEmbeds(html)) return null;
  try {
    if (!origin) throw new Error("SITE_URL isn't set, so the Spline runtime can't be loaded from this deployment");
    // Once per page: a later draw (a larger export's, a PDF's) finds it in.
    await page.runOnce("spline-runtime", splineInstallScript(origin));
    const draw = splinePageScript(origin);
    if (page.live) return await page.evaluate<SplinePageResult>(draw);
    await page.run(draw);
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Spline embeds weren't drawn (runtime ${SPLINE_RUNTIME_VERSION}): ${message}`);
    return { layers: -1, drawn: 0, errors: [message] };
  }
}
