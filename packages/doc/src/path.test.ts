import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { CanvasDoc } from "./doc";
import {
  arcToCubics,
  continueSubPath,
  cubicPoint,
  insertAnchor,
  isSmooth,
  moveAnchor,
  moveHandle,
  nearestOnPath,
  parsePath,
  pathBounds,
  removeAnchors,
  reverseSubPath,
  segments,
  serializePath,
  splitSegment,
  toggleSmooth,
} from "./path";
import {
  drawnBounds,
  isRefittable,
  parseTransform,
  refitSvg,
  setSvgPathAttrs,
  setSvgPathD,
  svgPaths,
  svgViewBox,
  viewBoxFit,
} from "./svg-markup";

const close = (a: number, b: number, digits = 3) => expect(a).toBeCloseTo(b, digits);

describe("parsing path data", () => {
  it("reads absolute and relative lines, and closes onto the first point", () => {
    const [square] = parsePath("M0 0 L10 0 l0 10 H0 Z");
    expect(square?.closed).toBe(true);
    expect(square?.anchors.map((a) => [a.x, a.y])).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    expect(serializePath(parsePath("M0 0 L10 0 l0 10 H0 Z"))).toBe("M0 0 L10 0 L10 10 L0 10 Z");
  });

  it("merges an explicit closing point into the first anchor, keeping its control point", () => {
    const [path] = parsePath("M0 0 C5 -5 10 -5 10 0 C10 5 5 10 0 0 Z");
    expect(path?.anchors).toHaveLength(2);
    expect(path?.anchors[0]?.in).toEqual({ x: 5, y: 10 });
    expect(serializePath(parsePath("M0 0 C5 -5 10 -5 10 0 C10 5 5 10 0 0 Z"))).toBe(
      "M0 0 C5 -5 10 -5 10 0 C10 5 5 10 0 0 Z",
    );
  });

  it("reads implicit line-tos after a move, and compact numbers", () => {
    const [path] = parsePath("m1.5.5 2-1-.5.25");
    expect(path?.anchors.map((a) => [a.x, a.y])).toEqual([
      [1.5, 0.5],
      [3.5, -0.5],
      [3, -0.25],
    ]);
  });

  it("mirrors the previous control point for S and T", () => {
    const [path] = parsePath("M0 0 C0 10 10 10 10 0 S20 -10 20 0");
    expect(path?.anchors[1]?.out).toEqual({ x: 10, y: -10 });
    const [quad] = parsePath("M0 0 Q5 10 10 0 T20 0");
    // The reflected quadratic control point is (15, -10), so the cubic's first control is 2/3 of the way there.
    close(quad?.anchors[1]?.out?.x ?? 0, 10 + (2 / 3) * 5);
    close(quad?.anchors[1]?.out?.y ?? 0, (2 / 3) * -10);
  });

  it("turns arcs into cubics that stay on the circle", () => {
    const [path] = parsePath("M0 10 A10 10 0 0 1 20 10");
    const [s] = segments(path ?? { anchors: [], closed: false });
    expect(path?.anchors.at(-1)).toMatchObject({ x: 20, y: 10 });
    // Every point of a half circle through (0,10) and (20,10), centred on (10,10), is 10 away from the centre.
    for (const seg of segments(path ?? { anchors: [], closed: false })) {
      for (const t of [0.25, 0.5, 0.75]) {
        const p = cubicPoint(seg, t);
        close(Math.hypot(p.x - 10, p.y - 10), 10, 2);
      }
    }
    expect(s).toBeDefined();
  });

  it("splits arc flags written without spaces", () => {
    const [path] = parsePath("M0 0a5 5 0 1110 0");
    expect(path?.anchors.at(-1)).toMatchObject({ x: 10, y: 0 });
  });

  it("gives up gracefully on broken data", () => {
    expect(parsePath("M0 0 L10")).toEqual([{ anchors: [{ x: 0, y: 0 }], closed: false }]);
    expect(parsePath("")).toEqual([]);
  });

  it("an arc with a zero radius is a straight line", () => {
    expect(arcToCubics({ x: 0, y: 0 }, { x: 10, y: 0 }, 0, 5, 0, false, true)).toHaveLength(1);
  });
});

describe("geometry", () => {
  it("measures exact bounds, not the control polygon", () => {
    // A symmetric arch from (0,0) to (100,0) whose control points reach y = -100: the curve peaks at y = -75.
    const bounds = pathBounds(parsePath("M0 0 C0 -100 100 -100 100 0"));
    expect(bounds).toMatchObject({ x: 0, width: 100 });
    close(bounds?.y ?? 0, -75);
    close(bounds?.height ?? 0, 75);
  });

  it("splits a cubic without changing its shape", () => {
    const [s] = segments(parsePath("M0 0 C0 -100 100 -100 100 0")[0] ?? { anchors: [], closed: false });
    if (!s) throw new Error("no segment");
    const [left, right] = splitSegment(s, 0.3);
    const a = cubicPoint(s, 0.15);
    const b = cubicPoint(left, 0.5);
    close(a.x, b.x);
    close(a.y, b.y);
    const c = cubicPoint(s, 0.65);
    const d = cubicPoint(right, 0.5);
    close(c.x, d.x);
    close(c.y, d.y);
  });

  it("finds the nearest point on a path", () => {
    const hit = nearestOnPath(parsePath("M0 0 L100 0 L100 100"), { x: 40, y: 6 });
    expect(hit).toMatchObject({ path: 0, segment: 0 });
    close(hit?.t ?? 0, 0.4);
    close(hit?.distance ?? 0, 6);
  });
});

describe("editing", () => {
  it("inserts a point on a curve without changing its shape", () => {
    const paths = parsePath("M0 0 C0 -100 100 -100 100 0");
    const before = segments(paths[0] ?? { anchors: [], closed: false })[0];
    const next = insertAnchor(paths, 0, 0, 0.5);
    expect(next[0]?.anchors).toHaveLength(3);
    const [left] = segments(next[0] ?? { anchors: [], closed: false });
    if (!before || !left) throw new Error("no segment");
    const p = cubicPoint(before, 0.25);
    const q = cubicPoint(left, 0.5);
    close(p.x, q.x);
    close(p.y, q.y);
    // The input is left alone.
    expect(paths[0]?.anchors).toHaveLength(2);
  });

  it("inserts on a line, and on a closed path's closing segment", () => {
    const line = insertAnchor(parsePath("M0 0 L10 0"), 0, 0, 0.5);
    expect(serializePath(line)).toBe("M0 0 L5 0 L10 0");
    const triangle = insertAnchor(parsePath("M0 0 L10 0 L10 10 Z"), 0, 2, 0.5);
    expect(serializePath(triangle)).toBe("M0 0 L10 0 L10 10 L5 5 Z");
  });

  it("removes points, dropping a subpath that no longer has two", () => {
    const paths = parsePath("M0 0 L10 0 L10 10 Z M50 50 L60 60");
    const next = removeAnchors(paths, [
      { path: 0, anchor: 1 },
      { path: 1, anchor: 0 },
    ]);
    expect(serializePath(next)).toBe("M0 0 L10 10");
  });

  it("moves a point with its control points", () => {
    const next = moveAnchor(parsePath("M0 0 C0 10 10 10 10 0"), 0, 1, { x: 20, y: 5 });
    expect(serializePath(next)).toBe("M0 0 C0 10 20 15 20 5");
  });

  it("keeps smooth points smooth while a control point moves, unless told not to", () => {
    const paths = parsePath("M0 0 C0 -10 5 -10 10 0 C10 10 20 10 20 0");
    const anchor = paths[0]?.anchors[1];
    expect(anchor && isSmooth(anchor)).toBe(false);
    const smooth = toggleSmooth(toggleSmooth(paths, 0, 1), 0, 1);
    expect(smooth[0]?.anchors[1] && isSmooth(smooth[0].anchors[1])).toBe(true);
    const moved = moveHandle(smooth, 0, 1, "out", { x: 10, y: 20 });
    expect(moved[0]?.anchors[1] && isSmooth(moved[0].anchors[1])).toBe(true);
    const broken = moveHandle(smooth, 0, 1, "out", { x: 15, y: 5 }, "none");
    expect(broken[0]?.anchors[1] && isSmooth(broken[0].anchors[1])).toBe(false);
  });

  it("pulls out mirrored control points like the pen does", () => {
    const next = moveHandle(parsePath("M0 0 L10 0"), 0, 1, "out", { x: 15, y: 5 }, "full");
    expect(next[0]?.anchors[1]).toMatchObject({ in: { x: 5, y: -5 }, out: { x: 15, y: 5 } });
  });

  it("toggles a corner to smooth along its neighbours, and back", () => {
    const smooth = toggleSmooth(parsePath("M0 0 L10 10 L20 0"), 0, 1);
    const anchor = smooth[0]?.anchors[1];
    expect(anchor?.in?.y).toBeCloseTo(10);
    expect(anchor && isSmooth(anchor)).toBe(true);
    expect(serializePath(toggleSmooth(smooth, 0, 1))).toBe("M0 0 L10 10 L20 0");
  });
});

describe("SVG markup", () => {
  const markup =
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><path d="M0 0 L10 10" stroke="red"/><g transform="translate(5 5)"><path d="M0 0"/></g></svg>';

  it("lists paths and whether they are transformed", () => {
    const list = svgPaths(markup);
    expect(list.map((path) => [path.d, path.transformed])).toEqual([
      ["M0 0 L10 10", false],
      ["M0 0", true],
    ]);
    expect(isRefittable(markup)).toBe(false);
    expect(svgViewBox(markup)).toEqual({ x: 0, y: 0, width: 10, height: 10 });
  });

  it("replaces one path's data and nothing else", () => {
    const next = setSvgPathD(markup, 0, "M1 1 L2 2");
    expect(next).toBe(markup.replace('d="M0 0 L10 10"', 'd="M1 1 L2 2"'));
  });

  it("sets and removes a path's paint attributes", () => {
    const next = setSvgPathAttrs(markup, 0, { stroke: "#00F", fill: "#FFF", "stroke-width": null });
    expect(svgPaths(next)[0]?.attrs).toMatchObject({ stroke: "#00F", fill: "#FFF" });
    expect(setSvgPathAttrs(next, 0, { stroke: null })).not.toContain('stroke="#00F"');
  });

  it("refits a simple SVG to its paths", () => {
    const simple = '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 3 L12 23"/></svg>';
    const fitted = refitSvg(simple);
    expect(fitted?.bounds).toEqual({ x: 2, y: 3, width: 10, height: 20 });
    expect(fitted?.markup).toBe('<svg width="10" height="20" viewBox="0 0 10 20"><path d="M0 0 L10 20"/></svg>');
  });
});

describe("path nodes in the doc", () => {
  function fresh() {
    const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
    return { doc, pageId: doc.ensurePage() };
  }

  it("creates an SVG node at the path's bounds", () => {
    const { doc, pageId } = fresh();
    const id = doc.createPath(
      "M100 50 L140 80",
      { parentId: null, pageId },
      { style: { stroke: "#000", strokeWidth: 2 } },
    );
    const node = doc.requireNode(id);
    expect(node).toMatchObject({ type: "svg", name: "Path" });
    expect(node.styles).toMatchObject({ left: "100px", top: "50px", width: "40px", height: "30px" });
    expect(svgPaths(node.svg ?? "")[0]?.d).toBe("M0 0 L40 30");
    expect(node.svg).toContain('stroke="#000"');
  });

  it("gives a flat line a box one unit tall", () => {
    const { doc, pageId } = fresh();
    const id = doc.createPath("M0 10 L50 10", { parentId: null, pageId });
    expect(doc.requireNode(id).styles).toMatchObject({ top: "9.5px", height: "1px", width: "50px" });
  });

  it("refits and moves the node when an edit grows the path, so nothing shifts", () => {
    const { doc, pageId } = fresh();
    const id = doc.createPath("M100 100 L200 200", { parentId: null, pageId });
    // Drag the first point 20 up and left, in the node's own coordinates.
    doc.setPathData(id, 0, "M-20 -20 L100 100");
    const node = doc.requireNode(id);
    expect(node.styles).toMatchObject({ left: "80px", top: "80px", width: "120px", height: "120px" });
    expect(svgPaths(node.svg ?? "")[0]?.d).toBe("M0 0 L120 120");
    expect(svgViewBox(node.svg ?? "")).toEqual({ x: 0, y: 0, width: 120, height: 120 });
  });

  it("keeps a resized node's scale when refitting", () => {
    const { doc, pageId } = fresh();
    const id = doc.createPath("M0 0 L100 100", { parentId: null, pageId });
    doc.updateStyles(id, { width: 200, height: 200 });
    doc.setPathData(id, 0, "M0 0 L100 100 L150 100");
    expect(doc.requireNode(id).styles).toMatchObject({ left: "0", top: "0", width: "300px", height: "200px" });
  });
});

describe("carrying a path on with the pen", () => {
  it("reverses a subpath with its control points swapped", () => {
    const [sub] = parsePath("M0 0 C10 0 20 10 20 20 L40 20");
    const back = reverseSubPath(sub as NonNullable<typeof sub>);
    expect(serializePath([back])).toBe("M40 20 L20 20 C20 10 10 0 0 0");
  });

  it("adds points after the last end, in the path's own direction", () => {
    const paths = parsePath("M0 0 L10 0");
    const next = continueSubPath(paths, 0, [...(paths[0]?.anchors ?? []), { x: 10, y: 10 }], false, false);
    expect(serializePath(next)).toBe("M0 0 L10 0 L10 10");
  });

  it("adds points before the first end when it carried on from the start", () => {
    const paths = parsePath("M0 0 L10 0");
    const ordered = reverseSubPath(paths[0] as NonNullable<(typeof paths)[0]>).anchors;
    const next = continueSubPath(paths, 0, [...ordered, { x: -10, y: 0 }], true, false);
    expect(serializePath(next)).toBe("M-10 0 L0 0 L10 0");
  });

  it("closes the path when the pen ends on its other end", () => {
    const paths = parsePath("M0 0 L10 0 M50 50 L60 60");
    const next = continueSubPath(paths, 0, [...(paths[0]?.anchors ?? []), { x: 10, y: 10 }], false, true);
    expect(serializePath(next)).toBe("M0 0 L10 0 L10 10 Z M50 50 L60 60");
  });
});

describe("refitting SVGs with transforms", () => {
  const grouped =
    '<svg width="100" height="100" viewBox="0 0 100 100"><g transform="translate(50 20) scale(2)"><path d="M0 0 L10 10"/></g><defs><rect width="999" height="999"/></defs></svg>';

  it("reads transform lists, rotating about a point", () => {
    const m = parseTransform("translate(10 0) rotate(90 5 5)");
    // (10, 5) turns a quarter about (5, 5) to (5, 10), then moves 10 right.
    expect(m.a * 10 + m.c * 5 + m.e).toBeCloseTo(15);
    expect(m.b * 10 + m.d * 5 + m.f).toBeCloseTo(10);
  });

  it("measures what the SVG draws through its groups' transforms, skipping defs", () => {
    expect(drawnBounds(grouped)).toEqual({ x: 50, y: 20, width: 20, height: 20 });
    expect(svgPaths(grouped)[0]?.matrix).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 50, f: 20 });
  });

  it("moves the viewBox instead of the paths when a group is transformed", () => {
    const fitted = refitSvg(grouped);
    expect(fitted?.markup).toBe(
      grouped.replace('width="100" height="100" viewBox="0 0 100 100"', 'width="20" height="20" viewBox="50 20 20 20"'),
    );
    expect(fitted?.previous).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });

  it("keeps a transformed path's node where it was when the path grows", () => {
    const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
    const pageId = doc.ensurePage();
    const [id] = doc.insertSpecs(
      [{ type: "svg", svg: grouped, styles: { left: 0, top: 0, width: 100, height: 100 } }],
      {
        parentId: null,
        pageId,
      },
    );
    // Twice as long across, in the group's own units: 40 wide on the canvas.
    doc.setPathData(id as string, 0, "M0 0 L20 10");
    const node = doc.requireNode(id as string);
    expect(node.styles).toMatchObject({ left: "50px", top: "20px", width: "40px", height: "20px" });
    expect(svgPaths(node.svg ?? "")[0]?.d).toBe("M0 0 L20 10");
    expect(svgViewBox(node.svg ?? "")).toEqual({ x: 50, y: 20, width: 40, height: 20 });
  });

  it("follows preserveAspectRatio when the SVG was letterboxed in its box", () => {
    expect(viewBoxFit({ x: 0, y: 0, width: 10, height: 10 }, 200, 100)).toEqual({ sx: 10, sy: 10, tx: 50, ty: 0 });
    expect(viewBoxFit({ x: 0, y: 0, width: 10, height: 10 }, 200, 100, "xMidYMax slice")).toEqual({
      sx: 20,
      sy: 20,
      tx: 0,
      ty: -100,
    });
    const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
    const pageId = doc.ensurePage();
    const svg = '<svg viewBox="0 0 10 10"><path d="M0 0 L10 10"/><circle cx="5" cy="5" r="1"/></svg>';
    const [id] = doc.insertSpecs([{ type: "svg", svg, styles: { left: 0, top: 0, width: 200, height: 100 } }], {
      parentId: null,
      pageId,
    });
    doc.setPathData(id as string, 0, "M0 0 L10 10");
    expect(doc.requireNode(id as string).styles).toMatchObject({
      left: "50px",
      top: "0",
      width: "100px",
      height: "100px",
    });
  });
});
