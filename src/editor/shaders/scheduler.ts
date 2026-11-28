import { SHADER_VERTEX, type ShaderDraw, shaderLibraryReady, shaderNoiseSrc, shaderTime } from "@straye/doc";
import { createShaderRenderer, type ShaderRenderer } from "~/lib/shader-gl";

// Plays every shader fill on the canvas from one requestAnimationFrame loop and one WebGL context (shader-gl.ts).
//   - Only layers on screen draw (an IntersectionObserver per layer); the loop stops when nothing animates.
//   - Fills with speed 0, and every fill while shaders are paused (zoom menu) or the tab is hidden, draw once per
//     change (their props, size, zoom or theme) instead of every frame.
//   - Each layer draws at the canvas's zoom times the screen's density, capped in pixels, and moving layers share a
//     frame budget: when a frame's drawing runs long their resolution steps down, and back up when there is room.
// The clock is shared: a fill's time is its frame plus the seconds played times its speed, as the library's
// ShaderMount advances it, so a still export or a video starts from what is on screen.

/** Most pixels one layer draws with while it moves, and when it stands still. */
const MOVING_PIXELS = 2_000_000;
const STILL_PIXELS = 4_000_000;
/** Drawing time per frame the moving layers aim to stay under (ms), leaving the rest of the frame to the editor. */
const BUDGET_MS = 8;
/** The lowest resolution factor moving layers step down to before they take turns instead. */
const MIN_QUALITY = 0.5;

type Layer = {
  canvas: HTMLCanvasElement;
  context: CanvasRenderingContext2D;
  nodeId: string;
  draw: ShaderDraw | null;
  visible: boolean;
  dirty: boolean;
  width: number;
  height: number;
  /** Draws at this density whatever the zoom (previews in panels). */
  ratio?: number;
};

export type ShaderStats = {
  layers: number;
  visible: number;
  moving: number;
  /** Moving layers drawn in the last frame (fewer than moving when they take turns). */
  drawn: number;
  /** Average milliseconds spent drawing shaders per frame, and the last frame's. */
  drawMs: number;
  lastDrawMs: number;
  /** Average frames per second of the loop while it runs. */
  fps: number;
  /** The resolution factor moving layers draw at (1 is full). */
  quality: number;
  paused: boolean;
  /** WebGL wasn't available (or the context was lost): layers show nothing. */
  unavailable: boolean;
};

class ShaderPlayer {
  private renderer: ShaderRenderer | null | undefined;
  private layers = new Set<Layer>();
  private byCanvas = new Map<HTMLCanvasElement, Layer>();
  private frame: number | null = null;
  private last = 0;
  private elapsed = 0;
  private paused = false;
  private zoom = 1;
  private quality = 1;
  private smoothed = 0;
  private frameMs = 16;
  private looping = false;
  /** Where the moving layers' turn starts next frame, when they take turns. */
  private cursor = 0;
  private intersection: IntersectionObserver | null = null;
  private resize: ResizeObserver | null = null;
  readonly stats: ShaderStats = {
    layers: 0,
    visible: 0,
    moving: 0,
    drawn: 0,
    drawMs: 0,
    lastDrawMs: 0,
    fps: 0,
    quality: 1,
    paused: false,
    unavailable: false,
  };

  /** The shared renderer, made on first use. Null where WebGL2 isn't available. */
  gl(): ShaderRenderer | null {
    // Made once the shader library is here (a layer has nothing to draw before), with its noise texture.
    if (this.renderer === undefined && !shaderLibraryReady()) return null;
    if (this.renderer === undefined) {
      this.renderer = createShaderRenderer({ vertex: SHADER_VERTEX, noise: shaderNoiseSrc() });
      this.stats.unavailable = !this.renderer;
      if (typeof window !== "undefined")
        (window as unknown as { __strayeShaders?: ShaderStats }).__strayeShaders = this.stats;
      document.addEventListener("visibilitychange", () => this.wake());
    }
    return this.renderer;
  }

  /** Seconds of playback so far: what every fill's time is measured from. */
  get seconds(): number {
    return this.elapsed;
  }

  mount(canvas: HTMLCanvasElement, nodeId: string, options: { ratio?: number } = {}) {
    const context = canvas.getContext("2d");
    if (!context) return { update() {}, dispose() {} };
    const layer: Layer = {
      canvas,
      context,
      nodeId,
      draw: null,
      visible: false,
      dirty: true,
      width: 0,
      height: 0,
      ratio: options.ratio,
    };
    this.layers.add(layer);
    this.byCanvas.set(canvas, layer);
    this.intersection ??= new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const found = this.byCanvas.get(entry.target as HTMLCanvasElement);
        if (!found) continue;
        found.visible = entry.isIntersecting;
        if (found.visible) found.dirty = true;
      }
      this.wake();
    });
    this.resize ??= new ResizeObserver((entries) => {
      for (const entry of entries) {
        const found = this.byCanvas.get(entry.target as HTMLCanvasElement);
        const box = entry.contentBoxSize?.[0];
        if (!found || !box) continue;
        found.width = box.inlineSize;
        found.height = box.blockSize;
        found.dirty = true;
      }
      this.wake();
    });
    this.intersection.observe(canvas);
    this.resize.observe(canvas);
    return {
      update: (draw: ShaderDraw | null) => {
        layer.draw = draw;
        layer.dirty = true;
        if (draw)
          void this.gl()
            ?.prepare(draw)
            .then(() => this.touch(layer));
        this.wake();
      },
      dispose: () => {
        this.layers.delete(layer);
        this.byCanvas.delete(canvas);
        this.intersection?.unobserve(canvas);
        this.resize?.unobserve(canvas);
      },
    };
  }

  private touch(layer: Layer) {
    layer.dirty = true;
    this.wake();
  }

  /** The canvas zoom: layers draw at it, so zooming in stays sharp. */
  setZoom(zoom: number) {
    if (zoom === this.zoom) return;
    this.zoom = zoom;
    for (const layer of this.layers) layer.dirty = true;
    this.wake();
  }

  /** The zoom menu's "Animate shaders" off: every fill holds its current frame. */
  setPaused(paused: boolean) {
    this.paused = paused;
    this.stats.paused = paused;
    for (const layer of this.layers) layer.dirty = true;
    this.wake();
  }

  /** The node's layer canvas and what it draws, for exports of what is on screen. */
  drawFor(canvas: HTMLCanvasElement): ShaderDraw | null {
    return this.byCanvas.get(canvas)?.draw ?? null;
  }

  /** A fill's u_time now. */
  timeFor(draw: ShaderDraw, offset = 0): number {
    return shaderTime(draw, this.elapsed + offset);
  }

  private moving(layer: Layer): boolean {
    return !!layer.draw && layer.draw.speed !== 0 && !this.paused && !document.hidden;
  }

  /** Starts the loop if it's idle. The clock starts from now, so time spent idle doesn't count as playback. */
  private wake() {
    if (this.frame !== null || typeof requestAnimationFrame !== "function") return;
    if (!this.looping) this.last = performance.now();
    this.looping = true;
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.frame = null;
    // Real time between frames: playback keeps pace with the clock however long drawing takes.
    const dt = Math.min(100, Math.max(0, now - this.last));
    this.last = now;
    const running = !this.paused && !document.hidden;
    if (running) this.elapsed += dt / 1000;
    const renderer = this.gl();
    let visible = 0;
    let drawn = 0;
    let more = false;
    const started = performance.now();
    const moving: Layer[] = [];
    if (renderer) {
      for (const layer of this.layers) {
        if (!layer.visible || !layer.draw || layer.width <= 0 || layer.height <= 0) continue;
        visible++;
        if (this.moving(layer)) moving.push(layer);
        else if (layer.dirty) this.draw(renderer, layer, false);
      }
      // Moving layers take turns once the budget is spent (at the lowest resolution): each still advances, a
      // little less often, and the editor keeps its frame rate.
      const count = moving.length;
      for (let i = 0; i < count; i++) {
        const layer = moving[(this.cursor + i) % count] as Layer;
        if (i > 0 && this.quality <= MIN_QUALITY && performance.now() - started > BUDGET_MS) {
          this.cursor = (this.cursor + i) % count;
          break;
        }
        this.draw(renderer, layer, true);
        drawn++;
        if (i === count - 1) this.cursor = 0;
      }
      more = count > 0;
    }
    const spent = performance.now() - started;
    // Smoothed, so one slow frame (a shader compiling, a picture uploading) doesn't drop the resolution.
    this.smoothed = this.smoothed * 0.8 + spent * 0.2;
    this.adapt(this.smoothed, moving.length);
    this.frameMs = this.frameMs * 0.9 + dt * 0.1;
    Object.assign(this.stats, {
      layers: this.layers.size,
      visible,
      moving: moving.length,
      drawn,
      lastDrawMs: Math.round(spent * 100) / 100,
      drawMs: Math.round(this.smoothed * 100) / 100,
      fps: this.frameMs > 0 ? Math.round(1000 / this.frameMs) : 0,
      quality: Math.round(this.quality * 100) / 100,
    });
    if (more || [...this.layers].some((layer) => layer.dirty && layer.visible)) this.wake();
    else this.looping = false;
  };

  private draw(renderer: ShaderRenderer, layer: Layer, animated: boolean) {
    if (!layer.draw) return;
    const density = Math.max(1, window.devicePixelRatio || 1);
    const area = layer.width * layer.height;
    let ratio = (layer.ratio ?? this.zoom * density) * (animated ? this.quality : 1);
    const cap = animated ? MOVING_PIXELS : STILL_PIXELS;
    if (area * ratio * ratio > cap) ratio = Math.sqrt(cap / area);
    renderer.render(
      {
        draw: layer.draw,
        width: layer.width,
        height: layer.height,
        ratio: Math.max(0.05, ratio),
        time: shaderTime(layer.draw, this.elapsed),
      },
      layer.context,
    );
    layer.dirty = false;
  }

  /** Moving layers step their resolution down when drawing runs over budget, and back up when there's room. */
  private adapt(spent: number, moving: number) {
    if (!moving) return;
    if (spent > BUDGET_MS && this.quality > MIN_QUALITY) this.quality = Math.max(MIN_QUALITY, this.quality * 0.95);
    else if (spent < BUDGET_MS * 0.6 && this.quality < 1) this.quality = Math.min(1, this.quality * 1.02);
  }
}

export const shaderPlayer = new ShaderPlayer();

/**
 * One frame of a fill as a canvas of its own, for exports: `ratio` device pixels per CSS pixel, at `time` (u_time
 * seconds). Null without WebGL.
 */
export async function drawShaderFrame(
  draw: ShaderDraw,
  width: number,
  height: number,
  ratio: number,
  time: number,
): Promise<HTMLCanvasElement | null> {
  const renderer = shaderPlayer.gl();
  if (!renderer) return null;
  await renderer.prepare(draw);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return null;
  renderer.render({ draw, width, height, ratio, time }, context);
  return canvas;
}

/**
 * Replaces the shader layers in a copy of some canvas DOM with pictures of their current frame at `ratio`, so
 * exports that clone the DOM (which leaves canvases blank) draw them. `original` and `copy` are the same tree.
 */
export async function freezeShaderLayers(
  original: HTMLElement,
  copy: HTMLElement,
  ratio: number,
  time?: (draw: ShaderDraw) => number,
): Promise<void> {
  const sources = Array.from(original.querySelectorAll<HTMLCanvasElement>("canvas[data-shader-layer]"));
  const targets = Array.from(copy.querySelectorAll<HTMLCanvasElement>("canvas[data-shader-layer]"));
  await Promise.all(
    sources.map(async (source, i) => {
      const target = targets[i];
      const draw = shaderPlayer.drawFor(source);
      if (!target || !draw) return;
      const frame = await drawShaderFrame(
        draw,
        source.clientWidth,
        source.clientHeight,
        ratio,
        time ? time(draw) : shaderPlayer.timeFor(draw),
      );
      if (!frame) return;
      const image = document.createElement("img");
      image.setAttribute("data-shader-layer", "");
      image.style.cssText = target.style.cssText;
      image.src = frame.toDataURL("image/png");
      await image.decode().catch(() => {});
      target.replaceWith(image);
    }),
  );
  shaderPlayer.gl()?.trim();
}
