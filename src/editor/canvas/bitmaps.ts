import type { EditorStore } from "../store";
import { BITMAP_BELOW_ZOOM } from "./board-plan";

// Pictures of artboards for low zoom (board-plan.ts): each drawn once per content version of its artboard (the
// layout cache's version, which every edit inside it moves) and per canvas epoch (token values) and preview mode, from the
// artboard's live DOM, with modern-screenshot, at a quarter of its size. One is drawn at a time, when the browser is
// idle, so zooming out stays smooth while they fill in; until an artboard's picture is ready it stays live.

/** Pictures are drawn at this scale: sharp up to 25% zoom on a 1x screen, where artboards go live again. */
const SCALE = 0.25;
/** How long the camera must have been still before a picture is drawn. */
const CAMERA_REST_MS = 250;
/**
 * How long after the person last pressed, moved a pressed pointer, scrolled or typed before a picture is drawn.
 * Drawing one blocks the page for a few hundred milliseconds on a busy artboard and can't be split, so it never
 * starts while someone is dragging, drawing or typing: only in the pauses.
 */
const INPUT_REST_MS = 800;
/** Bigger artboards are drawn smaller, so no picture holds more than this many pixels. */
const MAX_PIXELS = 1600 * 1600;

type Picture = { key: string; url: string };

export class BoardPictures {
  private readonly pictures = new Map<string, Picture>();
  private readonly queue = new Set<string>();
  /** Artboards to mount for a moment so every layer's box is read (paints-outside.ts exact). */
  private readonly toMeasure = new Set<string>();
  private readonly measures = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private running = false;
  private disposed = false;

  /** When the camera last moved: pictures wait for it to rest, so drawing one never lands in the middle of a pan. */
  private cameraMovedAt = 0;
  /** When the person last gave input, and whether a pointer is pressed now. */
  private inputAt = 0;
  private pressed = false;
  private readonly unlisten: () => void;

  constructor(private readonly store: EditorStore) {
    const offCamera = store.subscribeField("camera", () => {
      this.cameraMovedAt = performance.now();
    });
    const note = () => {
      this.inputAt = performance.now();
    };
    const down = () => {
      this.pressed = true;
      note();
    };
    const up = () => {
      this.pressed = false;
      note();
    };
    const move = (event: PointerEvent) => {
      if (event.buttons) note();
    };
    const options = { capture: true, passive: true } as const;
    window.addEventListener("pointerdown", down, options);
    window.addEventListener("pointerup", up, options);
    window.addEventListener("pointercancel", up, options);
    window.addEventListener("pointermove", move, options);
    window.addEventListener("wheel", note, options);
    window.addEventListener("keydown", note, options);
    this.unlisten = () => {
      offCamera();
      window.removeEventListener("pointerdown", down, options);
      window.removeEventListener("pointerup", up, options);
      window.removeEventListener("pointercancel", up, options);
      window.removeEventListener("pointermove", move, options);
      window.removeEventListener("wheel", note, options);
      window.removeEventListener("keydown", note, options);
    };
  }

  private key(id: string): string {
    return `${this.store.layout.version(id)}:${this.store.layout.epoch}:${this.store.view.preview}`;
  }

  /** The picture of an artboard as it is now, if one has been drawn. */
  current(id: string): string | undefined {
    const picture = this.pictures.get(id);
    return picture && picture.key === this.key(id) ? picture.url : undefined;
  }

  /** Asks for a picture of a mounted artboard, drawn when the browser is next idle. */
  request(id: string) {
    if (this.disposed || this.current(id)) return;
    this.queue.add(id);
    this.pump();
  }

  /** How many times an artboard has been measured: where it paints is worked out again after each. */
  measured(id: string): number {
    return this.measures.get(id) ?? 0;
  }

  /** Asks for every layer of an artboard to be measured when the browser is next idle, as pictures are drawn. */
  measure(id: string) {
    if (this.disposed) return;
    this.toMeasure.add(id);
    this.pump();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose() {
    this.disposed = true;
    this.unlisten();
    this.queue.clear();
    this.toMeasure.clear();
    for (const picture of this.pictures.values()) URL.revokeObjectURL(picture.url);
    this.pictures.clear();
  }

  private pump() {
    if (this.running || (!this.queue.size && !this.toMeasure.size)) return;
    this.running = true;
    const idle =
      typeof requestIdleCallback === "function"
        ? (fn: () => void) => requestIdleCallback(fn, { timeout: 500 })
        : (fn: () => void) => setTimeout(fn, 16);
    idle(() => {
      if (this.moving()) {
        this.running = false;
        setTimeout(() => this.pump(), CAMERA_REST_MS);
        return;
      }
      void (this.toMeasure.size ? this.measureNext() : this.drawNext()).finally(() => {
        this.running = false;
        this.pump();
      });
    });
  }

  private async drawNext() {
    const [id] = this.queue;
    if (id === undefined) return;
    this.queue.delete(id);
    if (this.disposed || this.current(id) || !this.store.node(id)) return;
    // Zoomed back in: pictures aren't drawn any more, and the ones asked for are dropped until zooming out again.
    if (this.store.view.camera.zoom >= BITMAP_BELOW_ZOOM) {
      this.queue.clear();
      return;
    }
    // An artboard drawn as a placeholder is mounted just long enough to take its picture.
    const release = await this.store.mounted([id]);
    try {
      // The camera moved while it mounted: the picture waits (drawing one takes a frame or more).
      if (this.moving()) this.queue.add(id);
      else await this.draw(id);
    } finally {
      release();
    }
  }

  private async measureNext() {
    const [id] = this.toMeasure;
    if (id === undefined) return;
    this.toMeasure.delete(id);
    if (this.disposed || !this.store.node(id)) return;
    const release = await this.store.mounted([id]);
    try {
      // Read once the frame that mounted it is drawn: the layout cache keeps boxes only from a DOM that is current.
      await new Promise((done) => requestAnimationFrame(done));
      if (this.moving() || !this.store.layout.fresh(id)) {
        this.toMeasure.add(id);
        return;
      }
      const stack = [...this.store.childIds(id)];
      for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
        this.store.rect(next);
        for (const child of this.store.childIds(next)) stack.push(child);
      }
      this.measures.set(id, this.measured(id) + 1);
    } finally {
      release();
    }
    if (!this.disposed) for (const listener of this.listeners) listener();
  }

  /** Whether drawing a picture now would land in the middle of something the person is doing. */
  private moving(): boolean {
    const now = performance.now();
    return this.pressed || now - this.cameraMovedAt < CAMERA_REST_MS || now - this.inputAt < INPUT_REST_MS;
  }

  private async draw(id: string) {
    const element = this.store.elements.get(id);
    if (!element?.isConnected) return;
    const key = this.key(id);
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    if (!width || !height) return;
    const scale = Math.min(SCALE, Math.sqrt(MAX_PIXELS / (width * height)));
    const [{ domToBlob }] = await Promise.all([import("modern-screenshot"), document.fonts?.ready]);
    const { copy, dispose } = isolate(element, width, height);
    let blob: Blob | null = null;
    try {
      // No fonts embedded: at a quarter of the size and below, text is a few pixels tall, and embedding fetches every
      // font the artboard uses for each picture.
      blob = await domToBlob(copy, { width, height, scale, type: "image/png", font: false });
    } catch {
      // A picture that can't be drawn (a cross-origin image) leaves the artboard live.
      blob = null;
    } finally {
      dispose();
    }
    // Edited while it was drawn: this picture is already out of date.
    if (!blob || this.disposed || key !== this.key(id)) return;
    const old = this.pictures.get(id);
    if (old) URL.revokeObjectURL(old.url);
    this.pictures.set(id, { key, url: URL.createObjectURL(blob) });
    for (const listener of this.listeners) listener();
  }
}

/** A copy of an artboard outside the canvas, in a host carrying the world's tokens and base type but not its zoom. */
function isolate(element: HTMLElement, width: number, height: number): { copy: HTMLElement; dispose: () => void } {
  const world = element.closest<HTMLElement>("[data-world]");
  const host = document.createElement("div");
  host.style.cssText = world?.style.cssText ?? "";
  host.style.transform = "none";
  host.style.position = "fixed";
  host.style.left = "-100000px";
  host.style.top = "0";
  host.style.pointerEvents = "none";
  const copy = element.cloneNode(true) as HTMLElement;
  copy.style.position = "relative";
  copy.style.left = "0";
  copy.style.top = "0";
  copy.style.width = `${width}px`;
  copy.style.height = `${height}px`;
  copy.style.contentVisibility = "visible";
  host.appendChild(copy);
  document.body.appendChild(host);
  return { copy, dispose: () => host.remove() };
}
