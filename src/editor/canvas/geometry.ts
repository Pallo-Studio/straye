import type { EditorStore, Rect } from "../store";

// Rotated boxes. Nodes rotate about their centre (CSS's default transform origin), and a rectangle's axis-aligned
// bounding box is centred on the rectangle's centre whatever the rotation, so a node's true box is: the centre of
// its measured bounds, its layout size, and the sum of its own and its ancestors' rotations.

export type Quad = { cx: number; cy: number; width: number; height: number; angle: number };

/** "rotate(12deg)" to 12; anything else to 0. */
export function rotationOf(transform: string | undefined): number {
  const match = /rotate\((-?\d*\.?\d+)deg\)/.exec(transform ?? "");
  return match?.[1] ? Number(match[1]) : 0;
}

/** The node's rotation on the canvas, its ancestors' included, in degrees. */
export function worldAngle(store: EditorStore, id: string): number {
  let angle = 0;
  for (const nodeId of [id, ...store.ancestors(id)]) angle += rotationOf(store.node(nodeId)?.styles.transform);
  return angle;
}

export function quadOf(store: EditorStore, id: string): Quad | null {
  const rect = store.rect(id);
  if (!rect) return null;
  const angle = worldAngle(store, id);
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  // Upright, the box is the node's own (often worked out from the model, with no DOM read at all).
  if (Math.abs(angle % 360) < 0.001) return { cx, cy, width: rect.width, height: rect.height, angle: 0 };
  // Turned, the box is the bounds of the turned node: its own size is its layout size.
  const element = store.elements.get(id);
  if (!element) return null;
  return { cx, cy, width: element.offsetWidth, height: element.offsetHeight, angle };
}

export function quadFromRect(rect: Rect): Quad {
  return {
    cx: rect.x + rect.width / 2,
    cy: rect.y + rect.height / 2,
    width: rect.width,
    height: rect.height,
    angle: 0,
  };
}

/** World vector to the quad's own axes. */
export function toLocal(angle: number, dx: number, dy: number): { x: number; y: number } {
  const a = (-angle * Math.PI) / 180;
  return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
}

/** The quad's own axes to world. */
export function toWorld(angle: number, x: number, y: number): { x: number; y: number } {
  const a = (angle * Math.PI) / 180;
  return { x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) };
}

/**
 * The smallest box turned by `angle` that holds every quad: their corners are read in the box's own axes, bounded,
 * and the centre is turned back to world coordinates. At 0 it is the selection's plain bounds.
 */
export function orientedBox(quads: Quad[], angle: number): Quad | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const quad of quads) {
    for (const point of corners(quad)) {
      const local = toLocal(angle, point.x, point.y);
      minX = Math.min(minX, local.x);
      minY = Math.min(minY, local.y);
      maxX = Math.max(maxX, local.x);
      maxY = Math.max(maxY, local.y);
    }
  }
  if (!Number.isFinite(minX)) return null;
  const center = toWorld(angle, (minX + maxX) / 2, (minY + maxY) / 2);
  return { cx: center.x, cy: center.y, width: maxX - minX, height: maxY - minY, angle };
}

/** Identifies a selection, whatever order it was picked in. */
export const selectionKey = (ids: string[]) => [...ids].sort().join(",");

/**
 * The box several selected nodes share: upright, or turned as far as the selection was last rotated together
 * (the angle belongs to the current selection; `ids` are the nodes it bounds).
 */
export function groupQuad(store: EditorStore, ids: string[]): Quad | null {
  const quads = ids.map((id) => quadOf(store, id)).filter((quad): quad is Quad => quad !== null);
  const turned = store.view.selectionAngle;
  const angle = turned && turned.key === selectionKey(store.view.selection) ? turned.angle : 0;
  return orientedBox(quads, angle);
}

/**
 * How far a box scaled by sx and sy along one frame's axes stretches a node turned by `angle` (degrees) against
 * that frame, along the node's own width and height. Exact at right angles; in between, the length each of the
 * node's own axes ends up with, so a turned node keeps its shape rather than being read from its bounding box.
 */
export function axisScale(angle: number, sx: number, sy: number): { x: number; y: number } {
  const a = (angle * Math.PI) / 180;
  const cos = Math.abs(Math.cos(a));
  const sin = Math.abs(Math.sin(a));
  return { x: Math.hypot(sx * cos, sy * sin), y: Math.hypot(sx * sin, sy * cos) };
}

/** A layer's true box for scaling: centre and layout size in world units, angles in degrees. */
export type Scalable = {
  cx: number;
  cy: number;
  width: number;
  height: number;
  angle: number;
  left: number;
  top: number;
  /** Positioned by left and top (not laid out by a flex parent). */
  placed: boolean;
  parentAngle: number;
};

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Where a layer lands when the box `from` is scaled by sx and sy (in its own axes) to a box centred on `center`:
 * its centre keeps its place inside the box, and its size stretches along its own axes (axisScale). A layer square
 * to the box only writes the sides the handle changes, so a text layer's fitted height stays fitted; a turned one
 * writes both. Placed layers move by their centre's travel, turned into the parent's axes, less half the growth,
 * since left and top position the unturned box that CSS rotates about its centre.
 */
export function scaledBox(
  item: Scalable,
  from: Quad,
  center: { x: number; y: number },
  sx: number,
  sy: number,
  setsWidth: boolean,
  setsHeight: boolean,
): { width?: number; height?: number; left?: number; top?: number } {
  const offset = toLocal(from.angle, item.cx - from.cx, item.cy - from.cy);
  const shift = toWorld(from.angle, offset.x * sx, offset.y * sy);
  const next = { x: center.x + shift.x, y: center.y + shift.y };
  const turn = item.angle - from.angle;
  const factor = axisScale(turn, sx, sy);
  const a = (turn * Math.PI) / 180;
  const square = Math.abs(Math.sin(a)) < 1e-3;
  const across = Math.abs(Math.cos(a)) < 1e-3;
  const writesWidth = square ? setsWidth : across ? setsHeight : true;
  const writesHeight = square ? setsHeight : across ? setsWidth : true;
  const width = writesWidth ? Math.max(1, round2(item.width * factor.x)) : item.width;
  const height = writesHeight ? Math.max(1, round2(item.height * factor.y)) : item.height;
  const out: { width?: number; height?: number; left?: number; top?: number } = {};
  if (writesWidth) out.width = width;
  if (writesHeight) out.height = height;
  if (item.placed) {
    const travel = toLocal(item.parentAngle, next.x - item.cx, next.y - item.cy);
    out.left = round2(item.left + travel.x - (width - item.width) / 2);
    out.top = round2(item.top + travel.y - (height - item.height) / 2);
  }
  return out;
}

/** Rotates a point about a centre by `angle` degrees. */
export function rotateAbout(point: { x: number; y: number }, center: { x: number; y: number }, angle: number) {
  const v = toWorld(angle, point.x - center.x, point.y - center.y);
  return { x: center.x + v.x, y: center.y + v.y };
}

/** Keeps an angle in -180 to 180, at a tenth of a degree. */
export function normalizeAngle(angle: number): number {
  const wrapped = ((((angle + 180) % 360) + 360) % 360) - 180;
  return Math.round(wrapped * 10) / 10;
}

/** The four corners, clockwise from the top left, in world coordinates. */
export function corners(quad: Quad): { x: number; y: number }[] {
  const hw = quad.width / 2;
  const hh = quad.height / 2;
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ].map(([x, y]) => {
    const v = toWorld(quad.angle, x as number, y as number);
    return { x: quad.cx + v.x, y: quad.cy + v.y };
  });
}
