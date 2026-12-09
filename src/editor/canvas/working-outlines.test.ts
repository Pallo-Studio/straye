import { describe, expect, it } from "vitest";
import { FILLS_VIEWPORT, outlineHidden, viewportCover, workingRoots } from "./working-outlines";

// A landing page frame with nested parts, and a second frame beside it.
const parents: Record<string, string | undefined> = {
  landing: undefined,
  nav: "landing",
  logo: "nav",
  hero: "landing",
  cta: "hero",
  strip: "landing",
  pricing: undefined,
  plan: "pricing",
};
const rootOf = (id: string) => {
  let current = id;
  while (parents[current]) current = parents[current] as string;
  return current;
};
const viewport = { width: 1000, height: 800 };
const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

describe("which working outlines are drawn", () => {
  it("draws one outline for a frame however many of its nested parts are being worked on", () => {
    expect(workingRoots(["nav", "logo", "cta", "strip"], rootOf)).toEqual(["landing"]);
    expect(workingRoots(["landing", "nav", "cta"], rootOf)).toEqual(["landing"]);
  });

  it("draws one per top-level frame, never for children", () => {
    expect(workingRoots(["cta", "plan", "strip", "pricing"], rootOf)).toEqual(["landing", "pricing"]);
  });

  it("outlines a top-level layer that is itself the work", () => {
    expect(workingRoots(["pricing"], rootOf)).toEqual(["pricing"]);
    expect(workingRoots([], rootOf)).toEqual([]);
  });
});

describe("when a working outline steps aside", () => {
  it("measures how much of the viewport a frame covers, clipped to the viewport", () => {
    expect(viewportCover(rect(0, 0, 500, 400), viewport)).toBe(0.25);
    expect(viewportCover(rect(-2000, -2000, 5000, 5000), viewport)).toBe(1);
    expect(viewportCover(rect(2000, 0, 100, 100), viewport)).toBe(0);
    expect(viewportCover(rect(0, 0, 100, 100), { width: 0, height: 0 })).toBe(0);
  });

  it("shows on a frame seen from afar that nobody is looking at", () => {
    expect(outlineHidden("landing", rect(100, 100, 300, 500), viewport, new Set())).toBe(false);
  });

  it("hides on a frame this person has selected or hovered, or something inside it", () => {
    expect(outlineHidden("landing", rect(100, 100, 300, 500), viewport, new Set(["landing"]))).toBe(true);
    expect(outlineHidden("landing", rect(100, 100, 300, 500), viewport, new Set(["pricing"]))).toBe(false);
  });

  it("hides once zoomed in so the frame fills most of the viewport and runs past it", () => {
    const big = rect(-100, -100, 1200, 1000);
    expect(viewportCover(big, viewport)).toBeGreaterThanOrEqual(FILLS_VIEWPORT);
    expect(outlineHidden("landing", big, viewport, new Set())).toBe(true);
    // Running past an edge alone is not enough: a big frame mostly off screen still shows.
    expect(outlineHidden("landing", rect(-900, -100, 1200, 1000), viewport, new Set())).toBe(false);
  });

  it("keeps the outline on a frame fitted to the screen", () => {
    const fitted = rect(80, 40, 840, 720);
    expect(viewportCover(fitted, viewport)).toBeGreaterThanOrEqual(FILLS_VIEWPORT);
    expect(outlineHidden("landing", fitted, viewport, new Set())).toBe(false);
  });
});
