import type { EditorStore } from "../store";
import { BITMAP_BELOW_ZOOM } from "./board-plan";
import { rasterBoard } from "./board-raster";

// Pictures of artboards for low zoom (board-plan.ts): each drawn once per content version of its artboard (the
// layout cache's version, which every edit inside it moves) and per canvas epoch (token values) and preview mode, from the
// doc (board-raster.ts), at a quarter of its size, whether or not the artboard is mounted. One is drawn at a time, when
// the browser is idle, so zooming out stays smooth while they fill in; until an artboard's picture is ready it stays live.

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

/** How long a replaced picture's URL stays valid, for an image still showing it until the canvas draws the new one. */
const REVOKE_AFTER_MS = 2_000;

/** Whether two picture keys (version:epoch:preview) are of the same look: the same tokens and preview mode. */
export function sameLook(a: string, b: string): boolean {
  return a.slice(a.indexOf(":")) === b.slice(b.indexOf(":"));
}

export class BoardPictures {
  private readonly pictures = new Map<string, Picture>();
  private readonly queue = new Set<string>();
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

  /**
   * The last picture drawn of an artboard in the canvas's current look (tokens and preview mode), even if its layers
   * have been edited since: what covers an artboard someone else is working on while the camera moves
   * (board-plan.ts covered). A picture of another look is never answered.
   */
  last(id: string): string | undefined {
    const picture = this.pictures.get(id);
    return picture && sameLook(picture.key, this.key(id)) ? picture.url : undefined;
  }

  /** Asks for a picture of a mounted artboard, drawn when the browser is next idle. */
  request(id: string) {
    if (this.disposed || this.current(id)) return;
    this.queue.add(id);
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
    for (const picture of this.pictures.values()) URL.revokeObjectURL(picture.url);
    this.pictures.clear();
  }

  private pump() {
    if (this.running || !this.queue.size) return;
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
      void this.drawNext().finally(() => {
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
    await this.draw(id);
  }

  /** Whether drawing a picture now would land in the middle of something the person is doing. */
  private moving(): boolean {
    const now = performance.now();
    return this.pressed || now - this.cameraMovedAt < CAMERA_REST_MS || now - this.inputAt < INPUT_REST_MS;
  }

  /** An artboard's size before any turn: as it is drawn when it is mounted, else its box. */
  private sizeOf(id: string): { width: number; height: number } | null {
    const element = this.store.elements.get(id);
    if (element?.isConnected && element.offsetWidth && element.offsetHeight)
      return { width: element.offsetWidth, height: element.offsetHeight };
    return this.store.rect(id);
  }

  private async draw(id: string) {
    const size = this.sizeOf(id);
    if (!size?.width || !size.height) return;
    const key = this.key(id);
    const { width, height } = size;
    const scale = Math.min(SCALE, Math.sqrt(MAX_PIXELS / (width * height)));
    let blob: Blob | null = null;
    try {
      // No fonts embedded: at a quarter of the size and below, text is a few pixels tall, and embedding fetches every
      // font the artboard uses for each picture.
      blob = await rasterBoard(this.store, id, width, height, scale);
    } catch {
      // A picture that can't be drawn leaves the artboard live, or as its box.
      blob = null;
    }
    if (!blob || this.disposed) return;
    const old = this.pictures.get(id);
    // Kept even when it was edited while drawn, as the artboard's last picture (last); current() won't answer it.
    this.pictures.set(id, { key, url: URL.createObjectURL(blob) });
    for (const listener of this.listeners) listener();
    // The old one may still be on screen until the canvas has drawn the new one: let go once it has.
    if (old) setTimeout(() => URL.revokeObjectURL(old.url), REVOKE_AFTER_MS);
  }
}
