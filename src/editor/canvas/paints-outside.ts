import type { EditorStore, Rect } from "../store";

/** Where an artboard paints: its own box, grown to take in layers that hang outside it. */
export type PaintedExtent = {
  box: Rect;
  /** Some layer paints outside the artboard's box: a picture of the artboard alone would leave it out. */
  spills: boolean;
  /**
   * Every layer's box was known. When not, some layer that sizes itself (text with no width, flow content) starts
   * inside the artboard but may grow past its edge: the artboard is culled by what is known, is never drawn as a
   * picture, and is measured when the browser is idle (bitmaps.ts measure).
   */
  exact: boolean;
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
 * Either may still grow past the right or bottom edge, which leaves the extent inexact until measured. Anything else
 * (no parent box, right or bottom anchoring, fixed, a transform, a negative margin) may land anywhere.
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
  if (overflow === "hidden" || overflow === "clip") return { box: own, spills: false, exact: true };
  let box = own;
  let exact = true;
  const stack = [...store.childIds(id)];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const node = store.node(next);
    if (!node || node.hidden) continue;
    const rect = store.knownRect(next);
    if (rect) box = union(box, rect);
    else if (
      mayEscape(node.styles as Record<string, unknown>, node.parentId ? store.knownRect(node.parentId) : null, own)
    )
      return null;
    else exact = false;
    for (const child of store.childIds(next)) stack.push(child);
  }
  const spills = box.x < own.x || box.y < own.y || box.width > own.width || box.height > own.height;
  return { box, spills, exact };
}
