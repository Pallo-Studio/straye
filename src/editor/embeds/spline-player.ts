import { embedPosterTime, SPLINE_EVENTS, type SplineEmbed, type SplineVariableValue } from "@straye/doc";
import { useEffect, useState } from "react";
import { motionClock } from "../motion/clock";
import { EMBED_EVENT, type EmbedEventDetail } from "./embed-events";
import { planLiveScenes } from "./spline-live";
import {
  loadSplineRuntime,
  prepareSplineCanvas,
  readSplineContents,
  type SplineApp,
  type SplineContents,
  splineOptions,
} from "./spline-runtime";

// Plays every Spline embed on the canvas. Unlike Rive, the Spline runtime runs its own render loop, so this decides
// which scenes run and when:
//   - at most MAX_LIVE_SPLINE scenes play at once (spline-live.ts), each on a canvas of its own made here; the others
//     on screen show a poster with a click-to-play overlay, and a click gives that scene a place;
//   - a live scene runs while it is on screen, the tab is visible and Play motion is on (the motion clock), and holds
//     its frame otherwise (the runtime's stop and play);
//   - the scene loads with its starting variables and zoom, and later changes apply to it as they are made;
//   - its events (a mouseDown on an object, say) go out as a bubbling "straye:embed-event" from the layer, named
//     "mouseDown" and "mouseDown:<object>", which the prototype player turns into embedEvent triggers.
// Pictures (posters, exports, thumbnails) come from a fresh scene loaded off screen, one at a time, and held at its
// poster time (still), so the same settings always give the same moment whatever plays on screen.

/** What a layer shows besides the live scene, for its component. */
export type SplineLayerState = {
  /** On screen without a place to play: it shows its poster and a click-to-play overlay. */
  capped: boolean;
  /** A picture of the scene (its last frame, or a still), for when it isn't playing. */
  poster: string | null;
  loading: boolean;
  error: string | null;
};

type Layer = {
  id: number;
  order: number;
  box: HTMLElement;
  /** Where the live canvas goes: an element this player alone fills. */
  host: HTMLElement;
  nodeId: string;
  embed: SplineEmbed | null;
  app: SplineApp | null;
  canvas: HTMLCanvasElement | null;
  /** The settings the app loaded with, so a change applies to it or reloads it. */
  loaded: SplineEmbed | null;
  building: number;
  visible: boolean;
  pinned: number;
  /** In the prototype player, in front of the canvas (spline-live.ts). */
  front: boolean;
  state: SplineLayerState;
  listeners: Set<() => void>;
  /** A pending warm-up of the layer's still (warm). */
  warming: ReturnType<typeof setTimeout> | null;
};

export type SplineStats = { layers: number; live: number; capped: number; playing: number };

/** Stills kept, newest last. */
const MAX_STILLS = 24;

/** How long after a scene loads, or its settings last change, its still is made ahead of need. */
const WARM_AFTER_MS = 1500;

/** How long a still waits for its scene to load before it gives up. */
const STILL_TIMEOUT_MS = 20_000;

/** The parts of an embed that need the scene loaded again when they change. */
const sceneKey = (embed: SplineEmbed) => embed.scene;

class SplinePlayer {
  private layers = new Set<Layer>();
  private byBox = new Map<HTMLElement, Layer>();
  private next = 0;
  private clicks = 0;
  private unsubscribe: (() => void) | null = null;
  private stills = new Map<string, Promise<string | null>>();
  private contents = new Map<string, Promise<SplineContents>>();
  /** Contents once read, for choices that can't wait. */
  private known = new Map<string, SplineContents>();
  /** Stills render one at a time: each is a WebGL context of its own while it lasts. */
  private queue: Promise<unknown> = Promise.resolve();
  readonly stats: SplineStats = { layers: 0, live: 0, capped: 0, playing: 0 };

  mount(box: HTMLElement, host: HTMLElement, nodeId: string, front = false) {
    const layer: Layer = {
      id: ++this.next,
      order: this.next,
      box,
      host,
      nodeId,
      embed: null,
      app: null,
      canvas: null,
      loaded: null,
      building: 0,
      visible: false,
      pinned: 0,
      front,
      state: { capped: false, poster: null, loading: false, error: null },
      listeners: new Set(),
      warming: null,
    };
    this.layers.add(layer);
    this.byBox.set(box, layer);
    this.unsubscribe ??= motionClock.subscribe(() => this.applyClock());
    if (typeof window !== "undefined")
      (window as unknown as { __strayeSplineStats?: SplineStats }).__strayeSplineStats = this.stats;
    const unwatch = motionClock.watch(box, (visible) => {
      layer.visible = visible;
      this.plan();
    });
    return {
      update: (embed: SplineEmbed | null) => this.update(layer, embed),
      play: () => this.play(layer),
      state: () => layer.state,
      subscribe: (listener: () => void) => {
        layer.listeners.add(listener);
        return () => {
          layer.listeners.delete(listener);
        };
      },
      dispose: () => {
        unwatch();
        if (layer.warming) clearTimeout(layer.warming);
        this.stop(layer, false);
        this.layers.delete(layer);
        this.byBox.delete(box);
        this.plan();
      },
    };
  }

  private setState(layer: Layer, patch: Partial<SplineLayerState>) {
    layer.state = { ...layer.state, ...patch };
    for (const listener of layer.listeners) listener();
  }

  private update(layer: Layer, embed: SplineEmbed | null) {
    layer.embed = embed;
    if (!embed) {
      this.stop(layer, false);
      this.setState(layer, { poster: null, error: null });
      this.plan();
      return;
    }
    const before = layer.loaded;
    if (layer.app && before && sceneKey(before) === sceneKey(embed)) {
      // Same scene: new variables and zoom apply to it, playback carrying on. A variable taken back to the scene's
      // own value needs the scene afresh: the runtime can't tell that value once it changed.
      const cleared = Object.keys(before.variables ?? {}).some((name) => !(name in (embed.variables ?? {})));
      if (!cleared) {
        const changed: Record<string, SplineVariableValue> = {};
        for (const [name, value] of Object.entries(embed.variables ?? {}))
          if (before.variables?.[name] !== value) changed[name] = value;
        if (Object.keys(changed).length) layer.app.setVariables(changed);
        if ((before.zoom ?? 1) !== (embed.zoom ?? 1)) layer.app.setZoom(embed.zoom ?? 1);
        layer.loaded = embed;
        this.warm(layer);
        return;
      }
    }
    if (layer.app) this.stop(layer, false);
    this.setState(layer, { poster: null, error: null });
    this.plan();
  }

  /** Click to play: this scene takes a place, from the scene that least needs it. */
  private play(layer: Layer) {
    layer.pinned = ++this.clicks;
    this.plan();
  }

  /** Starts and stops scenes to match the live-scene cap. */
  private plan() {
    const candidates = [...this.layers]
      .filter((layer) => layer.embed && !layer.state.error)
      .map((layer) => ({
        id: layer.id,
        visible: layer.visible,
        live: !!layer.app,
        pinned: layer.pinned,
        order: layer.order,
        front: layer.front,
      }));
    const live = planLiveScenes(candidates);
    for (const layer of this.layers) {
      const wanted = live.has(layer.id);
      // A scene still waiting for its runtime has a canvas and no app yet: stopping it stops it starting.
      if (!wanted && (layer.app || layer.canvas)) this.stop(layer, true);
      if (wanted && !layer.app && layer.embed) void this.start(layer);
      const capped = !!layer.embed && layer.visible && !wanted && !layer.state.error;
      if (capped !== layer.state.capped) this.setState(layer, { capped });
      if (capped && !layer.state.poster && layer.embed) void this.posterFor(layer, layer.embed);
    }
    this.applyClock();
  }

  /**
   * Makes the layer's still ahead of need, a moment after its scene loads or its settings change: a still loads the
   * scene afresh and waits for its poster time, a few seconds each, and leaving the file waits only 2.5 s for its
   * thumbnail (routes/file.$fileId.tsx). Stills are made one at a time and kept, so this costs one load per change.
   */
  private warm(layer: Layer) {
    if (layer.warming) clearTimeout(layer.warming);
    layer.warming = setTimeout(() => {
      layer.warming = null;
      const embed = layer.embed;
      if (!embed || !this.layers.has(layer)) return;
      void this.still(embed, layer.box.clientWidth, layer.box.clientHeight);
    }, WARM_AFTER_MS);
  }

  /** A poster for a scene that can't play: a still of it, made off screen. */
  private async posterFor(layer: Layer, embed: SplineEmbed) {
    const width = layer.box.clientWidth;
    const height = layer.box.clientHeight;
    const picture = await this.still(embed, width, height);
    if (picture && layer.embed === embed && !layer.app && !layer.state.poster)
      this.setState(layer, { poster: picture });
  }

  private async start(layer: Layer) {
    const embed = layer.embed;
    if (!embed) return;
    const build = ++layer.building;
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    canvas.style.cssText = "position: absolute; inset: 0; width: 100%; height: 100%; display: block;";
    layer.canvas = canvas;
    layer.host.replaceChildren(canvas);
    this.setState(layer, { loading: true, error: null });
    try {
      const runtime = await loadSplineRuntime();
      if (layer.building !== build) return;
      prepareSplineCanvas(canvas);
      const app = new runtime.Application(canvas, splineOptions());
      layer.app = app;
      this.listen(layer, app);
      await app.load(embed.scene, embed.variables);
      if (layer.building !== build) return;
      if (embed.zoom !== undefined) app.setZoom(embed.zoom);
      layer.loaded = embed;
      const read = readSplineContents(app);
      this.contents.set(embed.scene, Promise.resolve(read));
      this.known.set(embed.scene, read);
      this.setState(layer, { loading: false, poster: null });
      layer.box.removeAttribute("data-embed-error");
      this.applyClock();
      this.warm(layer);
    } catch (error) {
      if (layer.building !== build) return;
      const message = error instanceof Error ? error.message : String(error);
      this.stop(layer, false);
      layer.box.setAttribute("data-embed-error", message);
      this.setState(layer, { loading: false, error: message });
      this.plan();
    }
  }

  /** Ends a scene, freeing its WebGL context. `keepFrame` keeps its last frame as the poster. */
  private stop(layer: Layer, keepFrame: boolean) {
    layer.building++;
    const { app, canvas } = layer;
    if (keepFrame && canvas && layer.loaded && canvas.width > 0) {
      try {
        this.setState(layer, { poster: canvas.toDataURL("image/png") });
      } catch {
        // A canvas that can't be read keeps whatever poster it had.
      }
    }
    try {
      app?.dispose();
    } catch {
      // Already gone.
    }
    canvas?.remove();
    layer.app = null;
    layer.canvas = null;
    layer.loaded = null;
    if (layer.state.loading) this.setState(layer, { loading: false });
  }

  /**
   * The scene's events, sent out from the layer for prototypes. Registered before the scene loads: its start event
   * fires while load() runs, so a listener added after it never hears one. Events the scene doesn't define never
   * fire; "rendered" (every frame) isn't a prototype's business.
   */
  private listen(layer: Layer, app: SplineApp) {
    for (const name of SPLINE_EVENTS) {
      if (name === "rendered") continue;
      app.addEventListener(name, (event) => {
        if (layer.app !== app) return;
        const target = event?.target?.name;
        for (const reported of target ? [`${name}:${target}`, name] : [name]) {
          const detail: EmbedEventDetail = {
            nodeId: layer.nodeId,
            name: reported,
            properties: target ? { object: target, id: event.target.id } : {},
          };
          layer.box.dispatchEvent(new CustomEvent(EMBED_EVENT, { bubbles: true, detail }));
        }
      });
    }
  }

  /** Runs live scenes while they are on screen and motion plays; holds them otherwise. */
  private applyClock() {
    let playing = 0;
    let live = 0;
    let capped = 0;
    for (const layer of this.layers) {
      if (layer.state.capped) capped++;
      if (!layer.app || !layer.loaded) continue;
      live++;
      const run = layer.visible && motionClock.playing;
      if (run) playing++;
      if (run && layer.app.isStopped) layer.app.play();
      else if (!run && !layer.app.isStopped) layer.app.stop();
    }
    Object.assign(this.stats, { layers: this.layers.size, live, capped, playing });
  }

  /**
   * Sets a variable on the scene drawn in `box` (a value), or emits one of its events ("mouseDown:Cube", no value).
   * False when the scene isn't playing or has no such variable or event.
   */
  setInput(box: HTMLElement, input: string, value?: SplineVariableValue): boolean {
    const layer = this.byBox.get(box);
    const app = layer?.app;
    if (!layer || !app || !layer.loaded) return false;
    if (value !== undefined) {
      if (!(input in (app.getVariables() ?? {}))) return false;
      app.setVariable(input, value);
      return true;
    }
    const split = input.indexOf(":");
    if (split <= 0) return false;
    const event = input.slice(0, split) as Parameters<SplineApp["emitEvent"]>[0];
    const object = input.slice(split + 1);
    const defined = ((app.getSplineEvents() ?? {}) as Record<string, Record<string, unknown>>)[event];
    if (!defined) return false;
    const found = app.findObjectByName(object) ?? app.findObjectById(object);
    if (!found || !(found.uuid in defined)) return false;
    app.emitEvent(event, found.uuid);
    return true;
  }

  /** The variables the scene drawn in `box` has now, when it plays. */
  variablesOf(box: HTMLElement): Record<string, SplineVariableValue> | null {
    const app = this.byBox.get(box)?.app;
    return app ? { ...(app.getVariables() ?? {}) } : null;
  }

  /** What a scene holds (variables, events), from a scene playing it, else read once off screen. */
  sceneContents(scene: string): Promise<SplineContents> {
    let found = this.contents.get(scene);
    if (!found) {
      found = this.offscreen({ kind: "spline", scene }, 400, 300, async (app) => readSplineContents(app), 0);
      this.contents.set(scene, found);
      found.then((read) => this.known.set(scene, read)).catch(() => {});
      found.catch(() => {
        if (this.contents.get(scene) === found) this.contents.delete(scene);
      });
    }
    return found;
  }

  /** A scene's contents if they were read already, for choices that can't wait (a new action's first variable). */
  knownContents(scene: string): SplineContents | null {
    return this.known.get(scene) ?? null;
  }

  /**
   * A picture of `embed` at its poster time (or `ms` after it loads), `width` by `height` CSS pixels at the screen's
   * density, from a fresh scene loaded off screen. Null when it can't be drawn. Made once per settings and size.
   */
  still(embed: SplineEmbed, width: number, height: number, ms?: number): Promise<string | null> {
    const at = ms ?? embedPosterTime(embed);
    const key = JSON.stringify([embed.scene, embed.variables ?? null, embed.zoom ?? 1, at, width, height]);
    let found = this.stills.get(key);
    if (!found) {
      found = this.offscreen(embed, width, height, async (_, canvas) => canvas.toDataURL("image/png"), at).catch(
        () => null,
      );
      this.stills.set(key, found);
      // The oldest go first: each is a PNG of the layer's size, and every change of settings makes another.
      for (const old of this.stills.keys()) {
        if (this.stills.size <= MAX_STILLS) break;
        this.stills.delete(old);
      }
    }
    return found;
  }

  /**
   * The still of the embed drawn in `box`, for exports (null when nothing can be drawn). The embed is read from the
   * box itself (data-spline), so a layer mounted just now for a picture (a thumbnail mounts off-screen frames)
   * draws before the player has taken it in.
   */
  stillOf(box: HTMLElement): Promise<string | null> {
    const layer = this.byBox.get(box);
    let embed: SplineEmbed | null = layer?.embed ?? null;
    if (!embed) {
      try {
        const raw = JSON.parse(box.getAttribute("data-spline") ?? "null") as SplineEmbed | null;
        embed = raw?.kind === "spline" && typeof raw.scene === "string" ? raw : null;
      } catch {
        embed = null;
      }
    }
    if (!embed) return Promise.resolve(null);
    return this.still(embed, box.clientWidth, box.clientHeight).then(
      (picture) => picture ?? layer?.state.poster ?? null,
    );
  }

  /** Loads a scene on a canvas off screen, waits `ms` after it loads, holds it, reads it, and lets it go. */
  private offscreen<T>(
    embed: SplineEmbed,
    width: number,
    height: number,
    read: (app: SplineApp, canvas: HTMLCanvasElement) => Promise<T>,
    ms: number,
  ): Promise<T> {
    const run = async () => {
      const runtime = await loadSplineRuntime();
      const frame = document.createElement("div");
      frame.setAttribute("aria-hidden", "true");
      frame.style.cssText = `position: fixed; left: -100000px; top: 0; width: ${Math.max(1, Math.round(width))}px; height: ${Math.max(1, Math.round(height))}px; pointer-events: none; contain: strict;`;
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "width: 100%; height: 100%; display: block;";
      frame.appendChild(canvas);
      document.body.appendChild(frame);
      prepareSplineCanvas(canvas);
      const app = new runtime.Application(canvas, splineOptions());
      try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          app.load(embed.scene, embed.variables),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("The Spline scene took too long to load.")), STILL_TIMEOUT_MS);
          }),
        ]).finally(() => clearTimeout(timer));
        if (embed.zoom !== undefined) app.setZoom(embed.zoom);
        // At least one frame drawn, then the poster time on.
        await new Promise((resolve) => setTimeout(resolve, Math.max(50, ms)));
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        app.stop();
        return await read(app, canvas);
      } finally {
        try {
          app.dispose();
        } catch {
          // Already gone.
        }
        frame.remove();
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }
}

export const splinePlayer = new SplinePlayer();

/** A scene's variables and events for panels, null while they load (with the reason in `error` when they can't). */
export function useSplineContents(scene: string | undefined): {
  contents: SplineContents | null;
  error: string | null;
} {
  const [state, setState] = useState<{ scene: string; contents: SplineContents | null; error: string | null } | null>(
    null,
  );
  useEffect(() => {
    if (!scene) return;
    let live = true;
    splinePlayer.sceneContents(scene).then(
      (contents) => live && setState({ scene, contents, error: null }),
      (error: unknown) =>
        live && setState({ scene, contents: null, error: error instanceof Error ? error.message : String(error) }),
    );
    return () => {
      live = false;
    };
  }, [scene]);
  return state && state.scene === scene ? state : { contents: null, error: null };
}
