import type * as Runtime from "@splinetool/runtime";
import { SPLINE_RUNTIME_PATH, SPLINE_SCRIPT, SPLINE_SCRIPT_INTEGRITY } from "@straye/doc";

// The Spline runtime in the editor: @splinetool/runtime's WebGL build, served from this app's origin at a pinned path
// (scripts/spline-runtime.ts) and loaded with a <script> tag and its SRI hash the first time a Spline embed is
// drawn, never with the editor's own code (so the main bundle doesn't grow, and route preload never sees it). The
// files it loads on demand (wasm, Draco, textures) come from the same path through its wasmPath option, never
// Spline's CDN.

export type SplineModule = typeof Runtime;
export type SplineApp = Runtime.Application;

type Page = { __strayeSpline?: SplineModule };

let runtime: Promise<SplineModule> | null = null;

/** The runtime, loaded on first use. */
export function loadSplineRuntime(): Promise<SplineModule> {
  runtime ??= new Promise<SplineModule>((resolve, reject) => {
    const page = globalThis as Page;
    if (page.__strayeSpline) return resolve(page.__strayeSpline);
    const script = document.createElement("script");
    script.src = `${SPLINE_RUNTIME_PATH}/${SPLINE_SCRIPT}`;
    script.integrity = SPLINE_SCRIPT_INTEGRITY;
    script.crossOrigin = "anonymous";
    script.async = true;
    script.dataset.strayeSpline = "";
    script.onload = () =>
      page.__strayeSpline ? resolve(page.__strayeSpline) : reject(new Error("The Spline runtime didn't start."));
    script.onerror = () => {
      script.remove();
      reject(new Error("The Spline runtime didn't load."));
    };
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    runtime = null;
    throw error;
  });
  return runtime;
}

/**
 * The options every Spline Application here is made with: WebGL (one backend for every scene on the page, as Spline
 * requires, and the one the shader player shares the context budget with), files from this origin, and no HTML
 * content: a scene's own HTML frame would run its scripts over the canvas.
 */
export function splineOptions(): ConstructorParameters<SplineModule["Application"]>[1] & Record<string, unknown> {
  return {
    renderMode: "auto",
    renderer: "webgl",
    wasmPath: `${location.origin}${SPLINE_RUNTIME_PATH}`,
    htmlContentMode: "none",
  };
}

/**
 * Takes the canvas's WebGL2 context before the runtime does, with preserveDrawingBuffer: the runtime adopts the
 * context a canvas already has, and this keeps its last frame readable, for posters and stills.
 */
export function prepareSplineCanvas(canvas: HTMLCanvasElement): void {
  canvas.getContext("webgl2", {
    alpha: true,
    antialias: true,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true,
    stencil: true,
  });
}

/** An event a scene defines, and the objects it is on (getSplineEvents gives their ids; names are looked up). */
export type SplineSceneEvent = { name: string; objects: { id: string; name: string }[] };

/** What a scene holds for the inspector and prototypes: its variables (with their values) and its events. */
export type SplineContents = { variables: Record<string, number | boolean | string>; events: SplineSceneEvent[] };

/** Reads what a loaded scene holds. */
export function readSplineContents(app: SplineApp): SplineContents {
  const variables = { ...(app.getVariables() ?? {}) };
  const events: SplineSceneEvent[] = [];
  const defined = (app.getSplineEvents() ?? {}) as Record<string, Record<string, unknown>>;
  for (const [name, byObject] of Object.entries(defined)) {
    if (name === "rendered") continue;
    const objects = Object.keys(byObject ?? {}).map((id) => ({ id, name: app.findObjectById(id)?.name ?? id }));
    if (objects.length) events.push({ name, objects });
  }
  return { variables, events };
}
