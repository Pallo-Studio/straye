import { type NodeData, px } from "@straye/doc";
import type { Rect } from "./store";

// Where layers are on the canvas, in world units, kept between frames. Overlays (selection, handles, hover, guides,
// distances, artboard labels) used to read every box from the DOM on every layout tick, which during a drag forced
// the browser to lay the page out again in the middle of each frame. Now a box is worked out once and kept until an
// edit could have moved it:
//
// - from the model when the doc already says where it is: a top-level node or an absolutely placed layer with a
//   pixel left, top, width and height, inside parents the model can place too (no borders, no turns);
// - otherwise from the DOM, read once and kept.
//
// An edit drops the boxes it can have moved: a placed layer's own subtree when it stays placed in the same parent
// (nothing else can follow it), else its whole artboard (flex siblings, parents hugging their content). Artboards are
// placed on the canvas, so an edit in one never moves another. Until the edit has been drawn (the next frame), boxes
// read from the DOM in that artboard are not kept, since the DOM still shows the frame before.

export type NodeLookup = {
  node(id: string): NodeData | undefined;
  childIds(id: string): readonly string[];
};

/** Styles that move or size a placed box in ways its left, top, width and height don't say. */
const UNMODELED = [
  "transform",
  "rotate",
  "scale",
  "translate",
  "right",
  "bottom",
  "inset",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
  "aspectRatio",
  "margin",
  "marginLeft",
  "marginTop",
  "zoom",
] as const;

const TURNS = ["transform", "rotate", "scale", "translate", "zoom"] as const;

/** Whether a node is placed by its own left and top: top level, or absolutely positioned. */
export function placedByModel(node: NodeData | undefined): boolean {
  return !!node && (node.parentId === null || node.styles.position === "absolute");
}

/** A frame whose padding box starts where its border box does: no border widths that push placed children in. */
function noBorderOffset(node: NodeData): boolean {
  for (const key in node.styles) {
    if (!key.startsWith("border")) continue;
    if (key.startsWith("borderRadius") || key.endsWith("Radius") || key.endsWith("Color")) continue;
    if (
      key.startsWith("borderBottom") ||
      key.startsWith("borderRight") ||
      key === "borderImage" ||
      key.startsWith("borderImage")
    )
      continue;
    return false;
  }
  return true;
}

function turned(node: NodeData): boolean {
  for (const key of TURNS) if (node.styles[key]) return true;
  // Transform fields (a turn, a flip, a tilt) and a frame's camera move what is drawn inside too.
  return !!(node.transform || node.scene3d);
}

/**
 * A node's box in world units from the doc alone, offset from its parent's box (`parentBox`), or undefined when only
 * the DOM can tell (auto sizes, flex and grid flow, borders, turns, percentages, tokens).
 */
export function modelBox(node: NodeData, lookup: NodeLookup, parentBox: (id: string) => Rect | null): Rect | undefined {
  if (node.hidden || !placedByModel(node)) return undefined;
  const styles = node.styles;
  for (const key of UNMODELED) if (styles[key]) return undefined;
  if (node.transform) return undefined;
  const width = px(styles.width);
  const height = px(styles.height);
  if (width === null || height === null) return undefined;
  if (node.parentId === null) {
    // renderStyle places a top-level node at 0, 0 when it has no left or top.
    const left = styles.left === undefined ? 0 : px(styles.left);
    const top = styles.top === undefined ? 0 : px(styles.top);
    if (left === null || top === null) return undefined;
    return { x: left, y: top, width, height };
  }
  // A placed child without left or top sits where the flow would put it: only the DOM knows.
  const left = px(styles.left);
  const top = px(styles.top);
  if (left === null || top === null) return undefined;
  // Every frame up the chain must be upright, and the parent's padding box must start at its border box.
  const parent = lookup.node(node.parentId);
  if (!parent || parent.hidden || parent.boolean || !noBorderOffset(parent)) return undefined;
  for (let current: NodeData | undefined = parent; current; current = lookup.node(current.parentId ?? "")) {
    if (turned(current)) return undefined;
    if (current.parentId === null) break;
  }
  const origin = parentBox(parent.id);
  if (!origin) return undefined;
  return { x: origin.x + left, y: origin.y + top, width, height };
}

export class LayoutCache {
  private readonly boxes = new Map<string, Rect>();
  /** Artboards edited since their last frame was drawn: the DOM still shows them as they were. */
  private readonly staleRoots = new Set<string>();
  /** The whole canvas is waiting for a frame (the camera, tokens, fonts or the preview moved). */
  private staleAll = false;
  /**
   * Artboards drawn from their picture with their layers skipped (canvas/cover.ts): their DOM isn't laid out, so no
   * box read from it is kept until they are uncovered and drawn again.
   */
  private readonly covered = new Set<string>();
  private settleFrame = 0;
  /** Called once, when the DOM next shows the doc and the camera (whenSettled). */
  private readonly settled = new Set<() => void>();
  /** Each artboard's content version: bumped whenever a layer in it changes (cached bitmaps follow it). */
  private readonly versions = new Map<string, number>();
  /** Bumped when everything on the canvas may draw differently (token values, a page switch). */
  epoch = 0;
  /** Bumped whenever kept boxes are dropped wholesale: anything worked out from them is read again. */
  geometry = 0;

  constructor(private readonly lookup: NodeLookup) {}

  get(id: string): Rect | undefined {
    return this.boxes.get(id);
  }

  /** Keeps a box: always when it came from the model alone, from the DOM only once that DOM is current. */
  keep(id: string, box: Rect, pure: boolean) {
    if (!pure && !this.fresh(id)) return;
    this.boxes.set(id, box);
  }

  /** Whether the DOM under `id`'s artboard shows the doc as it is (no edit waiting to be drawn). */
  fresh(id: string): boolean {
    const root = this.rootOf(id);
    return !this.staleAll && !this.staleRoots.has(root) && !this.covered.has(root);
  }

  /**
   * An artboard's layers stop being laid out (covered) or start again. Uncovered, everything inside it is read again
   * once the DOM has drawn it: anything measured while it was covered, or edited meanwhile, is dropped.
   */
  cover(rootId: string, covered: boolean) {
    if (covered) {
      this.covered.add(rootId);
      return;
    }
    if (!this.covered.delete(rootId)) return;
    this.dropSubtree(rootId);
    this.staleRoots.add(rootId);
    this.geometry++;
    this.scheduleSettle();
  }

  /** The top-level node `id` sits in (itself when top level). */
  rootOf(id: string): string {
    let current = id;
    for (let depth = 0; depth < 1000; depth++) {
      const parent = this.lookup.node(current)?.parentId;
      if (!parent) return current;
      current = parent;
    }
    return current;
  }

  /** The artboard's content version, for bitmaps drawn of it. */
  version(rootId: string): number {
    return this.versions.get(rootId) ?? 0;
  }

  /**
   * A cached node is about to change from `before` to `after` (either missing when it comes or goes). Called before
   * the cache holds `after`, so `before`'s artboard is still found through its old parents.
   */
  changed(id: string, before: NodeData | undefined, after: NodeData | undefined) {
    const roots = new Set<string>();
    if (before) roots.add(this.rootOf(id));
    if (after) roots.add(after.parentId ? this.rootOf(after.parentId) : id);
    for (const root of roots) {
      this.versions.set(root, (this.versions.get(root) ?? 0) + 1);
      this.staleRoots.add(root);
    }
    this.scheduleSettle();
    // A placed layer that stays placed in the same parent moves only itself and what is inside it.
    if (before && after && before.parentId === after.parentId && placedByModel(before) && placedByModel(after)) {
      this.dropSubtree(id);
      return;
    }
    for (const root of roots) this.dropSubtree(root);
    this.boxes.delete(id);
  }

  private dropSubtree(id: string) {
    const stack = [id];
    for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
      this.boxes.delete(next);
      for (const child of this.lookup.childIds(next)) stack.push(child);
    }
  }

  /**
   * Everything may have moved (tokens, preview, fonts, images, a page switch): boxes are read again. `repaint` when
   * the layers also look different (token values), so pictures of artboards are drawn again too.
   */
  invalidate(repaint = false) {
    this.boxes.clear();
    this.geometry++;
    if (repaint) this.epoch++;
    this.domStale();
  }

  /** The DOM is about to change outside the doc (the camera moved): DOM reads wait a frame before being kept. */
  domStale() {
    this.staleAll = true;
    this.scheduleSettle();
  }

  /**
   * A page switch or a full re-read: nothing kept, and nothing read from the DOM kept until the next frame, since
   * the DOM shows the page before until React has drawn this one. `contentKept` on a page switch: ids are unique in a
   * file, so content versions stay, and with them the pictures drawn of each page's artboards. A page that may have
   * changed while it was away has its artboards touched instead (touch).
   */
  clear(contentKept = false) {
    this.boxes.clear();
    this.staleRoots.clear();
    if (!contentKept) {
      this.versions.clear();
      this.epoch++;
    }
    this.geometry++;
    this.domStale();
  }

  /** An artboard may have changed while nobody was following it: pictures of it are drawn again. */
  touch(rootId: string) {
    this.versions.set(rootId, (this.versions.get(rootId) ?? 0) + 1);
  }

  /**
   * Calls `callback` once boxes read from the DOM are kept again: after the frame the DOM catches up in. For work that
   * held back on a box it couldn't keep. A callback already waiting is called once.
   */
  whenSettled(callback: () => void) {
    this.settled.add(callback);
    this.scheduleSettle();
  }

  private scheduleSettle() {
    if (typeof requestAnimationFrame !== "function") {
      // No frames (tests): the DOM is as current as it gets.
      this.staleRoots.clear();
      this.staleAll = false;
      if (this.settled.size) queueMicrotask(() => this.runSettled());
      return;
    }
    if (this.settleFrame) return;
    this.settleFrame = requestAnimationFrame(() => {
      this.settleFrame = 0;
      // What edits dropped and was read meanwhile was not kept; from here the DOM shows the doc.
      this.staleRoots.clear();
      this.staleAll = false;
      this.runSettled();
    });
  }

  private runSettled() {
    const callbacks = Array.from(this.settled);
    this.settled.clear();
    for (const callback of callbacks) callback();
  }
}
