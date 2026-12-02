import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  combineOutlines,
  cornerRadii,
  invert,
  localOutline,
  nodeOutline,
  nodeSize,
  type Outline,
  worldMap,
} from "./boolean";
import { px } from "./css";
import { CanvasDoc } from "./doc";
import { toJsx } from "./export";
import { cubicPoint, parsePath, pathBounds, type SubPath, segments, transformPaths } from "./path";
import { multiply, shapesToPaths, svgPaths } from "./svg-markup";
import { nodeStyles } from "./transform";
import type { BooleanOp } from "./types";

// ---- Geometry helpers ----

const rect = (x: number, y: number, w: number, h: number) => `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
const circle = (cx: number, cy: number, r: number) =>
  `M${cx - r} ${cy}A${r} ${r} 0 1 0 ${cx + r} ${cy}A${r} ${r} 0 1 0 ${cx - r} ${cy}Z`;
const outline = (d: string, fillRule: Outline["fillRule"] = "nonzero"): Outline => ({ paths: parsePath(d), fillRule });

const flattened = new WeakMap<SubPath[], { x: number; y: number }[][]>();

/** Each subpath as a fine polygon, closed. */
function polygons(paths: SubPath[]) {
  const cached = flattened.get(paths);
  if (cached) return cached;
  const out = paths.map((path) => {
    const points = [{ x: path.anchors[0]?.x ?? 0, y: path.anchors[0]?.y ?? 0 }];
    for (const s of segments({ ...path, closed: true }))
      for (let i = 1; i <= 64; i++) points.push(cubicPoint(s, i / 64));
    return points;
  });
  flattened.set(paths, out);
  return out;
}

function inside(paths: SubPath[], x: number, y: number, rule: Outline["fillRule"]) {
  let winding = 0;
  let crossings = 0;
  for (const polygon of polygons(paths)) {
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i] as { x: number; y: number };
      const b = polygon[(i + 1) % polygon.length] as { x: number; y: number };
      if (a.y <= y !== b.y <= y && a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x) > x) {
        winding += b.y > a.y ? 1 : -1;
        crossings++;
      }
    }
  }
  return rule === "evenodd" ? crossings % 2 === 1 : winding !== 0;
}

/**
 * How many points of a grid the result gets wrong against the operation applied point by point to the inputs. The
 * grid is offset from whole numbers so no sample sits on an edge. The result must fill the same under both rules
 * (its subpaths never overlap).
 */
function mismatches(op: BooleanOp, inputs: Outline[], result: SubPath[], extent = 120) {
  let wrong = 0;
  for (let i = 0; i < extent; i++) {
    for (let j = 0; j < extent; j++) {
      const x = -10 + i + 0.37;
      const y = -10 + j + 0.41;
      const hits = inputs.map((input) => inside(input.paths, x, y, input.fillRule));
      const [first = false, ...rest] = hits;
      const want =
        op === "union"
          ? hits.some(Boolean)
          : op === "intersect"
            ? hits.every(Boolean)
            : op === "subtract"
              ? first && !rest.some(Boolean)
              : hits.filter(Boolean).length % 2 === 1;
      if (inside(result, x, y, "nonzero") !== want || inside(result, x, y, "evenodd") !== want) wrong++;
    }
  }
  return wrong;
}

const OPS: BooleanOp[] = ["union", "subtract", "intersect", "exclude"];

function checkAll(inputs: Outline[]) {
  for (const op of OPS) {
    const result = combineOutlines(op, inputs);
    expect(mismatches(op, inputs, result), op).toBe(0);
  }
}

// ---- Geometry ----

describe("boolean geometry", () => {
  it("combines overlapping shapes with every operation", () => {
    checkAll([outline(rect(0, 0, 60, 60)), outline(rect(30, 30, 60, 60))]);
  });

  it("cuts holes and keeps them as separate subpaths", () => {
    const inputs = [outline(rect(0, 0, 90, 90)), outline(rect(30, 30, 30, 30))];
    checkAll(inputs);
    const ring = combineOutlines("subtract", inputs);
    expect(ring).toHaveLength(2);
  });

  it("merges shapes that only touch along an edge into one outline", () => {
    const inputs = [outline(rect(0, 0, 50, 50)), outline(rect(50, 0, 50, 50))];
    checkAll(inputs);
    const merged = combineOutlines("union", inputs);
    expect(merged).toHaveLength(1);
    expect(pathBounds(merged)).toEqual({ x: 0, y: 0, width: 100, height: 50 });
  });

  it("handles shapes touching at a corner and partly coincident edges", () => {
    checkAll([outline(rect(0, 0, 50, 50)), outline(rect(50, 50, 40, 40))]);
    checkAll([outline(rect(0, 0, 50, 50)), outline(rect(50, 20, 40, 50))]);
    checkAll([outline(rect(0, 0, 90, 90)), outline(rect(0, 0, 45, 90))]);
  });

  it("handles identical shapes", () => {
    checkAll([outline(rect(10, 10, 50, 50)), outline(rect(10, 10, 50, 50))]);
    checkAll([outline(circle(50, 50, 40)), outline(circle(50, 50, 40))]);
    expect(combineOutlines("subtract", [outline(rect(10, 10, 50, 50)), outline(rect(10, 10, 50, 50))])).toEqual([]);
  });

  it("reads self-intersecting shapes by their fill rule", () => {
    const star = "M50 0L79 90L2 35H98L21 90Z";
    for (const rule of ["nonzero", "evenodd"] as const) {
      const inputs = [outline(star, rule), outline(circle(80, 80, 15))];
      checkAll(inputs);
      // The pentagon in the middle is filled under nonzero and a hole under evenodd.
      expect(inside(combineOutlines("union", inputs), 50, 45, "nonzero")).toBe(rule === "nonzero");
    }
  });

  it("keeps nested holes and islands", () => {
    const target = `${rect(0, 0, 100, 100)} ${rect(20, 20, 60, 60)} ${rect(35, 35, 30, 30)}`;
    const inputs = [outline(target, "evenodd"), outline(circle(80, 80, 25))];
    checkAll(inputs);
    const result = combineOutlines("subtract", inputs);
    expect(inside(result, 50, 50, "nonzero")).toBe(true);
    expect(inside(result, 27, 50, "nonzero")).toBe(false);
    // Subpaths drawn the same way round overlap under nonzero: they fill as one.
    checkAll([outline(`${rect(0, 0, 60, 60)} ${rect(30, 30, 60, 60)}`), outline(circle(50, 50, 15))]);
  });

  it("keeps curves as curves", () => {
    const inputs = [outline(circle(40, 50, 30)), outline(circle(70, 50, 30))];
    checkAll(inputs);
    const union = combineOutlines("union", inputs);
    const segs = union.flatMap((path) => segments(path));
    expect(segs.every((s) => !s.line)).toBe(true);
    // Every point on the result lies on one of the two circles.
    for (const s of segs) {
      for (const t of [0.25, 0.5, 0.75]) {
        const p = cubicPoint(s, t);
        const off = Math.min(
          Math.abs(Math.hypot(p.x - 40, p.y - 50) - 30),
          Math.abs(Math.hypot(p.x - 70, p.y - 50) - 30),
        );
        expect(off).toBeLessThan(0.05);
      }
    }
  });

  it("handles curves that touch inside and concentric circles", () => {
    checkAll([outline(circle(50, 50, 40)), outline(circle(70, 50, 20))]);
    checkAll([outline(circle(50, 50, 40)), outline(circle(50, 50, 20))]);
    checkAll([outline("M10 50C110 -30 110 130 10 50Z"), outline(circle(50, 50, 20))]);
  });

  it("folds more than two shapes in paint order", () => {
    checkAll([outline(rect(0, 0, 80, 80)), outline(circle(20, 20, 15)), outline(circle(60, 60, 15))]);
  });

  it("rewrites basic SVG shapes as paths, keeping their paint", () => {
    const markup =
      '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="38" fill="#fde68a" stroke="#0f766e" stroke-width="12"/>' +
      '<rect x="0" y="0" width="20" height="10" rx="4"/><defs><rect width="5" height="5"/></defs></svg>';
    const out = shapesToPaths(markup);
    const list = svgPaths(out);
    expect(list).toHaveLength(2);
    expect(list[0]?.attrs).toMatchObject({ fill: "#fde68a", stroke: "#0f766e", "stroke-width": "12" });
    expect(list[0]?.attrs.cx).toBeUndefined();
    expect(pathBounds(parsePath(list[0]?.d ?? ""))).toEqual({ x: 12, y: 12, width: 76, height: 76 });
    expect(pathBounds(parsePath(list[1]?.d ?? ""))).toEqual({ x: 0, y: 0, width: 20, height: 10 });
    // Shapes in defs are references, not drawings: left alone.
    expect(out).toContain('<defs><rect width="5" height="5"/></defs>');
  });

  it("works out CSS corner radii, clamped like the browser", () => {
    const pill = cornerRadii({ borderRadius: "9999px" }, 100, 40);
    expect(pill[0]).toEqual({ x: 20, y: 20 });
    const ellipse = cornerRadii({ borderRadius: "50%" }, 100, 40);
    expect(ellipse[2]).toEqual({ x: 50, y: 20 });
    const mixed = cornerRadii({ borderRadius: "10px 20px / 5px", borderTopLeftRadius: "4px" }, 100, 100);
    expect(mixed).toEqual([
      { x: 4, y: 4 },
      { x: 20, y: 5 },
      { x: 10, y: 5 },
      { x: 20, y: 5 },
    ]);
  });
});

// ---- The document ----

function fresh(origin: unknown = "test") {
  const doc = new CanvasDoc(new Y.Doc(), { origin });
  const pageId = doc.ensurePage();
  return { doc, pageId };
}

function shapes(doc: CanvasDoc, pageId: string) {
  const frame = doc.createNode(
    { type: "frame", name: "Icon", styles: { left: 0, top: 0, width: 200, height: 200 } },
    { parentId: null, pageId },
  );
  const square = doc.createNode(
    {
      type: "rectangle",
      name: "Square",
      styles: { position: "absolute", left: 20, top: 20, width: 80, height: 80, backgroundColor: "#ff0000" },
    },
    { parentId: frame },
  );
  const dot = doc.createNode(
    {
      type: "rectangle",
      name: "Dot",
      styles: { position: "absolute", left: 60, top: 60, width: 60, height: 60, borderRadius: "50%" },
    },
    { parentId: frame },
  );
  return { frame, square, dot };
}

const resultD = (doc: CanvasDoc, id: string) => svgPaths(doc.requireNode(id).svg ?? "")[0]?.d ?? "";

/** The group's result in its parent's space: its path moved to the group's place. */
function placedResult(doc: CanvasDoc, id: string): SubPath[] {
  const node = doc.requireNode(id);
  const outline = nodeOutline(doc, node);
  return outline?.paths ?? [];
}

describe("boolean groups", () => {
  it("makes a live group at the top layer's place, children kept and placed in it", () => {
    const { doc, pageId } = fresh();
    const { frame, square, dot } = shapes(doc, pageId);
    const extra = doc.createNode(
      { type: "rectangle", styles: { position: "absolute", left: 0, top: 0 } },
      { parentId: frame },
    );
    const group = doc.booleanNodes([dot, square], "union");
    const node = doc.requireNode(group);
    expect(node.type).toBe("svg");
    expect(node.name).toBe("Union");
    expect(node.boolean?.op).toBe("union");
    expect(doc.childIds(group)).toEqual([square, dot]);
    // Before the layer that was above the top operand.
    expect(doc.childIds(frame)).toEqual([group, extra]);
    expect(node.styles).toMatchObject({
      position: "absolute",
      left: "20px",
      top: "20px",
      width: "100px",
      height: "100px",
    });
    // The bottom operand's colour, holes drawn right under either rule.
    expect(node.svg).toContain('fill="#ff0000"');
    expect(node.svg).toContain('fill-rule="evenodd"');
    const inputs = [square, dot].map((id) => {
      const child = doc.requireNode(id);
      const o = nodeOutline(doc, {
        ...child,
        styles: {
          ...child.styles,
          left: `${(Number.parseFloat(child.styles.left ?? "0") || 0) + 20}px`,
          top: `${(Number.parseFloat(child.styles.top ?? "0") || 0) + 20}px`,
        },
      });
      return o as Outline;
    });
    expect(mismatches("union", inputs, placedResult(doc, group), 160)).toBe(0);
  });

  it("follows its children live, without touching the ones that didn't move", () => {
    const { doc, pageId } = fresh();
    const { square, dot } = shapes(doc, pageId);
    const group = doc.booleanNodes([square, dot], "subtract");
    const before = resultD(doc, group);
    const squareStyles = doc.requireNode(square).styles;
    doc.updateStyles(dot, { left: 70, top: 70 });
    expect(resultD(doc, group)).not.toBe(before);
    expect(doc.requireNode(square).styles).toEqual(squareStyles);
    // Moving the dot right off the square leaves the whole square.
    doc.updateStyles(dot, { left: 300, top: 300 });
    const node = doc.requireNode(group);
    expect(node.styles).toMatchObject({ left: "20px", top: "20px", width: "80px", height: "80px" });
    expect(pathBounds(parsePath(resultD(doc, group)))).toEqual({ x: 0, y: 0, width: 80, height: 80 });
  });

  it("finds its groups from an index kept current by local and remote changes", () => {
    const { doc, pageId } = fresh();
    const { square, dot } = shapes(doc, pageId);
    expect(doc.booleanGroupIds()).toEqual([]);
    const group = doc.booleanNodes([square, dot], "union");
    expect(doc.booleanGroupIds()).toEqual([group]);
    // A group made by someone else arrives as an update and is followed like one made here.
    const other = new CanvasDoc();
    Y.applyUpdate(other.ydoc, Y.encodeStateAsUpdate(doc.ydoc));
    expect(other.booleanGroupIds()).toEqual([group]);
    doc.flattenNodes([group]);
    Y.applyUpdate(other.ydoc, Y.encodeStateAsUpdate(doc.ydoc));
    expect(doc.booleanGroupIds()).toEqual([]);
    expect(other.booleanGroupIds()).toEqual([]);
    // A remote move of an operand still brings the result up to date.
    const again = shapes(doc, pageId);
    const live = doc.booleanNodes([again.square, again.dot], "subtract");
    Y.applyUpdate(other.ydoc, Y.encodeStateAsUpdate(doc.ydoc));
    expect(other.booleanGroupIds()).toEqual([live]);
    const before = resultD(doc, live);
    other.updateStyles(again.dot, { left: 70, top: 70 });
    Y.applyUpdate(doc.ydoc, Y.encodeStateAsUpdate(other.ydoc));
    expect(resultD(other, live)).not.toBe(before);
  });

  it("grows its box to the left and keeps the result where it is on the canvas", () => {
    const { doc, pageId } = fresh();
    const { square, dot } = shapes(doc, pageId);
    const group = doc.booleanNodes([square, dot], "union");
    doc.updateStyles(square, { left: -30 });
    const node = doc.requireNode(group);
    // The square sat at 20 in the frame and moved 30 to the left of the group's old corner.
    expect(node.styles.left).toBe("-10px");
    expect(node.boolean).toMatchObject({ x: -30, y: 0 });
    expect(pathBounds(placedResult(doc, group))).toMatchObject({ x: -10, y: 20 });
  });

  it("switches operation, and its default name follows", () => {
    const { doc, pageId } = fresh();
    const { square, dot } = shapes(doc, pageId);
    const group = doc.booleanNodes([square, dot], "union");
    const union = resultD(doc, group);
    doc.setBooleanOp([group], "intersect");
    expect(doc.requireNode(group).name).toBe("Intersect");
    expect(resultD(doc, group)).not.toBe(union);
    expect(doc.requireNode(group).styles).toMatchObject({ left: "60px", top: "60px", width: "40px", height: "40px" });
    doc.rename(group, "Badge");
    doc.setBooleanOp([group], "exclude");
    expect(doc.requireNode(group).name).toBe("Badge");
  });

  it("flattens a group into a plain path", () => {
    const { doc, pageId } = fresh();
    const { square, dot } = shapes(doc, pageId);
    const group = doc.booleanNodes([square, dot], "subtract");
    const svg = doc.requireNode(group).svg;
    expect(doc.flattenNodes([group])).toEqual([group]);
    const node = doc.requireNode(group);
    expect(node.boolean).toBeUndefined();
    expect(node.svg).toBe(svg);
    expect(doc.has(square) || doc.has(dot)).toBe(false);
  });

  it("flattens shapes into one path in their place", () => {
    const { doc, pageId } = fresh();
    const { frame, square, dot } = shapes(doc, pageId);
    const [single] = doc.flattenNodes([dot]);
    const node = doc.requireNode(single as string);
    expect(node.type).toBe("svg");
    expect(node.name).toBe("Dot");
    expect(node.styles).toMatchObject({ left: "60px", top: "60px", width: "60px", height: "60px" });
    // An ellipse stays round: its path is curves.
    expect(
      parsePath(resultD(doc, single as string))
        .flatMap((p) => segments(p))
        .every((s) => !s.line),
    ).toBe(true);
    const [merged] = doc.flattenNodes([square, single as string]);
    expect(doc.childIds(frame)).toEqual([merged]);
    expect(doc.requireNode(merged as string).boolean).toBeUndefined();
  });

  it("refuses text until it is outlined, and layers on another page", () => {
    const { doc, pageId } = fresh();
    const { frame, square } = shapes(doc, pageId);
    const text = doc.createNode({ type: "text", text: "Hi", styles: { position: "absolute" } }, { parentId: frame });
    expect(() => doc.booleanNodes([square, text], "union")).toThrow(/Outline it first/);
    const other = doc.createPage();
    const away = doc.createNode(
      { type: "rectangle", styles: { width: 10, height: 10 } },
      { parentId: null, pageId: other },
    );
    expect(() => doc.booleanNodes([square, away], "union")).toThrow(/same page/);
  });

  it("takes rotated children through their transform", () => {
    const { doc, pageId } = fresh();
    const { square, dot } = shapes(doc, pageId);
    doc.updateStyles(square, { transform: "rotate(45deg)" });
    const group = doc.booleanNodes([square, dot], "union");
    const bounds = pathBounds(placedResult(doc, group));
    // An 80 px square turned 45 degrees about its centre (60, 60) reaches 56.57 px out from it.
    expect(bounds?.x).toBeCloseTo(60 - 40 * Math.SQRT2, 2);
    expect(bounds?.y).toBeCloseTo(60 - 40 * Math.SQRT2, 2);
  });

  it("scales its children when it is resized", () => {
    const { doc, pageId } = fresh();
    const { square, dot } = shapes(doc, pageId);
    const group = doc.booleanNodes([square, dot], "union");
    doc.updateStyles(group, { width: 200, height: 50 });
    expect(doc.requireNode(square).styles).toMatchObject({ left: "0", top: "0", width: "160px", height: "40px" });
    expect(doc.requireNode(group).styles).toMatchObject({ width: "200px", height: "50px", left: "20px", top: "20px" });
  });

  it("nests: a group inside a group is worked out first", () => {
    const { doc, pageId } = fresh();
    const { frame, square, dot } = shapes(doc, pageId);
    const third = doc.createNode(
      { type: "rectangle", styles: { position: "absolute", left: 0, top: 90, width: 200, height: 20 } },
      { parentId: frame },
    );
    const inner = doc.booleanNodes([square, dot], "union");
    const outer = doc.booleanNodes([inner, third], "subtract");
    expect(doc.requireNode(outer).boolean?.op).toBe("subtract");
    const before = resultD(doc, outer);
    doc.updateStyles(dot, { left: 10 });
    expect(resultD(doc, outer)).not.toBe(before);
  });

  it("goes when its last child does", () => {
    const { doc, pageId } = fresh();
    const { square, dot } = shapes(doc, pageId);
    const group = doc.booleanNodes([square, dot], "union");
    doc.deleteNodes([square, dot]);
    expect(doc.has(group)).toBe(false);
  });

  it("duplicates and round-trips through specs as a live group", () => {
    const { doc, pageId } = fresh();
    const { square, dot } = shapes(doc, pageId);
    const group = doc.booleanNodes([square, dot], "exclude");
    const { ids } = doc.duplicateNodes([group]);
    const copy = ids[0] as string;
    expect(doc.requireNode(copy).boolean?.op).toBe("exclude");
    expect(resultD(doc, copy)).toBe(resultD(doc, group));
    expect(doc.childIds(copy)).toHaveLength(2);
  });

  it("exports the result as code", () => {
    const { doc, pageId } = fresh();
    const { square, dot } = shapes(doc, pageId);
    const group = doc.booleanNodes([square, dot], "subtract");
    const jsx = toJsx(doc, [group]);
    expect(jsx).toContain("<svg");
    expect(jsx).toContain('fillRule="evenodd"');
    expect(jsx).not.toContain("<div");
  });

  it("undoes a child's move and its new result together", () => {
    const origin = { test: true };
    const { doc, pageId } = fresh(origin);
    const { square, dot } = shapes(doc, pageId);
    const group = doc.booleanNodes([square, dot], "union");
    const undo = new Y.UndoManager([doc.nodesMap], { trackedOrigins: new Set([origin]), captureTimeout: 0 });
    const before = { d: resultD(doc, group), styles: doc.requireNode(group).styles };
    doc.updateStyles(dot, { left: 150, top: 10 });
    expect(resultD(doc, group)).not.toBe(before.d);
    undo.undo();
    expect(resultD(doc, group)).toBe(before.d);
    expect(doc.requireNode(group).styles).toEqual(before.styles);
    // Children sit in the group's space, which starts at the corner of the boxes they had (20, 20 in the frame).
    expect(doc.requireNode(dot).styles.left).toBe("40px");
    undo.redo();
    expect(doc.requireNode(dot).styles.left).toBe("150px");
  });
});

describe("boolean groups with two people", () => {
  /** Two docs joined like the sync room: every update one makes is applied to the other. */
  function pair() {
    const a = new Y.Doc();
    const b = new Y.Doc();
    const relay = (from: Y.Doc, to: Y.Doc) =>
      from.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin !== "remote") Y.applyUpdate(to, update, "remote");
      });
    relay(a, b);
    relay(b, a);
    const docA = new CanvasDoc(a, { origin: "a" });
    const docB = new CanvasDoc(b, { origin: "b" });
    return { docA, docB, a, b };
  }

  it("shows one person's group and its live result to the other", () => {
    const { docA, docB } = pair();
    const pageId = docA.ensurePage();
    const { square, dot } = shapes(docA, pageId);
    const group = docA.booleanNodes([square, dot], "union");
    expect(docB.requireNode(group).boolean?.op).toBe("union");
    expect(resultD(docB, group)).toBe(resultD(docA, group));
    docB.updateStyles(dot, { left: 0 });
    expect(resultD(docA, group)).toBe(resultD(docB, group));
  });

  it("repairs a result both changed at once", async () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    const docA = new CanvasDoc(a, { origin: "a" });
    const docB = new CanvasDoc(b, { origin: "b" });
    const pageId = docA.ensurePage();
    const { square, dot } = shapes(docA, pageId);
    const group = docA.booleanNodes([square, dot], "union");
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    docA.watchBooleans("repair");
    docB.watchBooleans("repair");
    // Offline from each other, each moves a different child and works out a result without the other's move.
    docA.updateStyles(square, { left: -40 });
    docB.updateStyles(dot, { left: 120 });
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b), "remote");
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a), "remote");
    await Promise.resolve();
    await Promise.resolve();
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b), "remote");
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a), "remote");
    await Promise.resolve();
    // A fresh doc with both moves works out the same result both now hold.
    const check = new CanvasDoc(new Y.Doc(), { origin: "check" });
    Y.applyUpdate(check.ydoc, Y.encodeStateAsUpdate(a));
    check.nodesMap.get(group)?.delete("booleanKey");
    check.transact(() => undefined);
    expect(resultD(docA, group)).toBe(resultD(check, group));
    expect(resultD(docB, group)).toBe(resultD(check, group));
    expect(docA.requireNode(group).styles).toEqual(check.requireNode(group).styles);
  });
});

// ---- Exact placement: what is drawn stays where it was ----

/** A layer's filled region on the page. */
function onPage(doc: CanvasDoc, id: string): SubPath[] {
  const node = doc.requireNode(id);
  const size = nodeSize(node) as { width: number; height: number };
  const local = localOutline(doc, node, size.width, size.height) as Outline;
  return transformPaths(local.paths, worldMap(doc, node));
}

/** Grid points, 160 a side over both regions' bounds, where the two regions differ. */
function differ(a: SubPath[], b: SubPath[]) {
  const ba = pathBounds(a);
  const bb = pathBounds(b);
  if (!ba || !bb) return Number.POSITIVE_INFINITY;
  const x0 = Math.min(ba.x, bb.x) - 2;
  const y0 = Math.min(ba.y, bb.y) - 2;
  const x1 = Math.max(ba.x + ba.width, bb.x + bb.width) + 2;
  const y1 = Math.max(ba.y + ba.height, bb.y + bb.height) + 2;
  let wrong = 0;
  for (let i = 0; i < 160; i++) {
    for (let j = 0; j < 160; j++) {
      const x = x0 + ((i + 0.37) / 160) * (x1 - x0);
      const y = y0 + ((j + 0.41) / 160) * (y1 - y0);
      if (inside(a, x, y, "nonzero") !== inside(b, x, y, "nonzero")) wrong++;
    }
  }
  return wrong;
}

/** A frame holding a turned, rounded bar and an ellipse, combined into a group turned by `turn`. */
function turnedGroup(turn: number) {
  const { doc, pageId } = fresh();
  const frame = doc.createNode(
    { type: "frame", name: "Board", styles: { left: 0, top: 0, width: 400, height: 400 } },
    { parentId: null, pageId },
  );
  const bar = doc.createNode(
    {
      type: "rectangle",
      name: "Bar",
      styles: {
        position: "absolute",
        left: 60,
        top: 80,
        width: 120,
        height: 40,
        borderRadius: 12,
        transform: `rotate(${turn}deg)`,
      },
    },
    { parentId: frame },
  );
  const dot = doc.createNode(
    {
      type: "svg",
      name: "Dot",
      svg: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="5"/></svg>',
      styles: { position: "absolute", left: 140, top: 60, width: 80, height: 50 },
    },
    { parentId: frame },
  );
  const group = doc.booleanNodes([bar, dot], "union");
  doc.updateStyles(group, { transform: `rotate(${turn}deg)` });
  return { doc, frame, bar, dot, group };
}

const size = (doc: CanvasDoc, id: string) => {
  const node = doc.requireNode(id);
  return { width: px(node.styles.width) as number, height: px(node.styles.height) as number };
};

describe("boolean groups keep what is drawn exactly", () => {
  for (const turn of [15, 45, 90]) {
    it(`scales a group turned ${turn} degrees, with a turned child, unevenly`, () => {
      const { doc, bar, dot, group } = turnedGroup(turn);
      const before = { bar: onPage(doc, bar), dot: onPage(doc, dot), group: onPage(doc, group) };
      const g0 = worldMap(doc, doc.requireNode(group));
      const { width, height } = size(doc, group);
      doc.updateStyles(group, { width: width * 1.6, height: height * 0.6 });
      const g1 = worldMap(doc, doc.requireNode(group));
      // A point at q in the group's box is now at (1.6, 0.6) q in it.
      const expected = multiply(multiply(g1, { a: 1.6, b: 0, c: 0, d: 0.6, e: 0, f: 0 }), invert(g0));
      // The check can tell: the bar did change.
      expect(differ(onPage(doc, bar), before.bar)).toBeGreaterThan(500);
      expect(differ(onPage(doc, bar), transformPaths(before.bar, expected))).toBeLessThan(3);
      expect(differ(onPage(doc, dot), transformPaths(before.dot, expected))).toBeLessThan(3);
      expect(differ(onPage(doc, group), transformPaths(before.group, expected))).toBeLessThan(3);
      // The bar's turn and the uneven scale became one transform: a turn and a skew, unless the turn is square.
      const transform = nodeStyles(doc.requireNode(bar)).transform ?? "";
      expect(transform.match(/rotate/g)).toHaveLength(1);
      expect(transform.includes("skewX")).toBe(turn % 90 !== 0);
    });

    it(`releases a group turned ${turn} degrees and scaled unevenly, where its children are drawn`, () => {
      const { doc, frame, bar, dot, group } = turnedGroup(turn);
      const { width, height } = size(doc, group);
      doc.updateStyles(group, { width: width * 0.7, height: height * 1.3 });
      const before = { bar: onPage(doc, bar), dot: onPage(doc, dot) };
      expect(doc.releaseBooleans([group]).sort()).toEqual([bar, dot].sort());
      expect(doc.has(group)).toBe(false);
      expect(doc.childIds(frame)).toEqual([bar, dot]);
      expect(differ(onPage(doc, bar), before.bar)).toBeLessThan(3);
      expect(differ(onPage(doc, dot), before.dot)).toBeLessThan(3);
      // One turn per child, the group's composed into it: no stacked rotate()s.
      for (const id of [bar, dot])
        expect((doc.requireNode(id).styles.transform ?? "").match(/rotate/g)?.length ?? 0).toBeLessThan(2);
    });
  }

  it("combines layers from different frames in the top one's parent, each where it was drawn", () => {
    const { doc, pageId } = fresh();
    const left = doc.createNode(
      {
        type: "frame",
        name: "Left",
        styles: { left: 0, top: 0, width: 240, height: 240, transform: "rotate(15deg)", border: "6px solid #000" },
      },
      { parentId: null, pageId },
    );
    const right = doc.createNode(
      { type: "frame", name: "Right", styles: { left: 180, top: 40, width: 240, height: 240, borderWidth: "3px" } },
      { parentId: null, pageId },
    );
    const bar = doc.createNode(
      {
        type: "rectangle",
        name: "Bar",
        styles: {
          position: "absolute",
          left: 120,
          top: 60,
          width: 140,
          height: 50,
          borderRadius: 10,
          transform: "rotate(30deg)",
        },
      },
      { parentId: left },
    );
    const disc = doc.createNode(
      {
        type: "svg",
        name: "Disc",
        svg: '<svg viewBox="0 0 10 10" preserveAspectRatio="xMidYMid meet"><circle cx="5" cy="5" r="5"/></svg>',
        styles: { position: "absolute", left: 10, top: 30, width: 90, height: 60 },
      },
      { parentId: right },
    );
    const before = { bar: onPage(doc, bar), disc: onPage(doc, disc) };
    const group = doc.booleanNodes([disc, bar], "union");
    // The top layer in paint order is the disc (the right frame paints over the left): the group lands beside it.
    expect(doc.requireNode(group).parentId).toBe(right);
    expect(doc.childIds(group)).toEqual([bar, disc]);
    expect(differ(onPage(doc, bar), before.bar)).toBeLessThan(3);
    expect(differ(onPage(doc, disc), before.disc)).toBeLessThan(3);
    // Released, they stay in the right frame, still where they were drawn.
    doc.releaseBooleans([group]);
    expect(doc.requireNode(bar).parentId).toBe(right);
    expect(differ(onPage(doc, bar), before.bar)).toBeLessThan(3);
  });
});
