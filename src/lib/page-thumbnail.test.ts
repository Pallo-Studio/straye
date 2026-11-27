import { describe, expect, it } from "vitest";
import {
  type Fit,
  fitExtent,
  pageExtent,
  pxValue,
  type Rect,
  THUMBNAIL_BOX,
  THUMBNAIL_MARGIN,
  THUMBNAIL_MAX_ZOOM,
  thumbnailNodes,
} from "./page-thumbnail";

/** Where a canvas rect lands in the box under a fit. */
const place = (rect: Rect, fit: Fit): Rect => ({
  x: rect.x * fit.scale + fit.x,
  y: rect.y * fit.scale + fit.y,
  width: rect.width * fit.scale,
  height: rect.height * fit.scale,
});

/** The rect sits inside the box with the margin kept, and is centred on both axes. */
function expectFittedAndCentred(rect: Rect) {
  expect(rect.x).toBeGreaterThanOrEqual(THUMBNAIL_MARGIN - 1e-9);
  expect(rect.y).toBeGreaterThanOrEqual(THUMBNAIL_MARGIN - 1e-9);
  expect(rect.x + rect.width).toBeLessThanOrEqual(THUMBNAIL_BOX.width - THUMBNAIL_MARGIN + 1e-9);
  expect(rect.y + rect.height).toBeLessThanOrEqual(THUMBNAIL_BOX.height - THUMBNAIL_MARGIN + 1e-9);
  expect(rect.x + rect.width / 2).toBeCloseTo(THUMBNAIL_BOX.width / 2, 9);
  expect(rect.y + rect.height / 2).toBeCloseTo(THUMBNAIL_BOX.height / 2, 9);
}

describe("page extent", () => {
  it("is null for an empty page, or one whose nodes have no size", () => {
    expect(pageExtent([])).toBeNull();
    expect(pageExtent([{ x: 10, y: 10, width: 0, height: 0 }])).toBeNull();
  });

  it("is the one artboard on a page of one", () => {
    expect(pageExtent([{ x: 120, y: 40, width: 1440, height: 900 }])).toEqual({
      x: 120,
      y: 40,
      width: 1440,
      height: 900,
    });
  });

  it("holds every node, at negative coordinates too, and keeps lines with no height", () => {
    const rects = [
      { x: -500, y: -300, width: 375, height: 812 },
      { x: 0, y: 0, width: 1440, height: 900 },
      { x: 1540, y: 2000, width: 200, height: 0 },
      { x: 9, y: 9, width: 0, height: 0 },
    ];
    expect(pageExtent(rects)).toEqual({ x: -500, y: -300, width: 2240, height: 2300 });
  });

  it("skips boxes that aren't numbers", () => {
    expect(
      pageExtent([
        { x: Number.NaN, y: 0, width: 10, height: 10 },
        { x: 0, y: 0, width: 10, height: 20 },
      ]),
    ).toEqual({ x: 0, y: 0, width: 10, height: 20 });
  });
});

describe("fitting the page into the card", () => {
  it("zooms one desktop artboard to fit, limited by its height, and centres it", () => {
    const artboard = { x: 300, y: 200, width: 1440, height: 900 };
    const fit = fitExtent(artboard);
    expect(fit.scale).toBeCloseTo((THUMBNAIL_BOX.height - 2 * THUMBNAIL_MARGIN) / 900, 9);
    expectFittedAndCentred(place(artboard, fit));
  });

  it("shows a tall single page scaled down to the card's height", () => {
    const page = { x: 0, y: 0, width: 1440, height: 12_000 };
    const fit = fitExtent(page);
    const placed = place(page, fit);
    expect(placed.height).toBeCloseTo(THUMBNAIL_BOX.height - 2 * THUMBNAIL_MARGIN, 9);
    expectFittedAndCentred(placed);
  });

  it("maps many artboards spread out, negative coordinates included, into the box", () => {
    const rects = Array.from({ length: 30 }, (_, i) => ({
      x: (i % 6) * 1600 - 4000,
      y: Math.floor(i / 6) * 1100 - 2500,
      width: 1440,
      height: 900,
    }));
    const extent = pageExtent(rects) as Rect;
    const fit = fitExtent(extent);
    expectFittedAndCentred(place(extent, fit));
    for (const rect of rects) {
      const placed = place(rect, fit);
      expect(placed.x).toBeGreaterThanOrEqual(THUMBNAIL_MARGIN - 1e-9);
      expect(placed.y).toBeGreaterThanOrEqual(THUMBNAIL_MARGIN - 1e-9);
    }
    // Six across is the wider side: the width decides the zoom.
    expect(place(extent, fit).width).toBeCloseTo(THUMBNAIL_BOX.width - 2 * THUMBNAIL_MARGIN, 9);
  });

  it("never blows a small thing up past the zoom limit", () => {
    const icon = { x: -40, y: -40, width: 48, height: 48 };
    const fit = fitExtent(icon);
    expect(fit.scale).toBe(THUMBNAIL_MAX_ZOOM);
    expectFittedAndCentred(place(icon, fit));
  });

  it("fits a lone line with no height by its width", () => {
    const line = { x: 0, y: 50, width: 5000, height: 0 };
    const fit = fitExtent(line);
    expect(fit.scale).toBeCloseTo((THUMBNAIL_BOX.width - 2 * THUMBNAIL_MARGIN) / 5000, 9);
    expect(place(line, fit).y).toBeCloseTo(THUMBNAIL_BOX.height / 2, 9);
  });
});

describe("very full pages", () => {
  it("draw every node up to the limit, then only the largest, in stacking order", () => {
    const entries = [5, 50, 1, 40, 30].map((area, i) => ({ id: `n${i}`, area }));
    expect(thumbnailNodes(entries, 5)).toEqual(entries);
    expect(thumbnailNodes(entries, 3).map((entry) => entry.id)).toEqual(["n1", "n3", "n4"]);
    // Ties keep the node that comes first.
    const ties = [1, 1, 1].map((area, i) => ({ id: `t${i}`, area }));
    expect(thumbnailNodes(ties, 2).map((entry) => entry.id)).toEqual(["t0", "t1"]);
  });

  it("read sizes from px styles only", () => {
    expect(pxValue("1440px")).toBe(1440);
    expect(pxValue("-12.5px")).toBe(-12.5);
    expect(pxValue("375")).toBe(375);
    for (const value of [undefined, "", "fit-content", "50%", "10rem"]) expect(pxValue(value)).toBeNull();
  });
});
