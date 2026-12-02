import { type NodeData, preserves3d } from "@straye/doc";
import type { EditorStore, Rect } from "../store";

/** Where an artboard paints: its own box, grown to take in layers that hang outside it. */
export type PaintedExtent = {
  box: Rect;
  /** Some layer paints outside the artboard's box: a picture of the artboard alone would leave it out. */
  spills: boolean;
};

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

function negative(value: unknown): boolean {
  return typeof value === "number" ? value < 0 : typeof value === "string" && value.trim().startsWith("-");
}

function px(value: unknown): number | null {
  if (typeof value === "number") return value;
  if (typeof value !== "string") return null;
  const match = /^(-?\d+(?:\.\d+)?)(px)?$/.exec(value.trim());
  return match ? Number(match[1]) : null;
}

/**
 * Whether a layer whose box isn't known may start outside the artboard. Flow content starts inside it. A placed
 * layer starts inside when its corner (its parent's known box plus a pixel left and top) is inside the artboard.
 * Anything else (no parent box, right or bottom anchoring, fixed, a transform, a negative margin) may land anywhere.
 */
function mayEscape(styles: Record<string, unknown>, parent: Rect | null, own: Rect): boolean {
  if (styles.transform || styles.translate || styles.rotate || styles.scale) return true;
  for (const side of ["margin", "marginTop", "marginRight", "marginBottom", "marginLeft"] as const) {
    const value = styles[side];
    if (typeof value === "string" ? value.includes("-") : negative(value)) return true;
  }
  const position = styles.position;
  if (position === "fixed") return true;
  if (position !== "absolute") return false;
  if (styles.right !== undefined || styles.bottom !== undefined || styles.inset !== undefined) return true;
  const left = styles.left === undefined ? 0 : px(styles.left);
  const top = styles.top === undefined ? 0 : px(styles.top);
  if (!parent || left === null || top === null) return true;
  const x = parent.x + left;
  const y = parent.y + top;
  return x < own.x || y < own.y || x > own.x + own.width || y > own.y + own.height;
}

/** A glyph's advance, at most, in ems: the widest (W, CJK ideographs) come to about 1. */
const MAX_ADVANCE_EM = 1.25;
/** A line's height, at most, in ems, when the layer doesn't give one in pixels. */
const MAX_LINE_EM = 2;

/** Letter spacing in pixels, from pixels or ems; null when it is in a unit that can't be read from the doc. */
function spacing(value: unknown, fontSize: number): number | null {
  if (value === undefined || value === null || value === "" || value === "normal") return 0;
  const pixels = px(value);
  if (pixels !== null) return pixels;
  const em = typeof value === "string" ? /^(-?\d*\.?\d+)em$/.exec(value.trim()) : null;
  return em ? Number(em[1]) * fontSize : null;
}

/**
 * The most room a placed text layer that sizes itself can take, from the doc alone: every glyph as wide as
 * MAX_ADVANCE_EM plus its letter spacing, every line as tall as MAX_LINE_EM. With no width it is drawn max-content
 * (render.ts), so it breaks only at its own line breaks; with a pixel width it wraps there. Null when the doc can't
 * tell (a font size or spacing that isn't in pixels or ems, or inherited): then the artboard stays live, so the layer
 * is measured.
 */
function textBound(node: NodeData, parent: Rect): Rect | null {
  const styles = node.styles as Record<string, unknown>;
  const sizes = [
    px(styles.fontSize),
    ...(node.runs ?? []).map((run) => (run.styles ? px((run.styles as Record<string, unknown>).fontSize ?? 0) : 0)),
  ];
  if (sizes.some((size) => size === null)) return null;
  const fontSize = Math.max(...(sizes as number[]));
  const tracking = spacing(styles.letterSpacing, fontSize);
  if (tracking === null) return null;
  const advance = fontSize * MAX_ADVANCE_EM + Math.max(0, tracking);
  const lineHeight = Math.max(fontSize * MAX_LINE_EM, px(styles.lineHeight) ?? 0);
  const left = px(styles.left ?? 0) ?? 0;
  const top = px(styles.top ?? 0) ?? 0;
  const lines = (node.text ?? "").split("\n");
  const longest = Math.max(1, ...lines.map((line) => line.length)) * advance;
  const fixed = px(styles.width);
  const width = fixed ?? longest;
  const height =
    lines.reduce((sum, line) => sum + (fixed ? Math.max(1, Math.ceil((line.length * advance) / fixed)) : 1), 0) *
    lineHeight;
  return { x: parent.x + left, y: parent.y + top, width, height };
}

/**
 * Where a top-level node paints, for culling (board-plan.ts). A clipping artboard paints inside its box. One that
 * doesn't takes in every layer whose box is known and lies outside it. Null when its box isn't known, or when a layer
 * that may land outside has no box yet (never drawn, sized by the DOM): it stays live, so it gets measured. Boxes are
 * read with `rectOf`: the store's, which measures the DOM, or one that only takes boxes the store already holds.
 */
export function paintedExtent(
  store: EditorStore,
  id: string,
  rectOf: (id: string) => Rect | null = (node) => store.rect(node),
): PaintedExtent | null {
  const root = store.node(id);
  const own = rectOf(id);
  if (!root || !own) return null;
  const overflow = root.styles.overflow;
  // A frame keeping its layers 3D can't clip (transform.ts): its stored overflow doesn't draw.
  if ((overflow === "hidden" || overflow === "clip") && !preserves3d(root)) return { box: own, spills: false };
  let box = own;
  const stack = [...store.childIds(id)];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const node = store.node(next);
    if (!node || node.hidden) continue;
    const rect = rectOf(next);
    if (rect) {
      box = union(box, rect);
    } else {
      const parent = node.parentId ? rectOf(node.parentId) : null;
      if (node.transform || mayEscape(node.styles as Record<string, unknown>, parent, own)) return null;
      // Placed text that sizes itself starts inside but may run far past the edge: take in the most it can cover.
      if (node.type === "text" && node.styles.position === "absolute" && parent) {
        const bound = textBound(node, parent);
        if (!bound) return null;
        box = union(box, bound);
      }
    }
    for (const child of store.childIds(next)) stack.push(child);
  }
  const spills = box.x < own.x || box.y < own.y || box.width > own.width || box.height > own.height;
  return { box, spills };
}

/**
 * Where an artboard paints, for the board plan to decide on. Until the next frame after a camera move or an edit, a
 * box read from the DOM isn't kept (layout-cache.ts), and React renders again within the same task when the plan
 * changes. An artboard unmounted on the say of such a box would lose it: the next read finds no box and mounts it to
 * be measured, the read after that measures it and unmounts it, and so on until React gives up. So until the DOM has
 * caught up only boxes the store already holds count, whether or not the artboard is mounted: one that only the DOM
 * can place stays unknown (live), and `wake` is called once the DOM is current, to read the plan again.
 */
export function planExtent(store: EditorStore, id: string, wake: () => void): PaintedExtent | null {
  if (store.layout.fresh(id)) return paintedExtent(store, id);
  const known = paintedExtent(store, id, (node) => store.knownRect(node));
  if (!known) store.layout.whenSettled(wake);
  return known;
}
