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

/**
 * A layer that may land outside its parent: placed out of the flow other than right and down from the parent's
 * corner, moved by a transform, or pulled out by a negative margin. Flow content, and placed layers at a positive
 * left and top, stay inside (or hang over the right or bottom edge by their own size, which the mount margin covers).
 */
function mayEscape(styles: Record<string, unknown>): boolean {
  const position = styles.position;
  if (position === "fixed") return true;
  if (position === "absolute") {
    if (styles.right !== undefined || styles.bottom !== undefined || styles.inset !== undefined) return true;
    if (negative(styles.left) || negative(styles.top)) return true;
  }
  if (styles.transform || styles.translate || styles.rotate || styles.scale) return true;
  for (const side of ["margin", "marginTop", "marginRight", "marginBottom", "marginLeft"] as const) {
    const value = styles[side];
    if (typeof value === "string" ? value.includes("-") : negative(value)) return true;
  }
  return false;
}

/**
 * Where a top-level node paints, for culling (board-plan.ts). A clipping artboard paints inside its box. One that
 * doesn't takes in every layer whose box is known and lies outside it. Null when its box isn't known, or when a layer
 * that may land outside has no box yet (never drawn, sized by the DOM): it stays live, so it gets measured.
 */
export function paintedExtent(store: EditorStore, id: string): PaintedExtent | null {
  const root = store.node(id);
  const own = store.rect(id);
  if (!root || !own) return null;
  const overflow = root.styles.overflow;
  if (overflow === "hidden" || overflow === "clip") return { box: own, spills: false };
  let box = own;
  const stack = [...store.childIds(id)];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const node = store.node(next);
    if (!node || node.hidden) continue;
    const rect = store.rect(next);
    if (rect) box = union(box, rect);
    else if (mayEscape(node.styles as Record<string, unknown>)) return null;
    for (const child of store.childIds(next)) stack.push(child);
  }
  const spills = box.x < own.x || box.y < own.y || box.width > own.width || box.height > own.height;
  return { box, spills };
}
