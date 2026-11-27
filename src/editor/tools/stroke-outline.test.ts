import { paths, svgPaths } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { dashIntervals, dashPattern, outlineStroke, outlineSvgStrokes, type StrokeStyle } from "./stroke-outline";

/** Whether a point is filled by path data (nonzero), on a fine polygon of each subpath. */
function filled(d: string, x: number, y: number): boolean {
  let winding = 0;
  for (const subpath of paths.parsePath(d)) {
    const points = [{ x: subpath.anchors[0]?.x ?? 0, y: subpath.anchors[0]?.y ?? 0 }];
    for (const s of paths.segments({ ...subpath, closed: true }))
      for (let i = 1; i <= 32; i++) points.push(paths.cubicPoint(s, i / 32));
    for (let i = 0; i < points.length; i++) {
      const a = points[i] as { x: number; y: number };
      const b = points[(i + 1) % points.length] as { x: number; y: number };
      if (a.y <= y !== b.y <= y && a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x) > x) winding += b.y > a.y ? 1 : -1;
    }
  }
  return winding !== 0;
}

const style = (overrides: Partial<StrokeStyle> = {}): StrokeStyle => ({
  width: 10,
  join: "miter",
  cap: "butt",
  limit: 4,
  dash: null,
  dashOffset: 0,
  ...overrides,
});

describe("dashes", () => {
  it("reads dash lists as SVG does", () => {
    expect(dashPattern("5, 3")).toEqual([5, 3]);
    expect(dashPattern("5 3 1")).toEqual([5, 3, 1, 5, 3, 1]);
    expect(dashPattern("0 0")).toBeNull();
    expect(dashPattern("4 -1")).toBeNull();
    expect(dashPattern("none")).toBeNull();
  });

  it("cuts a length into dashes from an offset", () => {
    expect(dashIntervals(100, [20, 10], 0)).toEqual([
      [0, 20],
      [30, 50],
      [60, 80],
      [90, 100],
    ]);
    // An offset of 5 starts 5 into the first dash.
    expect(dashIntervals(40, [20, 10], 5)[0]).toEqual([0, 15]);
    // Zero-length dashes are points, which round and square caps still draw.
    expect(dashIntervals(40, [0, 20], 0)).toEqual([
      [0, 0],
      [20, 20],
    ]);
  });
});

describe("outline stroke", () => {
  it("outlines a straight stroke as the band it paints", async () => {
    const d = (await outlineStroke("M0 0H100", style())) as string;
    expect(filled(d, 50, 4)).toBe(true);
    expect(filled(d, 50, 6)).toBe(false);
    expect(filled(d, -2, 0)).toBe(false);
  });

  it("adds square and round caps", async () => {
    const square = (await outlineStroke("M10 0H90", style({ cap: "square" }))) as string;
    expect(filled(square, 7, 4)).toBe(true);
    expect(filled(square, 3, 0)).toBe(false);
    const round = (await outlineStroke("M10 0H90", style({ cap: "round" }))) as string;
    expect(filled(round, 6, 0)).toBe(true);
    expect(filled(round, 6, 4)).toBe(false);
  });

  it("dashes, with caps on every dash", async () => {
    const dashed = (await outlineStroke("M0 0H100", style({ dash: [20, 10] }))) as string;
    expect(filled(dashed, 10, 0)).toBe(true);
    expect(filled(dashed, 25, 0)).toBe(false);
    expect(filled(dashed, 95, 0)).toBe(true);
    const dotted = (await outlineStroke("M0 0H100", style({ dash: [0, 20], cap: "round" }))) as string;
    expect(filled(dotted, 20, 4)).toBe(true);
    expect(filled(dotted, 10, 0)).toBe(false);
  });

  it("keeps square caps straight on dashes cut next to a curve", async () => {
    // A rounded rectangle: dashes end on its corner arcs and on its sides, where a cut piece keeps the handles of
    // the curve it came from.
    const d = (await outlineStroke(
      "M30 130H130A10 10 0 0 1 140 140V170A10 10 0 0 1 130 180H30A10 10 0 0 1 20 170V140A10 10 0 0 1 30 130Z",
      style({ width: 8, join: "round", cap: "square", dash: [20, 8] }),
    )) as string;
    const bounds = paths.pathBounds(paths.parsePath(d)) as paths.Box;
    // Along the straight right side the stroke reaches 4 px out, no further (a cap at the end of a dash on a corner
    // arc may stick out past the bottom, along its tangent, as the browser draws it too).
    expect(bounds.x + bounds.width).toBeLessThan(144.05);
  });

  it("dashes a closed shape from its start point round", async () => {
    const d = (await outlineStroke("M0 0H100V100H0Z", style({ dash: [50, 50], width: 4 }))) as string;
    // On for the first half of the top, off for the second, on again down the first half of the right side.
    expect(filled(d, 25, 0)).toBe(true);
    expect(filled(d, 75, 0)).toBe(false);
    expect(filled(d, 100, 25)).toBe(true);
    expect(filled(d, 100, 75)).toBe(false);
  });
});

describe("outline stroke in SVG markup", () => {
  it("outlines shapes however they are written, with paint inherited from groups", async () => {
    const markup =
      '<svg viewBox="0 0 120 40"><g stroke="#ff0000" stroke-width="4">' +
      '<circle cx="20" cy="20" r="10"></circle>' +
      '<polyline points="40,10 50,30 60,10" fill="none"/>' +
      '<polygon points="70,10 90,10 80,30" fill="#00ff00"/>' +
      '<line x1="95" y1="5" x2="115" y2="35"/>' +
      "</g></svg>";
    const out = await outlineSvgStrokes(markup);
    const list = svgPaths(out);
    // The circle and the polygon keep a fill copy under their outlined strokes; the open shapes don't.
    expect(list).toHaveLength(6);
    const strokes = list.filter((path) => path.paint.stroke === "none" && path.paint.fill === "#ff0000");
    expect(strokes).toHaveLength(4);
    const ring = strokes[0]?.d ?? "";
    expect(filled(ring, 30, 20)).toBe(true);
    expect(filled(ring, 20, 20)).toBe(false);
    expect(out).not.toContain("<circle");
    expect(out).not.toContain("</circle>");
    expect(list.find((path) => path.paint.fill === "#00ff00")?.paint.stroke).toBe("none");
  });

  it("keeps a path's transform, outlining it in its own units, and clears a stroke set in its style", async () => {
    const markup =
      '<svg viewBox="0 0 100 100"><path transform="translate(10 0) scale(2 1)" d="M0 10H20" ' +
      'style="stroke: #0000ff; stroke-width: 4; stroke-dasharray: 5 5" fill="none"/></svg>';
    const out = await outlineSvgStrokes(markup);
    const [path] = svgPaths(out);
    expect(path?.attrs.transform).toBe("translate(10 0) scale(2 1)");
    expect(path?.attrs.style).toBeUndefined();
    expect(path?.paint.fill).toBe("#0000ff");
    expect(filled(path?.d ?? "", 2, 10)).toBe(true);
    expect(filled(path?.d ?? "", 7, 10)).toBe(false);
  });

  it("leaves an SVG with nothing stroked exactly as it was", async () => {
    const markup = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="5"/></svg>';
    expect(await outlineSvgStrokes(markup)).toBe(markup);
  });
});
