import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { CanvasDoc } from "./doc";
import { constrain, DEFAULT_GUIDE, guideRects } from "./layout";

const box = { left: 20, top: 30, width: 100, height: 50 };
const before = { width: 400, height: 300 };
const after = { width: 600, height: 400 };

describe("constraints", () => {
  it("keep left and top by default", () => {
    expect(constrain(box, undefined, before, after)).toEqual(box);
  });

  it("pin to the far edge, stretch, centre or scale", () => {
    expect(constrain(box, { horizontal: "end", vertical: "end" }, before, after)).toEqual({
      left: 220,
      top: 130,
      width: 100,
      height: 50,
    });
    expect(constrain(box, { horizontal: "both", vertical: "both" }, before, after)).toEqual({
      left: 20,
      top: 30,
      width: 300,
      height: 150,
    });
    expect(constrain(box, { horizontal: "center", vertical: "center" }, before, after)).toEqual({
      left: 120,
      top: 80,
      width: 100,
      height: 50,
    });
    expect(constrain(box, { horizontal: "scale", vertical: "scale" }, before, after)).toEqual({
      left: 30,
      top: 40,
      width: 150,
      height: 50 * (4 / 3),
    });
  });

  it("never stretch below zero", () => {
    expect(constrain(box, { horizontal: "both", vertical: "start" }, before, { width: 100, height: 300 }).width).toBe(
      0,
    );
  });
});

describe("layout guides", () => {
  it("lay stretched columns between the margins", () => {
    const rects = guideRects({ ...DEFAULT_GUIDE, count: 3, gap: 20, margin: 40 }, 400, 300);
    expect(rects.map((r) => [r.x, r.width])).toEqual([
      [40, 93.33333333333333],
      [153.33333333333331, 93.33333333333333],
      [266.66666666666663, 93.33333333333333],
    ]);
    expect(rects.every((r) => r.y === 0 && r.height === 300)).toBe(true);
  });

  it("place fixed tracks at the start, centre or end", () => {
    const base = { ...DEFAULT_GUIDE, kind: "rows" as const, count: 2, gap: 10, margin: 5, size: 50 };
    expect(guideRects({ ...base, placement: "start" }, 200, 300).map((r) => r.y)).toEqual([5, 65]);
    expect(guideRects({ ...base, placement: "center" }, 200, 300).map((r) => r.y)).toEqual([95, 155]);
    expect(guideRects({ ...base, placement: "end" }, 200, 300).map((r) => r.y)).toEqual([185, 245]);
  });

  it("draw a grid as lines every cell", () => {
    const lines = guideRects({ ...DEFAULT_GUIDE, kind: "grid", size: 100 }, 250, 150);
    expect(lines).toEqual([
      { x: 100, y: 0, width: 0, height: 150 },
      { x: 200, y: 0, width: 0, height: 150 },
      { x: 0, y: 100, width: 250, height: 0 },
    ]);
  });
});

describe("constraints and guides in the doc", () => {
  it("store, copy and clear them", () => {
    const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
    const pageId = doc.ensurePage();
    const board = doc.createArtboard(pageId, {});
    const child = doc.createNode({ type: "rectangle", styles: { position: "absolute" } }, { parentId: board });
    doc.setConstraints([child], { horizontal: "end" });
    expect(doc.requireNode(child).constraints).toEqual({ horizontal: "end", vertical: "start" });
    doc.setGuides(board, [DEFAULT_GUIDE]);
    expect(doc.requireNode(board).guides).toEqual([DEFAULT_GUIDE]);

    const { ids } = doc.duplicateNodes([board]);
    const copy = ids[0] as string;
    expect(doc.requireNode(copy).guides).toEqual([DEFAULT_GUIDE]);
    expect(doc.requireNode(doc.childIds(copy)[0] as string).constraints).toEqual({
      horizontal: "end",
      vertical: "start",
    });

    doc.setConstraints([child], { horizontal: "start" });
    expect(doc.requireNode(child).constraints).toBeUndefined();
    doc.setGuides(board, []);
    expect(doc.requireNode(board).guides).toBeUndefined();
    expect(() => doc.setGuides(child, [DEFAULT_GUIDE])).toThrow(/Only frames/);
  });
});
