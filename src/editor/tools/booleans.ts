import {
  BOOLEAN_NAMES,
  type BooleanOp,
  combineOutlines,
  cornerRadii,
  loadBooleanEngine,
  type NodeData,
  type PathLayer,
  paths,
  px,
  roundedRectPath,
} from "@straye/doc";
import type { EditorStore } from "../store";
import { outlineStroke, outlineSvgStrokes } from "./stroke-outline";

// Boolean operations in the editor: make a live group from the selection (outlining text first), switch a group's
// operation, flatten, release a group's children, and outline text and strokes. The geometry and the doc changes are
// @straye/doc's (boolean.ts); this file measures what only the canvas knows (layout boxes in a flex parent, the
// glyphs of text) and turns each command into one undo step.

type Box = { x: number; y: number; width: number; height: number };

/** Layers a command can take: selected, unlocked, on this page. */
function selected(store: EditorStore): NodeData[] {
  const ids = store.doc.roots(store.view.selection);
  return ids
    .map((id) => store.node(id))
    .filter((node): node is NodeData => !!node && !store.isLocked(node.id) && node.pageId === store.view.pageId);
}

/** Layers with an outline of their own (text needs outlining first, which booleans do on their way). */
const shapeLike = (node: NodeData) =>
  node.type === "rectangle" || node.type === "frame" || node.type === "shape" || node.type === "svg";

/**
 * Whether the selection can be combined: two layers or more (from any frames on the page, as in Figma), or boolean
 * groups to switch.
 */
export function canBoolean(store: EditorStore): boolean {
  const nodes = selected(store);
  if (!nodes.length || store.view.readOnly) return false;
  if (nodes.every((node) => node.boolean)) return true;
  return nodes.length >= 2 && nodes.every((node) => shapeLike(node) || node.type === "text");
}

/** Whether Flatten has something to bake: a boolean group, or shapes and text to turn into paths. */
export function canFlatten(store: EditorStore): boolean {
  const nodes = selected(store);
  if (!nodes.length || store.view.readOnly) return false;
  return nodes.every(
    (node) =>
      node.boolean ||
      node.type === "text" ||
      node.type === "rectangle" ||
      node.type === "shape" ||
      node.type === "svg" ||
      (node.type === "frame" && !store.childIds(node.id).length),
  );
}

/** Laid-out boxes for layers and every frame above them, so the doc can place layers across frames exactly. */
function chainBoxes(store: EditorStore, nodes: NodeData[]): Record<string, Box> {
  const boxes: Record<string, Box> = {};
  for (const node of nodes) {
    for (const id of [node.id, ...store.ancestors(node.id)]) {
      if (boxes[id]) continue;
      const other = store.node(id);
      const box = other && layoutBox(store, other);
      if (box) boxes[id] = box;
    }
  }
  return boxes;
}

/** A layer's laid-out box in its parent, before its transform, read from the canvas (flex children have no left). */
function layoutBox(store: EditorStore, node: NodeData): Box | null {
  const element = store.elements.get(node.id);
  if (!element) return null;
  const placed = node.parentId === null || node.styles.position === "absolute";
  return {
    x: placed ? (px(node.styles.left) ?? element.offsetLeft) : element.offsetLeft,
    y: placed ? (px(node.styles.top) ?? element.offsetTop) : element.offsetTop,
    // Sizes in px from the styles where they are set: offsetWidth rounds to whole pixels.
    width: px(node.styles.width) ?? element.offsetWidth,
    height: px(node.styles.height) ?? element.offsetHeight,
  };
}

/** Outlines every text layer among `nodes` (async: fonts load), ready to swap in. */
async function textOutlines(store: EditorStore, nodes: NodeData[]) {
  const out = new Map<string, { d: string; fill: string; layers?: { d: string; fill: string }[] }>();
  for (const node of nodes) {
    if (node.type !== "text") continue;
    // The exporters are their own chunk, loaded the first time text is outlined.
    const { outlineText } = await import("../exporters");
    const outline = await outlineText(store, node.id);
    if (!outline) throw new Error(`"${node.name}" has no text to outline.`);
    out.set(node.id, outline);
  }
  return out;
}

/**
 * Swaps outlined text for paths, inside an edit. Returns the ids to use from then on, and the boxes of anything a flex
 * parent lays out (the new path takes the text's place in the flow, at the size of its glyphs).
 */
function swapText(
  store: EditorStore,
  nodes: NodeData[],
  outlines: Map<string, { d: string; fill: string; layers?: { d: string; fill: string }[] }>,
): { ids: string[]; boxes: Record<string, Box> } {
  const ids: string[] = [];
  const boxes = chainBoxes(store, nodes);
  for (const node of nodes) {
    const box = layoutBox(store, node);
    const outline = outlines.get(node.id);
    if (!outline) {
      ids.push(node.id);
      if (box) boxes[node.id] = box;
      continue;
    }
    const place = box ? { x: 0, y: 0, width: box.width, height: box.height } : undefined;
    // Runs in several colours outline as one path per colour (@straye/doc rich-text.ts).
    const id = outline.layers
      ? store.doc.replaceWithPaths(node.id, outline.layers, { place })
      : store.doc.replaceWithPath(node.id, outline.d, { fill: outline.fill, place });
    ids.push(id);
    const bounds = paths.pathBounds(paths.parsePath(outline.d));
    if (box && bounds) {
      const made = store.doc.requireNode(id);
      const placed = made.parentId === null || made.styles.position === "absolute";
      boxes[id] = {
        x: placed ? (px(made.styles.left) ?? 0) : box.x + bounds.x,
        y: placed ? (px(made.styles.top) ?? 0) : box.y + bounds.y,
        width: px(made.styles.width) ?? bounds.width,
        height: px(made.styles.height) ?? bounds.height,
      };
    }
  }
  return { ids, boxes };
}

function report(store: EditorStore, error: unknown) {
  store.onError?.(error instanceof Error ? error : new Error(String(error)));
}

/**
 * Union, subtract, intersect or exclude (Ctrl Alt U, S, I, X): boolean groups in the selection switch to `op`;
 * otherwise the selected layers become a new live group, text outlined on the way.
 */
export async function booleanSelection(store: EditorStore, op: BooleanOp): Promise<void> {
  if (store.view.readOnly) return;
  // paper.js loads with the first boolean (or a file that has one).
  await loadBooleanEngine();
  const nodes = selected(store);
  if (nodes.length && nodes.every((node) => node.boolean)) {
    store.checkpoint();
    store.edit((doc) =>
      doc.setBooleanOp(
        nodes.map((node) => node.id),
        op,
      ),
    );
    store.checkpoint();
    return;
  }
  if (nodes.length < 2) {
    store.notify?.(`Select two layers or more to ${BOOLEAN_NAMES[op].toLowerCase()}`);
    return;
  }
  try {
    const outlines = await textOutlines(store, nodes);
    store.checkpoint();
    const id = store.edit((doc) => {
      const { ids, boxes } = swapText(store, nodes, outlines);
      return doc.booleanNodes(ids, op, { boxes });
    });
    store.checkpoint();
    if (id) store.select([id]);
  } catch (error) {
    report(store, error);
  }
}

/** Switches the selected groups' operation (the inspector's buttons). */
export function setBooleanOp(store: EditorStore, ids: string[], op: BooleanOp) {
  // Groups on the page loaded the engine already; this waits only if it is still on its way.
  void loadBooleanEngine().then(() => {
    store.checkpoint();
    store.edit((doc) => doc.setBooleanOp(ids, op));
    store.checkpoint();
  });
}

/**
 * Ungroup (Ctrl Shift G) on boolean groups: their children come out into the group's parent, where they appear,
 * and the group goes. Returns false when no group is selected, so the frame command can run instead.
 */
export function releaseBooleans(store: EditorStore): boolean {
  const groups = selected(store).filter((node) => node.boolean);
  if (!groups.length || store.view.readOnly) return false;
  store.checkpoint();
  const released = store.edit((doc) =>
    doc.releaseBooleans(
      groups.map((group) => group.id),
      { boxes: chainBoxes(store, groups) },
    ),
  );
  store.checkpoint();
  if (released) store.select(released);
  return true;
}

/**
 * Flatten (Ctrl E): a boolean group's result becomes a plain path and its children go; text becomes its outlines;
 * shapes become one path of what they draw, merged when there are several.
 */
export async function flattenSelection(store: EditorStore): Promise<void> {
  if (store.view.readOnly) return;
  await loadBooleanEngine();
  const nodes = selected(store);
  if (!nodes.length) return;
  try {
    const outlines = await textOutlines(store, nodes);
    store.checkpoint();
    const made = store.edit((doc) => {
      const { ids, boxes } = swapText(store, nodes, outlines);
      // One text layer is done once it is outlined; anything more merges into one path, as in Figma.
      if (nodes.length === 1 && nodes[0]?.type === "text") return ids;
      return doc.flattenNodes(ids, { boxes });
    });
    store.checkpoint();
    if (made?.length) store.select(made);
  } catch (error) {
    report(store, error);
  }
}

/**
 * Ctrl Shift O: text becomes its outlines; an SVG's strokes become filled shapes; a rectangle's or frame's border
 * becomes a path of its own, above it.
 */
export async function outlineSelection(store: EditorStore): Promise<void> {
  if (store.view.readOnly) return;
  await loadBooleanEngine();
  const nodes = selected(store);
  if (!nodes.length) return;
  try {
    const outlines = await textOutlines(store, nodes);
    const strokes = new Map<string, string>();
    for (const node of nodes) {
      if (node.type === "svg" && node.svg && !node.boolean) {
        const markup = await outlineSvgStrokes(node.svg);
        if (markup !== node.svg) strokes.set(node.id, markup);
      }
    }
    const borders = new Map<string, PathLayer[]>();
    for (const node of nodes) {
      if (node.type !== "rectangle" && node.type !== "frame") continue;
      const border = await borderOutline(store, node);
      if (border.length) borders.set(node.id, border);
    }
    if (!outlines.size && !strokes.size && !borders.size) {
      store.notify?.("Nothing to outline: select text, or layers with a stroke or border");
      return;
    }
    store.checkpoint();
    const made = store.edit((doc) => {
      const { ids } = swapText(store, nodes, outlines);
      const out = ids.filter((_, i) => outlines.has(nodes[i]?.id ?? ""));
      for (const [id, markup] of strokes) {
        doc.setSvg(id, markup);
        out.push(id);
      }
      for (const [id, border] of borders) {
        const node = doc.requireNode(id);
        const [copy] = doc.duplicateNodes([id]).ids;
        if (!copy) continue;
        doc.updateStyles(id, BORDER_RESET);
        out.push(doc.replaceWithPaths(copy, border));
        doc.rename(out[out.length - 1] as string, `${node.name} border`);
      }
      return out.filter((id) => doc.has(id));
    });
    store.checkpoint();
    if (made?.length) store.select(made);
  } catch (error) {
    report(store, error);
  }
}

/** Every border property, cleared once a border has become a path of its own. */
const BORDER_RESET: Record<string, null> = Object.fromEntries(
  ["", "Top", "Right", "Bottom", "Left"].flatMap((side) =>
    ["", "Width", "Style", "Color"].map((part) => [`border${side}${part}`, null]),
  ),
);

type Vec = { x: number; y: number };

/**
 * The four sides' shares of a box's border, as CSS splits them: along the line from each outer corner through the
 * inner (padding box) corner, carried on into the box past where a rounded inner corner can reach.
 */
function sideWedges(width: number, height: number, widths: number[], reach: number): string[] {
  const [t = 0, r = 0, b = 0, l = 0] = widths;
  const corner = (outer: Vec, inner: Vec, inward: Vec): Vec => {
    let dx = inner.x - outer.x;
    let dy = inner.y - outer.y;
    if (Math.hypot(dx, dy) < 1e-9) {
      dx = inward.x;
      dy = inward.y;
    }
    const length = Math.hypot(dx, dy);
    const far = length + reach;
    return { x: outer.x + (dx / length) * far, y: outer.y + (dy / length) * far };
  };
  const tl = corner({ x: 0, y: 0 }, { x: l, y: t }, { x: 1, y: 1 });
  const tr = corner({ x: width, y: 0 }, { x: width - r, y: t }, { x: -1, y: 1 });
  const br = corner({ x: width, y: height }, { x: width - r, y: height - b }, { x: -1, y: -1 });
  const bl = corner({ x: 0, y: height }, { x: l, y: height - b }, { x: 1, y: -1 });
  const poly = (points: Vec[]) => `M${points.map((p) => `${p.x} ${p.y}`).join("L")}Z`;
  return [
    poly([{ x: 0, y: 0 }, { x: width, y: 0 }, tr, tl]),
    poly([{ x: width, y: 0 }, { x: width, y: height }, br, tr]),
    poly([{ x: width, y: height }, { x: 0, y: height }, bl, br]),
    poly([{ x: 0, y: height }, { x: 0, y: 0 }, tl, bl]),
  ];
}

const visibleColor = (color: string) => !/^(transparent|rgba\([^)]*,\s*0\))$/.test(color.trim());

/**
 * A box's border as filled paths, one per colour: the ring between its outer edge and its padding edge (both with
 * the corner radii CSS draws), split between the sides as CSS splits it. A uniform dashed or dotted border is
 * dashed along its middle the way the SVG and PDF exports draw it.
 */
async function borderOutline(store: EditorStore, node: NodeData): Promise<PathLayer[]> {
  const element = store.elements.get(node.id);
  if (!element) return [];
  const cs = getComputedStyle(element);
  const widths = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map(
    (value) => Number.parseFloat(value) || 0,
  );
  const lines = [cs.borderTopStyle, cs.borderRightStyle, cs.borderBottomStyle, cs.borderLeftStyle];
  const colors = [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor];
  const shown = widths.map(
    (w, i) => w > 0 && lines[i] !== "none" && lines[i] !== "hidden" && visibleColor(colors[i] ?? ""),
  );
  if (!shown.some(Boolean)) return [];
  const [t = 0, r = 0, b = 0, l = 0] = widths;
  const width = px(node.styles.width) ?? element.offsetWidth;
  const height = px(node.styles.height) ?? element.offsetHeight;
  const outer = cornerRadii(node.styles, width, height, store.doc.tokenDeclarations("light"));
  /** The corner radii pulled in by the border widths on each side (top, right, bottom, left). */
  const inset = (top: number, right: number, bottom: number, left: number) =>
    outer.map((radius, i) => {
      const h = i === 0 || i === 3 ? left : right;
      const v = i < 2 ? top : bottom;
      return { x: Math.max(0, radius.x - h), y: Math.max(0, radius.y - v) };
    }) as typeof outer;

  // One width, style and colour all round, dashed or dotted: a dashed stroke along the border's middle.
  const uniform =
    widths.every((w) => w === t) && lines.every((s) => s === lines[0]) && colors.every((c) => c === colors[0]);
  if (uniform && shown[0] && (lines[0] === "dashed" || lines[0] === "dotted")) {
    const half = t / 2;
    const middle = roundedRectPath(
      { x: half, y: half, width: width - t, height: height - t },
      inset(half, half, half, half),
    );
    const dotted = lines[0] === "dotted";
    const d = await outlineStroke(middle, {
      width: t,
      join: "miter",
      cap: dotted ? "round" : "butt",
      limit: 4,
      dash: dotted ? [0, t * 2] : [t * 2, t],
      dashOffset: 0,
    });
    return d ? [{ d, fill: colors[0] ?? "#000000" }] : [];
  }

  const band = combineOutlines("subtract", [
    { paths: paths.parsePath(roundedRectPath({ x: 0, y: 0, width, height }, outer)), fillRule: "nonzero" },
    {
      paths: paths.parsePath(
        roundedRectPath({ x: l, y: t, width: width - l - r, height: height - t - b }, inset(t, r, b, l)),
      ),
      fillRule: "nonzero",
    },
  ]);
  if (!band.length) return [];
  const reach = Math.max(...outer.flatMap((radius) => [radius.x, radius.y]), ...widths) + 1;
  const wedges = sideWedges(width, height, widths, reach);
  // Sides of one colour are painted as one path.
  const byColor = new Map<string, number[]>();
  shown.forEach((on, i) => {
    if (!on) return;
    const color = colors[i] as string;
    byColor.set(color, [...(byColor.get(color) ?? []), i]);
  });
  const out: PathLayer[] = [];
  for (const [color, sides] of byColor) {
    const region = combineOutlines(
      "union",
      sides.map((i) => ({ paths: paths.parsePath(wedges[i] as string), fillRule: "nonzero" as const })),
    );
    const piece = combineOutlines("intersect", [
      { paths: band, fillRule: "nonzero" },
      { paths: region, fillRule: "nonzero" },
    ]);
    if (piece.length) out.push({ d: paths.serializePath(piece), fill: color, fillRule: "evenodd" });
  }
  return out;
}
