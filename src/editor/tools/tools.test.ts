import { describe, expect, it } from "vitest";
import { formatGradient, parseGradient } from "../panels/css-values";
import { swapSvgPaints } from "./commands";
import { gradientLine, relinear } from "./gradient-handles";
import { gapsBetween } from "./measure-overlay";
import { spacingZones } from "./spacing-handles";

describe("gradient handles", () => {
  it("find the CSS gradient line", () => {
    const right = gradientLine(90, 200, 100);
    expect(right.length).toBeCloseTo(200);
    expect(right.start.x).toBeCloseTo(0);
    expect(right.start.y).toBeCloseTo(50);
    const diagonal = gradientLine(135, 100, 100);
    expect(diagonal.length).toBeCloseTo(100 * Math.SQRT2);
  });

  it("turn and stretch a linear gradient from where its end stops are dragged", () => {
    const gradient = {
      kind: "linear" as const,
      angle: 180,
      stops: [
        { color: "#000", at: 0 },
        { color: "#888", at: 50 },
        { color: "#fff", at: 100 },
      ],
    };
    // Left edge middle to right edge middle: a 90 degree gradient across the whole box.
    const across = relinear(gradient, { x: 0, y: 50 }, { x: 200, y: 50 }, 200, 100);
    expect(across.angle).toBe(90);
    expect(across.stops.map((stop) => stop.at)).toEqual([0, 50, 100]);
    // Half the width: the stops squeeze into the first half, the middle one keeping its place between them.
    const half = relinear(gradient, { x: 0, y: 50 }, { x: 100, y: 50 }, 200, 100);
    expect(half.stops.map((stop) => stop.at)).toEqual([0, 25, 50]);
  });

  it("keep the interpolation space through the CSS", () => {
    const css = formatGradient({
      kind: "linear",
      angle: 90,
      space: "oklch",
      stops: [
        { color: "#f00", at: 0 },
        { color: "#00f", at: 100 },
      ],
    });
    expect(css).toBe("linear-gradient(90deg in oklch, #f00 0%, #00f 100%)");
    expect(parseGradient(css)).toMatchObject({ kind: "linear", angle: 90, space: "oklch" });
    expect(parseGradient("radial-gradient(circle at 30% 40% in oklab, #000 0%, #fff 100%)")).toMatchObject({
      kind: "radial",
      at: { x: 30, y: 40 },
      space: "oklab",
    });
    expect(parseGradient("linear-gradient(in oklab, #000, #fff)")).toMatchObject({ angle: 180, space: "oklab" });
  });

  it("keep a radial centre and radius, and a conic centre, in the CSS", () => {
    const radial = {
      kind: "radial" as const,
      // Radial gradients have no angle; parsing gives the linear default.
      angle: 180,
      at: { x: 30, y: 40 },
      radius: 120,
      stops: [
        { color: "#000", at: 0 },
        { color: "#fff", at: 100 },
      ],
    };
    const css = formatGradient(radial);
    expect(css).toBe("radial-gradient(circle 120px at 30% 40%, #000 0%, #fff 100%)");
    expect(parseGradient(css)).toEqual(radial);
    const conic = formatGradient({ ...radial, kind: "conic", angle: 45, radius: undefined });
    expect(conic).toBe("conic-gradient(from 45deg at 30% 40%, #000 0%, #fff 100%)");
    expect(parseGradient(conic)).toMatchObject({ kind: "conic", angle: 45, at: { x: 30, y: 40 } });
    // Without handles moved, the plain forms stay as they were.
    expect(formatGradient({ kind: "radial", angle: 0, stops: radial.stops })).toBe(
      "radial-gradient(circle, #000 0%, #fff 100%)",
    );
  });
});

describe("Alt measuring", () => {
  it("measures to the inner edges when one box holds the other", () => {
    const gaps = gapsBetween({ x: 10, y: 20, width: 30, height: 40 }, { x: 0, y: 0, width: 100, height: 100 });
    expect(gaps.map((gap) => gap.to - gap.from)).toEqual([10, 60, 20, 40]);
  });

  it("measures the space between boxes side by side", () => {
    const gaps = gapsBetween({ x: 0, y: 0, width: 10, height: 10 }, { x: 30, y: 5, width: 10, height: 10 });
    expect(gaps).toEqual([{ axis: "x", at: 7.5, from: 10, to: 30 }]);
  });
});

describe("swap fill and stroke", () => {
  it("swaps each path's paints, giving a new stroke a width, and swaps back", () => {
    const svg =
      '<svg viewBox="0 0 10 10"><path d="M0 0L10 10" fill="#FF0000"/><path d="M0 10L10 0" fill="none" stroke="#00FF00" stroke-width="3"/></svg>';
    const once = swapSvgPaints(svg);
    expect(once).toContain('<path stroke-width="1" stroke="#FF0000" d="M0 0L10 10" fill="none"/>');
    expect(once).toContain('fill="#00FF00" stroke-width="3"');
    expect(once).not.toContain('stroke="#00FF00"');
    const twice = swapSvgPaints(once);
    expect(twice).toContain('fill="#FF0000"');
    expect(twice).toContain('stroke="#00FF00"');
  });
});

describe("gap and padding handles", () => {
  it("finds a band per padding side and a zone per gap, in screen space", () => {
    // A 400 by 200 frame at 2x zoom, 1 px border, padding 10 20, two children 30 apart along x.
    const zones = spacingZones(
      { x: 0, y: 0, width: 400, height: 200 },
      [1, 1, 1, 1],
      [10, 20, 10, 20],
      [
        { x: 42, y: 22, width: 100, height: 50 },
        { x: 202, y: 22, width: 100, height: 50 },
      ],
      "x",
      30,
      2,
    );
    const byKind = Object.fromEntries(zones.map((zone) => [zone.key, zone]));
    expect(byKind.top?.rect).toEqual({ x: 6, y: 6, width: 388, height: 16 });
    expect(byKind.left?.value).toBe(20);
    expect(byKind.gap0?.rect).toMatchObject({ x: 142, width: 60 });
    expect(byKind.gap0?.value).toBe(30);
  });

  it("leaves out bands too thin to grab", () => {
    const zones = spacingZones({ x: 0, y: 0, width: 100, height: 100 }, [0, 0, 0, 0], [2, 2, 2, 2], [], "y", 0, 1);
    expect(zones).toEqual([]);
  });
});
