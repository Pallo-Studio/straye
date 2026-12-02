import type PaperCore from "paper/dist/paper-core";
import type { Expansion } from "./components";
import { px } from "./css";
import type { CanvasDoc } from "./doc";
import { escapeAttr } from "./html";
import { type Box, parsePath, pathBounds, type SubPath, serializePath, transformPaths, translatePaths } from "./path";
import {
  drawnShapes,
  type Matrix,
  multiply,
  padBox,
  pathSvg,
  setSvgPathAttrs,
  setSvgPathD,
  setSvgRootAttrs,
  svgPaths,
  svgRootAttrs,
  svgViewBox,
  viewBoxFit,
} from "./svg-markup";
import { nodeStyles } from "./transform";
import { BOOLEAN_OPS, type BooleanGroup, type BooleanOp, type NodeData, type StyleInput, type Styles } from "./types";

// Boolean operations: union, subtract, intersect and exclude on any mix of rectangles, ellipses (rounded
// rectangles), frames and SVG shapes, keeping curves as curves. The geometry is paper.js's (MIT), run headless: it
// handles both fill rules, holes, self-intersections and coincident edges, and it runs the same in the editor and in
// the Worker, so the MCP server works out results without a browser.
//
// A live boolean group is an SVG node with a `boolean` field. Its children are the operands (still editable, never
// drawn) and its `svg` holds the result, so everything that draws or exports SVG nodes (the canvas, the server's
// render page, thumbnails, HTML, JSX and Tailwind, MCP) shows the result without knowing about booleans. Every
// CanvasDoc transaction ends by bringing results up to date (syncBooleans), in the same transaction, so a child's
// move and the new result are one change for undo and for everyone else in the file.

export { BOOLEAN_OPS, type BooleanOp };

export const BOOLEAN_NAMES: Record<BooleanOp, string> = {
  union: "Union",
  subtract: "Subtract",
  intersect: "Intersect",
  exclude: "Exclude",
};

export const isBooleanOp = (value: unknown): value is BooleanOp =>
  typeof value === "string" && (BOOLEAN_OPS as readonly string[]).includes(value);

/** A filled region: subpaths (always taken as closed) and the rule that fills them. */
export type Outline = { paths: SubPath[]; fillRule: "nonzero" | "evenodd" };

// ---- The engine ----

// paper.js is about a fifth of the editor's code, and most files have no boolean group: it is loaded when it is
// needed (loadBooleanEngine), not with the doc model. The server and tests install it up front (engines.ts). Until it
// is here, results are left as they are stored: a sync owed while it loads is made once it arrives (in an origin no
// undo manager tracks), and instances show their main's results.

type Paper = typeof PaperCore;
type PathItem = InstanceType<Paper["PathItem"]>;

let paper: Paper | null = null;
let ready = false;
let loading: Promise<void> | null = null;
const readyListeners = new Set<() => void>();
/** Docs that changed a boolean group's inputs while the engine was loading: their results are worked out after. */
const owed = new Set<CanvasDoc>();
/** Tags results worked out once the engine has loaded, which are nobody's undo step. */
const CATCH_UP_ORIGIN = { booleanCatchUp: true };

/** Hands the boolean engine paper.js, loaded up front (the server, tests). */
export function provideBooleanEngine(module: Paper): void {
  if (paper) return;
  paper = module;
  for (const doc of Array.from(owed)) {
    owed.delete(doc);
    doc.ydoc.transact(() => doc.syncBooleans(), CATCH_UP_ORIGIN);
  }
  for (const listener of Array.from(readyListeners)) listener();
}

/** Whether boolean results can be worked out right now. */
export function booleanEngineReady(): boolean {
  return paper !== null;
}

/** Loads paper.js for the boolean engine, once: when a file holds a boolean group or a boolean tool is used. */
export function loadBooleanEngine(): Promise<void> {
  if (paper) return Promise.resolve();
  loading ??= import("paper/dist/paper-core").then((module) => provideBooleanEngine(module.default));
  return loading;
}

/** Calls `listener` once the engine has loaded (instances' boolean results can be worked out again then). */
export function onBooleanEngineReady(listener: () => void): () => void {
  readyListeners.add(listener);
  return () => {
    readyListeners.delete(listener);
  };
}

/** paper.js, set up once with a tiny view of its own; items made here never join a drawn project. */
function engine(): Paper {
  if (!paper) throw new Error("The boolean engine hasn't loaded yet: call loadBooleanEngine() first.");
  if (!ready) {
    paper.setup(new paper.Size(1, 1));
    // Nothing is ever drawn. Without this, each change asks the view for a frame, and where there is no
    // requestAnimationFrame (the Worker) paper.js starts a 60 fps interval that never stops.
    paper.view.autoUpdate = false;
    paper.settings.insertItems = false;
    ready = true;
  }
  return paper;
}

/** A subpath that can enclose something: two anchors or more, or one whose curve loops back to it. */
const encloses = (path: SubPath) =>
  path.anchors.length > 1 || (path.anchors.length === 1 && !!(path.anchors[0]?.in || path.anchors[0]?.out));

function toItem(outline: Outline): PathItem {
  const p = engine();
  const closed = outline.paths.filter(encloses).map((path) => ({ ...path, closed: true }));
  // PathItem.create, not new CompoundPath: a compound path of one subpath loses its fill rule when paper.js reduces
  // it to a plain path inside a boolean operation.
  const item = p.PathItem.create(serializePath(closed));
  item.fillRule = outline.fillRule;
  return item;
}

/** The paths of a paper.js result, closed, in our own form. */
function fromItem(item: PathItem): SubPath[] {
  return parsePath(item.pathData).filter(encloses);
}

/**
 * Combines regions in paint order, as Figma does: union and intersect take all of them; subtract takes the first
 * (the bottom one) minus every one above it; exclude keeps what an odd number of them cover. One region on its own
 * comes back as its clean outline. The result's subpaths never overlap, so either fill rule draws it.
 */
export function combineOutlines(op: BooleanOp, outlines: Outline[]): SubPath[] {
  const items = outlines.filter((outline) => outline.paths.some(encloses)).map(toItem);
  const [first, ...rest] = items;
  if (!first) return [];
  if (!rest.length) return fromItem(first.unite(first));
  let acc: PathItem = first;
  for (const next of rest) {
    if (op === "union") acc = acc.unite(next);
    else if (op === "subtract") acc = acc.subtract(next);
    else if (op === "intersect") acc = acc.intersect(next);
    else acc = acc.exclude(next);
  }
  return fromItem(acc);
}

// ---- Outlines of nodes ----

const ANGLE_UNITS: Record<string, number> = { deg: 1, rad: 180 / Math.PI, turn: 360, grad: 0.9 };

function angle(value: string): number {
  const match = /^(-?\d*\.?\d+(?:e-?\d+)?)(deg|rad|turn|grad)?$/.exec(value.trim());
  return match ? Number(match[1]) * (ANGLE_UNITS[match[2] ?? "deg"] ?? 1) : 0;
}

function length(value: string | undefined, of: number): number {
  if (!value) return 0;
  const trimmed = value.trim();
  if (trimmed.endsWith("%")) return (Number.parseFloat(trimmed) / 100) * of || 0;
  return px(trimmed) ?? 0;
}

const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/**
 * A CSS transform (rotate, scale, translate, skew, matrix, in any mix) as a matrix about the box's transform origin
 * (its centre unless set): how the node is drawn from its laid-out box.
 */
export function cssTransform(styles: Styles, width: number, height: number): Matrix {
  const value = styles.transform;
  if (!value || value === "none") return IDENTITY;
  let m = IDENTITY;
  for (const match of value.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const name = match[1] ?? "";
    const args = (match[2] ?? "").split(/\s*,\s*|\s+/).filter(Boolean);
    const [a0 = "0", a1] = args;
    let next = IDENTITY;
    switch (name) {
      case "rotate":
      case "rotateZ": {
        const r = (angle(a0) * Math.PI) / 180;
        next = { a: Math.cos(r), b: Math.sin(r), c: -Math.sin(r), d: Math.cos(r), e: 0, f: 0 };
        break;
      }
      case "scale":
        next = { ...IDENTITY, a: Number(a0), d: Number(a1 ?? a0) };
        break;
      case "scaleX":
        next = { ...IDENTITY, a: Number(a0) };
        break;
      case "scaleY":
        next = { ...IDENTITY, d: Number(a0) };
        break;
      case "translate":
        next = { ...IDENTITY, e: length(a0, width), f: length(a1, height) };
        break;
      case "translateX":
        next = { ...IDENTITY, e: length(a0, width) };
        break;
      case "translateY":
        next = { ...IDENTITY, f: length(a0, height) };
        break;
      case "skewX":
        next = { ...IDENTITY, c: Math.tan((angle(a0) * Math.PI) / 180) };
        break;
      case "skewY":
        next = { ...IDENTITY, b: Math.tan((angle(a0) * Math.PI) / 180) };
        break;
      case "matrix": {
        const n = args.map(Number);
        if (n.length === 6)
          next = { a: n[0] ?? 1, b: n[1] ?? 0, c: n[2] ?? 0, d: n[3] ?? 1, e: n[4] ?? 0, f: n[5] ?? 0 };
        break;
      }
    }
    if ([next.a, next.b, next.c, next.d, next.e, next.f].every(Number.isFinite)) m = multiply(m, next);
  }
  const [ox, oy] = transformOrigin(styles.transformOrigin, width, height);
  return multiply(multiply({ ...IDENTITY, e: ox, f: oy }, m), { ...IDENTITY, e: -ox, f: -oy });
}

function transformOrigin(value: string | undefined, width: number, height: number): [number, number] {
  if (!value) return [width / 2, height / 2];
  const words: Record<string, number> = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 };
  const parts = value.trim().split(/\s+/);
  const read = (part: string | undefined, of: number, fallback: number) =>
    part === undefined ? fallback : part in words ? (words[part] as number) * of : length(part, of);
  // Keywords may come in either order ("top left"); lengths are x then y.
  if (parts[0] === "top" || parts[0] === "bottom") return [read(parts[1], width, width / 2), read(parts[0], height, 0)];
  return [read(parts[0], width, width / 2), read(parts[1], height, height / 2)];
}

/** The box a node is laid out in, from its styles: width and height in px (an SVG falls back to its viewBox). */
export function nodeSize(node: NodeData): { width: number; height: number } | null {
  let width = px(node.styles.width);
  let height = px(node.styles.height);
  if ((width === null || height === null) && node.type === "svg" && node.svg) {
    const box = svgViewBox(node.svg);
    width ??= box?.width ?? null;
    height ??= box?.height ?? null;
  }
  return width !== null && height !== null ? { width, height } : null;
}

const resolveVars = (value: string, tokens: Record<string, string>): string =>
  value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)/g, (_, name: string, fallback?: string) =>
    resolveVars(tokens[name] ?? fallback ?? "0", tokens),
  );

type Radius = { x: number; y: number };

/** CSS corner radii (top left, top right, bottom right, bottom left), shrunk together when they overlap, as CSS does. */
export function cornerRadii(
  styles: Styles,
  width: number,
  height: number,
  tokens: Record<string, string> = {},
): [Radius, Radius, Radius, Radius] {
  const expand = (values: string[]): [string, string, string, string] => {
    const [a = "0", b = a, c = a, d = b] = values;
    return [a, b, c, d];
  };
  const shorthand = resolveVars(styles.borderRadius ?? "0", tokens);
  const [horizontal = "0", vertical] = shorthand.split("/");
  const hs = expand(horizontal.trim().split(/\s+/));
  const vs = vertical ? expand(vertical.trim().split(/\s+/)) : hs;
  const longhands = [
    "borderTopLeftRadius",
    "borderTopRightRadius",
    "borderBottomRightRadius",
    "borderBottomLeftRadius",
  ];
  const radii = hs.map((h, i) => {
    let x = h;
    let y = vs[i] as string;
    const own = styles[longhands[i] as string];
    if (own) {
      const [ox = "0", oy = ox] = resolveVars(own, tokens).trim().split(/\s+/);
      x = ox;
      y = oy;
    }
    return { x: Math.max(0, length(x, width)), y: Math.max(0, length(y, height)) };
  }) as [Radius, Radius, Radius, Radius];
  const [tl, tr, br, bl] = radii;
  const ratio = (side: number, sum: number) => (sum > side ? side / sum : 1);
  const f = Math.min(
    ratio(width, tl.x + tr.x),
    ratio(width, bl.x + br.x),
    ratio(height, tl.y + bl.y),
    ratio(height, tr.y + br.y),
  );
  return f < 1 ? (radii.map((r) => ({ x: r.x * f, y: r.y * f })) as [Radius, Radius, Radius, Radius]) : radii;
}

/** A box with CSS corner radii as path data: elliptical corners as arcs, which parsePath turns into cubics. */
export function roundedRectPath(box: Box, radii?: [Radius, Radius, Radius, Radius]): string {
  const { x, y, width: w, height: h } = box;
  const none = { x: 0, y: 0 };
  const [tl, tr, br, bl] = radii ?? [none, none, none, none];
  const arc = (r: Radius, ex: number, ey: number) => (r.x > 0 && r.y > 0 ? `A${r.x} ${r.y} 0 0 1 ${ex} ${ey}` : "");
  const tlOn = tl.x > 0 && tl.y > 0;
  const trOn = tr.x > 0 && tr.y > 0;
  const brOn = br.x > 0 && br.y > 0;
  const blOn = bl.x > 0 && bl.y > 0;
  return [
    `M${x + (tlOn ? tl.x : 0)} ${y}`,
    `H${x + w - (trOn ? tr.x : 0)}`,
    arc(tr, x + w, y + tr.y),
    `V${y + h - (brOn ? br.y : 0)}`,
    arc(br, x + w - br.x, y + h),
    `H${x + (blOn ? bl.x : 0)}`,
    arc(bl, x, y + h - bl.y),
    `V${y + (tlOn ? tl.y : 0)}`,
    arc(tl, x + tl.x, y),
    "Z",
  ].join("");
}

/**
 * A node's filled region in its own box (0,0 at its top left, before its transform), or null for what has no
 * outline of its own (text, until it is outlined; a node without a size).
 */
export function localOutline(doc: CanvasDoc, node: NodeData, width: number, height: number): Outline | null {
  if (node.type === "rectangle" || node.type === "frame" || node.type === "shape") {
    const radii = cornerRadii(node.styles, width, height, doc.tokenDeclarations("light"));
    return { paths: parsePath(roundedRectPath({ x: 0, y: 0, width, height }, radii)), fillRule: "nonzero" };
  }
  if (node.type !== "svg" || !node.svg) return null;
  const shapes = drawnShapes(node.svg);
  if (!shapes.length) return null;
  const viewBox = svgViewBox(node.svg) ?? { x: 0, y: 0, width, height };
  const fit = viewBoxFit(viewBox, width, height, svgRootAttrs(node.svg).preserveAspectRatio);
  const toBox: Matrix = {
    a: fit.sx,
    b: 0,
    c: 0,
    d: fit.sy,
    e: fit.tx - viewBox.x * fit.sx,
    f: fit.ty - viewBox.y * fit.sy,
  };
  const outlines = shapes.map((shape) => ({ paths: transformPaths(shape.paths, toBox), fillRule: shape.fillRule }));
  if (outlines.length === 1) return outlines[0] as Outline;
  return { paths: combineOutlines("union", outlines), fillRule: "evenodd" };
}

/** A node's filled region in its parent's space: its own outline through its transform, at its place. */
export function nodeOutline(doc: CanvasDoc, node: NodeData, place?: Box): Outline | null {
  const size = place ?? nodeSize(node);
  if (!size || size.width <= 0 || size.height <= 0) return null;
  const local = localOutline(doc, node, size.width, size.height);
  if (!local) return null;
  const left = place ? place.x : (px(node.styles.left) ?? 0);
  const top = place ? place.y : (px(node.styles.top) ?? 0);
  const matrix = multiply({ ...IDENTITY, e: left, f: top }, cssTransform(nodeStyles(node), size.width, size.height));
  return { paths: transformPaths(local.paths, matrix), fillRule: local.fillRule };
}

// ---- Keeping results up to date ----

/** Styles that move or reshape an operand. Anything else (colour, shadows) never changes a result. */
const GEOMETRY = [
  "position",
  "left",
  "top",
  "width",
  "height",
  "transform",
  "transformOrigin",
  "borderRadius",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomRightRadius",
  "borderBottomLeftRadius",
];

/** Bumped when the way results are worked out changes, so every stored result is worked out again. */
const KEY_VERSION = "b1";

/** A fast 53-bit string hash (cyrb53), base 36. */
function hash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** What a group's result depends on: its operation and its children's shapes and places, nothing else. */
function inputKey(doc: CanvasDoc, op: BooleanOp, children: NodeData[]): string {
  const tokens = doc.tokenDeclarations("light");
  const parts: string[] = [KEY_VERSION, op];
  for (const child of children) {
    parts.push(child.id, child.type, child.hidden ? "h" : "");
    const drawn = nodeStyles(child);
    for (const prop of GEOMETRY) parts.push(resolveVars(drawn[prop] ?? "", tokens));
    parts.push(child.svg ?? "");
  }
  return hash(parts.join("\u0001"));
}

/** Every live boolean group, deepest first, so a group inside another is up to date before the outer one reads it. */
function booleanIds(doc: CanvasDoc): string[] {
  const ids = doc.booleanGroupIds();
  if (ids.length < 2) return ids;
  const depth = new Map(ids.map((id) => [id, doc.ancestorIds(id).length]));
  return ids.sort((a, b) => (depth.get(b) ?? 0) - (depth.get(a) ?? 0));
}

/** The node's linear transform (rotation, scale, skew) without its translation, to turn offsets with it. */
function linearPart(node: NodeData, width: number, height: number): Matrix {
  return { ...cssTransform(nodeStyles(node), width, height), e: 0, f: 0 };
}

/**
 * Where a node's left and top go when its box changes from `from` to `to` (both in its content's space) so its
 * content stays exactly where it is on the canvas, turned or not: the box's centre moves by the change of centre,
 * through the node's transform.
 */
export function keepPlace(node: NodeData, from: Box, to: Box): { left: number; top: number } {
  const m = linearPart(node, from.width, from.height);
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);
  const left = px(node.styles.left) ?? 0;
  const top = px(node.styles.top) ?? 0;
  return {
    left: left + from.width / 2 + (m.a * dx + m.c * dy) - to.width / 2,
    top: top + from.height / 2 + (m.b * dx + m.d * dy) - to.height / 2,
  };
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** Placed by left and top (top level, or absolutely positioned), as opposed to laid out by a flex parent. */
const isPlaced = (node: NodeData) => node.parentId === null || node.styles.position === "absolute";

/**
 * Brings every live boolean group's result up to date with its children, in the transaction it is called in.
 * Groups whose inputs didn't change are skipped (the stored key says so), so calling it after every change is cheap.
 * A group with no children left goes too, as in Figma.
 */
export function syncBooleans(doc: CanvasDoc): void {
  const ids = booleanIds(doc);
  if (!ids.length) return;
  if (!paper) {
    // Worked out once the engine is here; until then the stored results stay as they are.
    owed.add(doc);
    void loadBooleanEngine();
    return;
  }
  for (const id of ids) {
    try {
      syncOne(doc, id);
    } catch (error) {
      // A result that can't be worked out keeps the last one; the change that caused it still goes through.
      console.warn(`Boolean ${id}: ${error instanceof Error ? error.message : String(error)}`);
      doc.nodesMap.get(id)?.set("booleanKey", "failed");
    }
  }
}

function syncOne(doc: CanvasDoc, id: string) {
  const map = doc.nodesMap.get(id);
  const node = doc.node(id);
  const group = node?.boolean;
  if (!map || !node || !group || node.type !== "svg") return;
  const childIds = doc.childIds(id);
  if (!childIds.length) {
    doc.deleteNodes([id]);
    return;
  }
  // The group was resized (its handles, or a width typed in): its children scale with it, about its corner.
  const width = px(node.styles.width);
  const height = px(node.styles.height);
  const sx = width !== null && group.w > 0 ? width / group.w : 1;
  const sy = height !== null && group.h > 0 ? height / group.h : 1;
  const resized = Math.abs(sx - 1) > 1e-6 || Math.abs(sy - 1) > 1e-6;
  if (resized) scaleChildren(doc, childIds, group, sx, sy);

  const children = childIds.map((child) => doc.requireNode(child));
  const key = inputKey(doc, group.op, children);
  if (!resized && map.get("booleanKey") === key) return;

  const outlines: Outline[] = [];
  for (const child of children) {
    if (child.hidden) continue;
    const outline = nodeOutline(doc, child);
    if (outline) outlines.push(outline);
  }
  const result = combineOutlines(group.op, outlines);
  const bounds = pathBounds(result);
  const from: Box = { x: group.x, y: group.y, width: width ?? group.w, height: height ?? group.h };
  if (!bounds) {
    // Nothing left (an intersection of shapes that don't meet): the result is empty, the box stays.
    writeResult(doc, node, "", from);
    map.set("boolean", { ...group, w: from.width, h: from.height } satisfies BooleanGroup);
    map.set("booleanKey", key);
    return;
  }
  const raw = padBox(bounds);
  const box: Box = { x: round3(raw.x), y: round3(raw.y), width: round3(raw.width), height: round3(raw.height) };
  writeResult(doc, node, serializePath(translatePaths(result, -box.x, -box.y)), box);
  const styles: StyleInput = { width: box.width, height: box.height };
  if (isPlaced(node)) Object.assign(styles, keepPlace(node, from, box));
  doc.updateStyles(id, styles);
  map.set("boolean", { op: group.op, x: box.x, y: box.y, w: box.width, h: box.height } satisfies BooleanGroup);
  map.set("booleanKey", key);
}

/** The result's path written into the group's SVG, keeping its paint (fill, stroke) and anything else on it. */
function writeResult(doc: CanvasDoc, node: NodeData, d: string, box: Box) {
  const markup = resultMarkup(node, d, box);
  if (markup !== node.svg) doc.setSvg(node.id, markup);
}

function resultMarkup(node: NodeData, d: string, box: Box): string {
  const size = { x: 0, y: 0, width: box.width, height: box.height };
  let markup = node.svg && svgPaths(node.svg).length ? node.svg : pathSvg("", size, { fill: "#000000" });
  markup = setSvgPathD(markup, 0, d);
  markup = setSvgPathAttrs(markup, 0, { "fill-rule": "evenodd" });
  return setSvgRootAttrs(markup, {
    width: String(box.width),
    height: String(box.height),
    viewBox: `0 0 ${box.width} ${box.height}`,
    preserveAspectRatio: "none",
    overflow: "visible",
  });
}

/**
 * Boolean groups inside an instance draw their main's result, which stays right until an override moves, reshapes
 * or hides one of their operands. Those groups are worked out again on the expansion itself, deepest first, so an
 * instance can differ from its main without anything being written to the doc.
 */
export function refreshInstanceBooleans(doc: CanvasDoc, expansion: Expansion): void {
  if (!expansion.overridden.size) return;
  // Until the engine loads, an instance shows its main's results; the editor expands instances again once it has.
  if (!paper) {
    if (expansion.nodes.size && [...expansion.nodes.values()].some((node) => node.boolean)) void loadBooleanEngine();
    return;
  }
  const depth = (node: NodeData) => {
    let n = 0;
    for (let at = node.parentId; at && expansion.nodes.has(at); at = expansion.nodes.get(at)?.parentId ?? null) n++;
    return n;
  };
  const groups = [...expansion.nodes.values()].filter((node) => node.boolean && node.type === "svg");
  groups.sort((a, b) => depth(b) - depth(a));
  const changed = expansion.overridden;
  for (const node of groups) {
    const group = node.boolean as BooleanGroup;
    const children = (expansion.children.get(node.id) ?? []).flatMap((id) => expansion.nodes.get(id) ?? []);
    if (!children.some((child) => changed.has(child.id))) continue;
    try {
      const outlines: Outline[] = [];
      for (const child of children) {
        if (child.hidden) continue;
        const outline = nodeOutline(doc, child);
        if (outline) outlines.push(outline);
      }
      const result = combineOutlines(group.op, outlines);
      const bounds = pathBounds(result);
      const from: Box = { x: group.x, y: group.y, width: group.w, height: group.h };
      if (!bounds) {
        node.svg = resultMarkup(node, "", from);
      } else {
        const raw = padBox(bounds);
        const box: Box = { x: round3(raw.x), y: round3(raw.y), width: round3(raw.width), height: round3(raw.height) };
        node.svg = resultMarkup(node, serializePath(translatePaths(result, -box.x, -box.y)), box);
        const styles: Styles = { ...node.styles, width: `${box.width}px`, height: `${box.height}px` };
        if (node.styles.position === "absolute") {
          const place = keepPlace(node, from, box);
          styles.left = `${place.left}px`;
          styles.top = `${place.top}px`;
        }
        node.styles = styles;
        node.boolean = { op: group.op, x: box.x, y: box.y, w: box.width, h: box.height };
      }
      changed.add(node.id);
    } catch (error) {
      console.warn(`Boolean ${node.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/**
 * A group resized along its own axes scales its children's space about the result's corner. Each child is rebased
 * exactly: its own turn and the scale compose into one map, which becomes its new size and transform (a turned child
 * under an uneven scale gains a skew, as it would inside a scaled Figma group).
 */
function scaleChildren(doc: CanvasDoc, ids: string[], group: BooleanGroup, sx: number, sy: number) {
  const scale: Matrix = { a: sx, b: 0, c: 0, d: sy, e: group.x - sx * group.x, f: group.y - sy * group.y };
  for (const id of ids) {
    const child = doc.requireNode(id);
    const box = placeOf(child);
    if (!box) continue;
    const rebased = rebase(doc, child, box, multiply(scale, nodeMap(child, box)));
    doc.updateStyles(id, rebased.styles);
    if (rebased.svg !== undefined) doc.setSvg(id, rebased.svg);
  }
}

// ---- Placement maths: where a layer is drawn, as an affine map ----

/** A placed layer's box in its parent, from its styles: left and top, width and height (or an SVG's viewBox). */
function placeOf(node: NodeData): Box | null {
  const size = nodeSize(node);
  if (!size) return null;
  return { x: px(node.styles.left) ?? 0, y: px(node.styles.top) ?? 0, ...size };
}

/** A layer's own box (0,0 at its top left, before its transform) to its parent's content space. */
function nodeMap(node: NodeData, box: Box): Matrix {
  return multiply({ ...IDENTITY, e: box.x, f: box.y }, cssTransform(nodeStyles(node), box.width, box.height));
}

/** A length out of a border shorthand ("2px solid red"), or a width longhand. */
function borderSide(styles: Styles, side: "Left" | "Top"): number {
  const own = px(styles[`border${side}Width`]);
  if (own !== null) return own;
  const widths = (styles.borderWidth ?? "").trim().split(/\s+/).filter(Boolean);
  if (widths.length) {
    // 1 to 4 values, top right bottom left.
    const value = side === "Top" ? widths[0] : (widths[3] ?? widths[1] ?? widths[0]);
    return px(value) ?? 0;
  }
  for (const shorthand of [styles[`border${side}`], styles.border]) {
    const match = /(-?\d*\.?\d+)px/.exec(shorthand ?? "");
    if (match) return Number(match[1]);
  }
  return 0;
}

/**
 * Where a layer's placed children are measured from, in its own box: inside its border (CSS's padding box), or for a
 * boolean group the corner of its children's space.
 */
function contentMap(node: NodeData): Matrix {
  if (node.boolean) return { ...IDENTITY, e: -node.boolean.x, f: -node.boolean.y };
  return { ...IDENTITY, e: borderSide(node.styles, "Left"), f: borderSide(node.styles, "Top") };
}

export function invert(m: Matrix): Matrix {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-12) throw new Error("A layer is scaled to nothing, so nothing can be placed in it.");
  return {
    a: m.d / det,
    b: -m.b / det,
    c: -m.c / det,
    d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det,
    f: (m.b * m.e - m.a * m.f) / det,
  };
}

/** The laid-out box of a layer: one the caller measured (a flex child), else its own place. */
function boxOf(node: NodeData, boxes: Record<string, Box> | undefined): Box {
  const box = boxes?.[node.id] ?? placeOf(node);
  const flowing = node.parentId !== null && node.styles.position !== "absolute";
  if (!box || (flowing && !boxes?.[node.id]))
    throw new Error(`"${node.name}" is laid out by its frame, so its place can't be worked out here.`);
  return box;
}

/** A layer's own box to the page, through every ancestor's place, transform and border. */
export function worldMap(doc: CanvasDoc, node: NodeData, boxes?: Record<string, Box>): Matrix {
  const own = nodeMap(node, boxOf(node, boxes));
  if (!node.parentId) return own;
  const parent = doc.requireNode(node.parentId);
  return multiply(multiply(worldMap(doc, parent, boxes), contentMap(parent)), own);
}

const deg = (radians: number) => Math.round(((radians * 180) / Math.PI) * 1000) / 1000;

/**
 * A layer redrawn by the map `to` (its own box to the space it will be placed in), written the canvas's way: a new
 * size for the scale along its own axes, then rotate, skew and a flip as its transform about its centre, and left
 * and top. Its content stretches with its box: px corner radii scale with it, and an SVG that kept its aspect is
 * set to fill its box over exactly the viewBox it showed. Exact for any map.
 */
export function rebase(doc: CanvasDoc, node: NodeData, box: Box, to: Matrix): { styles: StyleInput; svg?: string } {
  const sx = Math.hypot(to.a, to.b);
  if (sx < 1e-9) throw new Error(`"${node.name}" would be scaled to nothing.`);
  const q1 = { x: to.a / sx, y: to.b / sx };
  const u12 = q1.x * to.c + q1.y * to.d;
  const u22 = -q1.y * to.c + q1.x * to.d;
  if (Math.abs(u22) < 1e-9) throw new Error(`"${node.name}" would be flattened to a line.`);
  const sy = Math.abs(u22);
  const width = box.width * sx;
  const height = box.height * sy;
  // What is left once the box takes the scale: a turn, a skew and maybe a flip, about the new centre.
  const linear = { a: to.a / sx, b: to.b / sx, c: to.c / sy, d: to.d / sy };
  const left = to.e - width / 2 + (linear.a * width + linear.c * height) / 2;
  const top = to.f - height / 2 + (linear.b * width + linear.d * height) / 2;
  const turn = deg(Math.atan2(to.b, to.a));
  const skew = deg(Math.atan(u12 / u22));
  const parts = [
    Math.abs(turn) > 1e-3 ? `rotate(${turn}deg)` : "",
    Math.abs(skew) > 1e-3 ? `skewX(${skew}deg)` : "",
    u22 < 0 ? "scaleY(-1)" : "",
  ].filter(Boolean);
  const styles: StyleInput = {
    left: round3(left),
    top: round3(top),
    width: round3(width),
    height: round3(height),
    transform: parts.length ? parts.join(" ") : null,
    transformOrigin: null,
  };
  const stretched = Math.abs(sx - 1) > 1e-6 || Math.abs(sy - 1) > 1e-6;
  if (!stretched) return { styles };
  if (node.type === "svg" && node.svg) {
    const preserve = svgRootAttrs(node.svg).preserveAspectRatio ?? "xMidYMid meet";
    const viewBox = svgViewBox(node.svg);
    if (preserve.trim() === "none" || !viewBox) return { styles };
    const fit = viewBoxFit(viewBox, box.width, box.height, preserve);
    const shown = [viewBox.x - fit.tx / fit.sx, viewBox.y - fit.ty / fit.sy, box.width / fit.sx, box.height / fit.sy];
    return {
      styles,
      svg: setSvgRootAttrs(node.svg, {
        viewBox: shown.map((n) => String(round3(n))).join(" "),
        preserveAspectRatio: "none",
      }),
    };
  }
  if (node.type === "rectangle" || node.type === "frame" || node.type === "shape") {
    const radii = cornerRadii(node.styles, box.width, box.height, doc.tokenDeclarations("light"));
    if (radii.some((r) => r.x > 0 || r.y > 0)) {
      const corner = (r: Radius) => `${round3(r.x * sx)}px ${round3(r.y * sy)}px`;
      Object.assign(styles, {
        borderRadius: null,
        borderTopLeftRadius: corner(radii[0]),
        borderTopRightRadius: corner(radii[1]),
        borderBottomRightRadius: corner(radii[2]),
        borderBottomLeftRadius: corner(radii[3]),
      });
    }
  }
  return { styles };
}

/** Layers in the order they are painted, across the page: a parent before its children, earlier siblings first. */
function paintOrder(doc: CanvasDoc, ids: string[]): string[] {
  const path = (id: string): number[] => {
    const node = doc.requireNode(id);
    const at = doc.childIds(node.parentId, node.pageId).indexOf(id);
    return node.parentId ? [...path(node.parentId), at] : [at];
  };
  const paths = new Map(ids.map((id) => [id, path(id)]));
  return [...ids].sort((a, b) => {
    const pa = paths.get(a) as number[];
    const pb = paths.get(b) as number[];
    for (let i = 0; i < Math.min(pa.length, pb.length); i++) if (pa[i] !== pb[i]) return (pa[i] ?? 0) - (pb[i] ?? 0);
    return pa.length - pb.length;
  });
}

// ---- Making, switching and flattening groups ----

/** The colour a group's result is filled with: its bottom operand's, as Figma does. */
function paintOf(node: NodeData): string {
  if (node.type === "svg" && node.svg) {
    const shape = drawnShapes(node.svg)[0];
    const root = svgRootAttrs(node.svg);
    const usable = (value: string | undefined) => !!value && value !== "none" && !value.startsWith("url(");
    for (const value of [shape?.attrs.fill, root.fill, shape?.attrs.stroke, root.stroke])
      if (usable(value)) return value as string;
    return "#000000";
  }
  const background = node.styles.backgroundColor ?? node.styles.background;
  if (background && !/gradient|url\(/.test(background)) return background;
  return "#D9D9D9";
}

export type BooleanOptions = {
  /** Each operand's laid-out box in its parent (before its transform), for nodes a flex parent lays out. */
  boxes?: Record<string, Box>;
  name?: string;
};

/** Styles that only mean something to a flex parent or a static flow, cleared when a layer becomes placed. */
const FLOW_STYLES: StyleInput = {
  right: null,
  bottom: null,
  margin: null,
  flexGrow: null,
  flexShrink: null,
  flexBasis: null,
  alignSelf: null,
};

/**
 * Makes a live boolean group of layers, as Figma does: in the parent of the top one (in paint order), right above
 * it. The children keep their look and their place on the canvas: a layer from another frame is rebased exactly
 * into the group's space through every frame's place, transform and border on the way. Text has to be outlined first
 * (it has no outline of its own until then). `boxes` gives the laid-out boxes of layers a flex parent places, for
 * the operands and their frames.
 */
export function booleanNodes(doc: CanvasDoc, ids: string[], op: BooleanOp, options: BooleanOptions = {}): string {
  const roots = doc.roots(ids);
  if (roots.length < 2) throw new Error("A boolean needs at least two layers.");
  const first = doc.requireNode(roots[0] as string);
  if (roots.some((id) => doc.requireNode(id).pageId !== first.pageId))
    throw new Error("Boolean layers need to be on the same page.");
  const ordered = paintOrder(doc, roots);
  for (const id of ordered) {
    const node = doc.requireNode(id);
    if (node.type === "text") throw new Error(`"${node.name}" is text. Outline it first.`);
    if (!nodeSize(node) && !options.boxes?.[id]) throw new Error(`"${node.name}" has no fixed size to combine.`);
  }
  const top = doc.requireNode(ordered[ordered.length - 1] as string);
  const target = top.parentId ? doc.requireNode(top.parentId) : null;

  // Every operand as a box in the target's content space: its own place when it is already there, else rebased.
  const places = new Map<string, { box: Box; styles: StyleInput; svg?: string }>();
  for (const id of ordered) {
    const node = doc.requireNode(id);
    if (node.parentId === top.parentId) {
      places.set(id, { box: boxOf(node, options.boxes), styles: {} });
      continue;
    }
    const into = target ? invert(multiply(worldMap(doc, target, options.boxes), contentMap(target))) : IDENTITY;
    const own = boxOf(node, options.boxes);
    const rebased = rebase(doc, node, own, multiply(into, worldMap(doc, node, options.boxes)));
    const s = rebased.styles;
    places.set(id, {
      box: { x: Number(s.left), y: Number(s.top), width: Number(s.width), height: Number(s.height) },
      styles: s,
      svg: rebased.svg,
    });
  }
  // The children's space starts at the corner of their boxes; the result's box is worked out when this
  // transaction ends.
  const boxes = [...places.values()].map((place) => place.box);
  const minX = Math.min(...boxes.map((b) => b.x));
  const minY = Math.min(...boxes.map((b) => b.y));
  const width = Math.max(...boxes.map((b) => b.x + b.width)) - minX;
  const height = Math.max(...boxes.map((b) => b.y + b.height)) - minY;
  const bottom = doc.requireNode(ordered[0] as string);
  const siblings = doc.childIds(top.parentId, top.pageId);
  return doc.transact(() => {
    const flex = !!target && target.type === "frame" && target.styles.display === "flex";
    const placed = !target || !flex || isPlaced(top);
    const styles: StyleInput = { width, height };
    if (placed) {
      styles.left = minX;
      styles.top = minY;
      if (target) styles.position = "absolute";
    }
    const id = doc.createNode(
      {
        type: "svg",
        name: options.name ?? BOOLEAN_NAMES[op],
        svg: pathSvg("", { x: 0, y: 0, width, height }, { fill: paintOf(bottom) }),
        styles,
        boolean: { op, x: 0, y: 0, w: width, h: height },
      },
      { parentId: top.parentId, pageId: top.pageId, index: siblings.indexOf(top.id) + 1 },
    );
    doc.moveNodes(ordered, { parentId: id });
    for (const child of ordered) {
      const place = places.get(child) as { box: Box; styles: StyleInput; svg?: string };
      if (place.svg !== undefined) doc.setSvg(child, place.svg);
      doc.updateStyles(child, {
        ...place.styles,
        ...FLOW_STYLES,
        position: "absolute",
        left: place.box.x - minX,
        top: place.box.y - minY,
        width: place.box.width,
        height: place.box.height,
      });
    }
    return id;
  });
}

/**
 * Releases boolean groups (Ungroup): their children go into the group's parent, right where the group was, drawn
 * exactly where they were. The group's own transform is composed into each child's (a turned group gives its
 * children its turn), then the group goes. Returns the released children.
 */
export function releaseBooleans(doc: CanvasDoc, ids: string[], options: BooleanOptions = {}): string[] {
  const released: string[] = [];
  doc.transact(() => {
    for (const id of doc.roots(ids)) {
      const group = doc.node(id);
      if (!group?.boolean) continue;
      const map = multiply(nodeMap(group, boxOf(group, options.boxes)), contentMap(group));
      const children = doc.childIds(id);
      const moves = children.map((child) => {
        const node = doc.requireNode(child);
        const box = placeOf(node);
        return box ? { child, ...rebase(doc, node, box, multiply(map, nodeMap(node, box))) } : null;
      });
      const index = doc.siblingIds(id).indexOf(id);
      doc.moveNodes(children, { parentId: group.parentId, pageId: group.pageId, index });
      for (const move of moves) {
        if (!move) continue;
        if (move.svg !== undefined) doc.setSvg(move.child, move.svg);
        doc.updateStyles(move.child, { ...move.styles, position: group.parentId ? "absolute" : null });
      }
      doc.deleteNodes([id]);
      released.push(...children);
    }
  });
  return released;
}

/** Switches a group's operation; the result follows when the transaction ends. */
export function setBooleanOp(doc: CanvasDoc, ids: string[], op: BooleanOp): void {
  doc.transact(() => {
    for (const id of ids) {
      const map = doc.nodesMap.get(id);
      const group = map?.get("boolean") as BooleanGroup | undefined;
      if (!map || !group || group.op === op) continue;
      map.set("boolean", { ...group, op });
      // A name that was the old operation's follows the new one.
      if (map.get("name") === BOOLEAN_NAMES[group.op]) map.set("name", BOOLEAN_NAMES[op]);
    }
  });
}

/**
 * Bakes a group's result into a plain path (Figma's Flatten): the children go, the SVG stays as it is. Other
 * layers (rectangles, ellipses, SVGs) become one path of what they draw, merged when there are several. Returns the
 * ids of the paths made.
 */
export function flattenNodes(doc: CanvasDoc, ids: string[], options: BooleanOptions = {}): string[] {
  const roots = doc.roots(ids);
  if (!roots.length) return [];
  return doc.transact(() => {
    const out: string[] = [];
    const shapes: string[] = [];
    for (const id of roots) {
      const node = doc.requireNode(id);
      if (node.boolean) {
        doc.deleteNodes(doc.childIds(id));
        const map = doc.nodesMap.get(id);
        map?.delete("boolean");
        map?.delete("booleanKey");
        out.push(id);
      } else if (node.type === "text") throw new Error(`"${node.name}" is text. Outline it first.`);
      else shapes.push(id);
    }
    if (shapes.length === 1) out.push(toPath(doc, shapes[0] as string, options.boxes?.[shapes[0] as string]));
    else if (shapes.length > 1) {
      // Several layers: merged into one, which is what one path of all their outlines draws.
      const group = booleanNodes(doc, shapes, "union", options);
      doc.syncBooleans();
      const name = doc.requireNode(doc.childIds(group)[0] as string).name;
      out.push(...flattenNodes(doc, [group]));
      doc.rename(group, name);
    }
    return out;
  });
}

/** One layer as a path of what it draws, in its place. */
function toPath(doc: CanvasDoc, id: string, place?: Box): string {
  const node = doc.requireNode(id);
  const size = place ?? nodeSize(node);
  if (!size) throw new Error(`"${node.name}" has no fixed size to turn into a path.`);
  const local = localOutline(doc, node, size.width, size.height);
  if (!local) throw new Error(`"${node.name}" has no outline to turn into a path.`);
  const paths = combineOutlines("union", [local]);
  return replaceWithPath(doc, id, serializePath(paths), { fill: paintOf(node), place });
}

/**
 * Replaces a layer with an SVG holding one path, `d` given in the layer's own box (0,0 at its top left, before its
 * transform). The path's bounds become the new box, placed so nothing moves on the canvas, turned or not; the layer
 * keeps its name, transform, opacity, blending and filters. Used by flatten, outline text and outline stroke.
 */
export function replaceWithPath(
  doc: CanvasDoc,
  id: string,
  d: string,
  options: { fill?: string; fillRule?: "nonzero" | "evenodd"; place?: Box } = {},
): string {
  return replaceWithPaths(doc, id, [{ d, fill: options.fill, fillRule: options.fillRule }], options);
}

/** A filled path of a layer being replaced: its data in the layer's own box, its colour and fill rule. */
export type PathLayer = { d: string; fill?: string; fillRule?: "nonzero" | "evenodd" };

/**
 * replaceWithPath with several paths in one SVG, painted in order (a border whose sides have different colours).
 * The new box is the bounds of all of them.
 */
export function replaceWithPaths(
  doc: CanvasDoc,
  id: string,
  layers: PathLayer[],
  options: { place?: Box } = {},
): string {
  const node = doc.requireNode(id);
  const size = options.place ?? nodeSize(node);
  const parsed = layers.map((layer) => parsePath(layer.d));
  const bounds = pathBounds(parsed.flat());
  if (!bounds || !size) throw new Error(`"${node.name}" draws nothing to make a path of.`);
  const raw = padBox(bounds);
  const box: Box = { x: round3(raw.x), y: round3(raw.y), width: round3(raw.width), height: round3(raw.height) };
  const local = parsed.map((paths) => escapeAttr(serializePath(translatePaths(paths, -box.x, -box.y))));
  let markup = pathSvg("", { x: 0, y: 0, width: box.width, height: box.height });
  const elements = layers
    .map(
      (layer, i) =>
        `<path d="${local[i]}" fill="${escapeAttr(layer.fill ?? "#000000")}" fill-rule="${layer.fillRule ?? "nonzero"}"/>`,
    )
    .join("");
  markup = markup.replace(/<path\b[^>]*\/>/, elements);
  const styles: StyleInput = { width: box.width, height: box.height };
  const drawn = nodeStyles(node);
  for (const prop of ["transform", "transformOrigin", "opacity", "mixBlendMode", "filter", "position"]) {
    if (drawn[prop]) styles[prop] = drawn[prop];
  }
  // A layer a flex parent lays out stays in the flow, at its new size.
  if (isPlaced(node))
    Object.assign(styles, keepPlace(node, { x: 0, y: 0, width: size.width, height: size.height }, box));
  return doc.transact(() => {
    const siblings = doc.siblingIds(id);
    const [made] = doc.insertSpecs(
      [
        {
          type: "svg",
          name: node.name,
          svg: markup,
          styles,
          locked: node.locked,
          hidden: node.hidden,
          constraints: node.constraints,
          exports: node.exports,
        },
      ],
      { parentId: node.parentId, pageId: node.pageId, index: siblings.indexOf(id) },
    );
    doc.deleteNodes([id]);
    return made as string;
  });
}
