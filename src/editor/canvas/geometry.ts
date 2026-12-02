import { type NodeData, needsProjection, readTransform } from "@straye/doc";
import type { EditorStore, Rect } from "../store";

// Rotated boxes. Nodes rotate about their centre (CSS's default transform origin), and a rectangle's axis-aligned
// bounding box is centred on the rectangle's centre whatever the rotation, so a node's true box is: the centre of
// its measured bounds, its layout size, and the sum of its own and its ancestors' rotations.
//
// Under 3D (a tilt, a depth, a frame's camera) a box draws as any four-sided shape: `points` then holds its four
// corners as projected on the canvas (projectedQuad), and outlines and handles follow them. Upright and 2D boxes
// never read the DOM for it, so a drag over thousands of flat layers costs what it did.

export type Point = { x: number; y: number };
export type Quad = {
  cx: number;
  cy: number;
  width: number;
  height: number;
  angle: number;
  /** Under 3D: the four corners as drawn, clockwise from the top left, in world units. */
  points?: Point[];
};

/** A layer's own turn in degrees: its transform's rotate field (a legacy rotate() string reads the same). */
export function rotationOf(node: Pick<NodeData, "styles" | "transform"> | undefined): number {
  return node ? (readTransform(node).rotate ?? 0) : 0;
}

/** The node's rotation on the canvas, its ancestors' included, in degrees. */
export function worldAngle(store: EditorStore, id: string): number {
  let angle = 0;
  for (const nodeId of [id, ...store.ancestors(id)]) angle += rotationOf(store.node(nodeId));
  return angle;
}

/** Whether the layer or anything it sits in draws in 3D (or through CSS the fields can't say), so only the DOM knows. */
export function projected(store: EditorStore, id: string): boolean {
  for (const nodeId of [id, ...store.ancestors(id)]) if (needsProjection(store.node(nodeId))) return true;
  return false;
}

export function quadOf(store: EditorStore, id: string): Quad | null {
  if (projected(store, id)) {
    const quad = projectedQuad(store, id);
    if (quad) return quad;
  }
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

/**
 * A layer's box as drawn under 3D: each element from the layer up to its artboard adds its place in its parent, its
 * transform about its origin and its parent's perspective, and a parent that doesn't keep its children 3D flattens
 * what is under it (CSS Transforms 2's accumulated 3D matrix). The corners are then projected. World units, like
 * every other box. Null when it isn't drawn, or a corner falls behind the camera.
 */
export function projectedQuad(store: EditorStore, id: string): Quad | null {
  const element = store.elements.get(id);
  const root = store.elements.get(store.layout.rootOf(id));
  if (!element?.isConnected || !root) return null;
  const matrix = accumulatedMatrix(element, root);
  if (!matrix) return null;
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  const project = (x: number, y: number): Point | null => {
    const p = matrix.transformPoint(new DOMPoint(x, y, 0, 1));
    return p.w > 1e-6 ? { x: p.x / p.w, y: p.y / p.w } : null;
  };
  const points = [project(0, 0), project(width, 0), project(width, height), project(0, height)];
  const center = project(width / 2, height / 2);
  if (!center || points.some((point) => point === null)) return null;
  return {
    cx: center.x,
    cy: center.y,
    width,
    height,
    angle: worldAngle(store, id),
    points: points as Point[],
  };
}

/** The matrix from an element's own box to the world (the artboard's parent), or null when it isn't laid out. */
export function accumulatedMatrix(element: HTMLElement, root: HTMLElement): DOMMatrix | null {
  let matrix = new DOMMatrix();
  let current: HTMLElement = element;
  for (let depth = 0; depth < 500; depth++) {
    const own = ownMatrix(current);
    const parent = current.offsetParent as HTMLElement | null;
    if (current === root || !parent) {
      // The artboard sits in the world at its own left and top; the world itself is flat.
      return flatten(new DOMMatrix().translate(current.offsetLeft, current.offsetTop).multiply(own).multiply(matrix));
    }
    const style = getComputedStyle(parent);
    let step = new DOMMatrix()
      .translate(
        current.offsetLeft + parent.clientLeft - parent.scrollLeft,
        current.offsetTop + parent.clientTop - parent.scrollTop,
      )
      .multiply(own);
    const perspective = Number.parseFloat(style.perspective);
    if (style.perspective !== "none" && perspective > 0) {
      const [ox, oy] = lengths(style.perspectiveOrigin);
      const camera = new DOMMatrix();
      camera.m34 = -1 / perspective;
      step = new DOMMatrix().translate(ox, oy).multiply(camera).translate(-ox, -oy).multiply(step);
    }
    matrix = step.multiply(matrix);
    if (!keeps3d(style)) matrix = flatten(matrix);
    current = parent;
  }
  return null;
}

/** An element's own transform about its origin. */
export function ownMatrix(element: HTMLElement): DOMMatrix {
  const style = getComputedStyle(element);
  const parts = [style.transform, style.translate, style.rotate, style.scale];
  if (parts.every((part) => !part || part === "none")) return new DOMMatrix();
  const [ox, oy, oz] = lengths(style.transformOrigin);
  let own = new DOMMatrix().translate(ox, oy, oz);
  // The individual properties apply before transform, in this order (CSS Transforms 2).
  if (style.translate && style.translate !== "none") {
    const [tx, ty, tz] = lengths(style.translate);
    own = own.translate(tx, ty, tz);
  }
  if (style.rotate && style.rotate !== "none") own = own.multiply(rotateMatrix(style.rotate));
  if (style.scale && style.scale !== "none") {
    const [sx = 1, sy = sx, sz = 1] = style.scale.split(/\s+/).map(Number);
    own = own.scale(sx, sy, sz);
  }
  if (style.transform && style.transform !== "none") own = own.multiply(new DOMMatrix(style.transform));
  return own.translate(-ox, -oy, -oz);
}

/** The `rotate` property's value ("45deg", "x 45deg", "1 0 0 45deg") as a matrix. */
function rotateMatrix(value: string): DOMMatrix {
  const parts = value.trim().split(/\s+/);
  if (parts.length === 2) return new DOMMatrix(`rotate${(parts[0] as string).toUpperCase()}(${parts[1]})`);
  if (parts.length === 4) return new DOMMatrix(`rotate3d(${parts.slice(0, 3).join(", ")}, ${parts[3]})`);
  return new DOMMatrix(`rotate(${parts[0]})`);
}

/** Whether an element keeps its children in its 3D space: preserve-3d, and nothing that groups (flattens) it. */
function keeps3d(style: CSSStyleDeclaration): boolean {
  return (
    style.transformStyle === "preserve-3d" &&
    (style.overflow === "visible" || style.overflow === "") &&
    (style.opacity === "1" || style.opacity === "") &&
    (style.filter === "none" || style.filter === "") &&
    (style.clipPath === "none" || style.clipPath === "") &&
    (style.isolation === "auto" || style.isolation === "") &&
    (style.mixBlendMode === "normal" || style.mixBlendMode === "")
  );
}

/** Drops depth: what a flat parent does to everything drawn in it. */
function flatten(m: DOMMatrix): DOMMatrix {
  const out = DOMMatrix.fromMatrix(m);
  out.m13 = 0;
  out.m23 = 0;
  out.m43 = 0;
  out.m31 = 0;
  out.m32 = 0;
  out.m34 = 0;
  out.m33 = 1;
  return out;
}

/** "10px 20px 0px" as numbers, missing ones as 0. */
function lengths(value: string): [number, number, number] {
  const [a = 0, b = 0, c = 0] = value.split(/\s+/).map((part) => Number.parseFloat(part) || 0);
  return [a, b, c];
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
  if (quad.points) return quad.points;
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
