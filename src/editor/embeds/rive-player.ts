import type * as rc from "@rive-app/canvas/rive_advanced.mjs";
import { embedPosterTime, type RiveEmbed } from "@straye/doc";
import { type RiveScene, riveScene, riveStill, type SceneEvent } from "~/lib/rive-scene";
import { motionClock } from "../motion/clock";
import { EMBED_EVENT, type EmbedEventDetail } from "./embed-events";
import { loadRiveRuntime, riveFile } from "./rive-runtime";

// Plays every Rive embed on the canvas from one requestAnimationFrame loop, on the one motion clock (motion/clock.ts)
// that shaders, video and CSS animations follow:
//   - a layer plays while it is on screen (the clock's IntersectionObserver), the tab is visible and Play motion is
//     on; otherwise it holds its frame, and the loop stops when nothing plays;
//   - each layer draws at the canvas zoom times the screen's density, capped in pixels, so zooming in stays sharp;
//   - each layer is its own scene (artboard and state machine) of a file decoded once for all of them (riveFile).
// Events the state machine reports go out as a bubbling "straye:embed-event" DOM event from the layer's canvas,
// which the prototype player turns into embedEvent triggers.

/** Most pixels one layer draws with. */
const MAX_PIXELS = 3_000_000;

/** The DOM event a layer sends for each event its state machine reports (embed-events.ts). */
export { EMBED_EVENT, type EmbedEventDetail };

type Layer = {
  canvas: HTMLCanvasElement;
  nodeId: string;
  embed: RiveEmbed | null;
  /** The file this layer holds, and the scene playing it. */
  handle: { asset: string; file: Promise<rc.File>; release: () => void } | null;
  scene: RiveScene | null;
  renderer: rc.WrappedRenderer | null;
  /** A scene being built: a newer embed replaces it. */
  building: number;
  visible: boolean;
  dirty: boolean;
  width: number;
  height: number;
  error: string | null;
};

export type RiveStats = { layers: number; playing: number; frames: number; paused: boolean };

/** The parts of an embed that need a new scene when they change; anything else applies to the one playing. */
const sceneKey = (embed: RiveEmbed) =>
  JSON.stringify([embed.asset, embed.artboard ?? null, embed.stateMachine ?? null, embed.animation ?? null]);

class RivePlayer {
  private layers = new Set<Layer>();
  private byCanvas = new Map<HTMLCanvasElement, Layer>();
  private frame: number | null = null;
  private last = 0;
  private zoom = 1;
  private resize: ResizeObserver | null = null;
  private seen = new Map<string, Set<string>>();
  private seenListeners = new Set<() => void>();
  private unsubscribe: (() => void) | null = null;
  /** The runtime, once a layer has loaded it: frames are resolved through it. */
  private runtime: rc.RiveCanvas | null = null;
  readonly stats: RiveStats = { layers: 0, playing: 0, frames: 0, paused: false };

  mount(canvas: HTMLCanvasElement, nodeId: string) {
    const layer: Layer = {
      canvas,
      nodeId,
      embed: null,
      handle: null,
      scene: null,
      renderer: null,
      building: 0,
      visible: false,
      dirty: true,
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      error: null,
    };
    this.layers.add(layer);
    this.byCanvas.set(canvas, layer);
    this.unsubscribe ??= motionClock.subscribe(() => this.wake());
    if (typeof window !== "undefined") (window as unknown as { __strayeRive?: RiveStats }).__strayeRive = this.stats;
    const unwatch = motionClock.watch(canvas, (visible) => {
      layer.visible = visible;
      if (visible) layer.dirty = true;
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
    this.resize.observe(canvas);
    return {
      update: (embed: RiveEmbed | null) => this.update(layer, embed),
      dispose: () => {
        this.layers.delete(layer);
        this.byCanvas.delete(canvas);
        unwatch();
        this.resize?.unobserve(canvas);
        this.teardown(layer);
        this.stats.layers = this.layers.size;
      },
    };
  }

  private teardown(layer: Layer) {
    layer.building++;
    layer.scene?.dispose();
    (layer.renderer as { delete?: () => void } | null)?.delete?.();
    layer.scene = null;
    layer.renderer = null;
    layer.handle?.release();
    layer.handle = null;
  }

  private update(layer: Layer, embed: RiveEmbed | null) {
    const before = layer.embed;
    layer.embed = embed;
    layer.dirty = true;
    this.stats.layers = this.layers.size;
    if (!embed) {
      this.teardown(layer);
      return;
    }
    // An input taken back to the file's own value needs the scene afresh; the runtime can't tell that value.
    const cleared = Object.keys(before?.inputs ?? {}).some((name) => !(name in (embed.inputs ?? {})));
    if (before && layer.scene && sceneKey(before) === sceneKey(embed) && !cleared) {
      // Same scene: its layout and new starting inputs apply to it as they change, playback carrying on.
      layer.scene.setLayout(embed.fit, embed.alignment);
      for (const [name, value] of Object.entries(embed.inputs ?? {}))
        if (before.inputs?.[name] !== value) layer.scene.setInput(name, value);
      this.settle(layer);
      this.wake();
      return;
    }
    this.teardown(layer);
    const build = ++layer.building;
    layer.canvas.setAttribute("data-embed-state", "loading");
    const handle = { asset: embed.asset, ...riveFile(embed.asset) };
    layer.handle = handle;
    void Promise.all([loadRiveRuntime(), handle.file])
      .then(([runtime, file]) => {
        if (layer.building !== build || !this.layers.has(layer)) return;
        this.runtime = runtime;
        layer.scene = riveScene(runtime, file, embed);
        layer.renderer = runtime.makeRenderer(layer.canvas);
        layer.error = null;
        layer.scene.advance(0);
        layer.dirty = true;
        layer.canvas.setAttribute("data-embed-state", "live");
        this.wake();
      })
      .catch((error: unknown) => {
        if (layer.building !== build) return;
        layer.error = error instanceof Error ? error.message : String(error);
        layer.canvas.setAttribute("data-embed-error", layer.error);
        layer.canvas.setAttribute("data-embed-state", "error");
      });
  }

  /** While paused, an input change still shows: the state machine takes it without time passing. */
  private settle(layer: Layer) {
    if (!layer.scene || this.playing(layer)) return;
    this.report(layer, layer.scene.advance(0));
    layer.dirty = true;
  }

  private playing(layer: Layer): boolean {
    return layer.visible && motionClock.playing && !!layer.scene;
  }

  /** The canvas zoom: layers draw at it, so zooming in stays sharp. */
  setZoom(zoom: number) {
    if (zoom === this.zoom) return;
    this.zoom = zoom;
    for (const layer of this.layers) layer.dirty = true;
    this.wake();
  }

  /** Sets a number or boolean input on the layer drawn on `canvas`, or fires a trigger (no value). */
  setInput(canvas: HTMLCanvasElement, name: string, value?: number | boolean): boolean {
    const layer = this.byCanvas.get(canvas);
    if (!layer?.scene) return false;
    const done = layer.scene.setInput(name, value);
    if (done) {
      this.settle(layer);
      this.wake();
    }
    return done;
  }

  /** The inputs of the layer drawn on `canvas` as they are now. */
  inputsOf(canvas: HTMLCanvasElement) {
    return this.byCanvas.get(canvas)?.scene?.inputs() ?? [];
  }

  /** A pointer on a layer's canvas (present mode), in client coordinates, for the state machine's listeners. */
  pointer(canvas: HTMLCanvasElement, kind: "down" | "move" | "up" | "exit", clientX: number, clientY: number) {
    const layer = this.byCanvas.get(canvas);
    if (!layer?.scene) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = ((clientX - rect.left) / rect.width) * canvas.width;
    const y = ((clientY - rect.top) / rect.height) * canvas.height;
    layer.scene.pointer(kind, x, y, canvas.width, canvas.height);
    this.settle(layer);
    this.wake();
  }

  /** Event names layers playing `asset` have reported, for the prototype panel's suggestions. */
  eventsSeen(asset: string): string[] {
    return [...(this.seen.get(asset) ?? [])];
  }

  subscribeEvents(listener: () => void): () => void {
    this.seenListeners.add(listener);
    return () => {
      this.seenListeners.delete(listener);
    };
  }

  private report(layer: Layer, events: SceneEvent[]) {
    if (!events.length || !layer.embed) return;
    let seen = this.seen.get(layer.embed.asset);
    if (!seen) {
      seen = new Set();
      this.seen.set(layer.embed.asset, seen);
    }
    let added = false;
    for (const event of events) {
      if (!seen.has(event.name)) {
        seen.add(event.name);
        added = true;
      }
      const detail: EmbedEventDetail = { nodeId: layer.nodeId, name: event.name, properties: event.properties };
      layer.canvas.dispatchEvent(new CustomEvent(EMBED_EVENT, { bubbles: true, detail }));
    }
    if (added) for (const listener of this.seenListeners) listener();
  }

  /**
   * A picture of the layer drawn on `canvas` at its poster time (embedPosterTime), `ratio` device pixels per CSS
   * pixel, from a fresh scene: the same moment gives the same picture whatever is on screen. Null before it loads.
   */
  async still(canvas: HTMLCanvasElement, ratio: number, ms?: number): Promise<HTMLCanvasElement | null> {
    const layer = this.byCanvas.get(canvas);
    if (!layer?.embed || !layer.handle) return null;
    const embed = layer.embed;
    try {
      const [runtime, file] = await Promise.all([loadRiveRuntime(), layer.handle.file]);
      return riveStill(
        runtime,
        file,
        embed,
        document.createElement("canvas"),
        canvas.clientWidth,
        canvas.clientHeight,
        ratio,
        ms ?? embedPosterTime(embed),
        riveScene,
      );
    } catch {
      return null;
    }
  }

  /**
   * A video export's view of the layer drawn on `canvas`: a scene of its own, played from the start and stepped on to
   * each frame's moment at 60 steps a second, drawn at `ratio`. Null before the layer has loaded.
   */
  async stepper(
    canvas: HTMLCanvasElement,
    ratio: number,
  ): Promise<{ at(seconds: number): HTMLCanvasElement; dispose(): void } | null> {
    const layer = this.byCanvas.get(canvas);
    if (!layer?.embed || !layer.handle) return null;
    const embed = layer.embed;
    const [runtime, file] = await Promise.all([loadRiveRuntime(), layer.handle.file]).catch(() => [null, null]);
    if (!runtime || !file) return null;
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    out.height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    const scene = riveScene(runtime, file, embed);
    const renderer = runtime.makeRenderer(out);
    scene.advance(0);
    let played = 0;
    return {
      at(seconds) {
        let left = Math.max(0, seconds - played);
        while (left > 1e-9) {
          const dt = Math.min(1 / 60, left);
          scene.advance(dt);
          left -= dt;
        }
        played = Math.max(played, seconds);
        scene.draw(renderer, out.width, out.height, ratio);
        runtime.resolveAnimationFrame();
        return out;
      },
      dispose() {
        (renderer as { delete?: () => void }).delete?.();
        scene.dispose();
      },
    };
  }

  private wake() {
    if (this.frame !== null || typeof requestAnimationFrame !== "function") return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.frame = null;
    // Real time between frames, capped so a stall doesn't jump the graphic ahead.
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    let playing = 0;
    let dirty = false;
    for (const layer of this.layers) {
      if (!layer.scene || !layer.renderer || !layer.visible) continue;
      if (this.playing(layer)) {
        playing++;
        this.report(layer, layer.scene.advance(dt));
        layer.dirty = true;
      }
      if (!layer.dirty) continue;
      this.draw(layer);
      dirty = true;
    }
    if (dirty) {
      // The canvas renderer queues its draws until the frame is resolved.
      this.runtime?.resolveAnimationFrame();
      this.stats.frames++;
    }
    this.stats.playing = playing;
    this.stats.paused = !motionClock.playing;
    if (playing > 0) this.wake();
  };

  private draw(layer: Layer) {
    if (!layer.scene || !layer.renderer || layer.width <= 0 || layer.height <= 0) return;
    const density = Math.max(1, window.devicePixelRatio || 1);
    const area = layer.width * layer.height;
    let ratio = this.zoom * density;
    if (area * ratio * ratio > MAX_PIXELS) ratio = Math.sqrt(MAX_PIXELS / area);
    ratio = Math.max(0.05, ratio);
    const width = Math.max(1, Math.round(layer.width * ratio));
    const height = Math.max(1, Math.round(layer.height * ratio));
    if (layer.canvas.width !== width) layer.canvas.width = width;
    if (layer.canvas.height !== height) layer.canvas.height = height;
    layer.scene.draw(layer.renderer, width, height, ratio);
    layer.dirty = false;
  }
}

export const rivePlayer = new RivePlayer();
