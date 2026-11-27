import { describe, expect, it } from "vitest";
import { outOfView, recentre } from "./paste-place";

describe("placing a pasted page", () => {
  it("moves the group so its real centre sits on the view's centre", () => {
    // Placed as if it were 40 px tall, it turned out 4051 px tall.
    expect(recentre({ x: -720, y: -20, width: 1440, height: 4051 }, { x: 0, y: 0 })).toEqual({ dx: 0, dy: -2005 });
    expect(recentre({ x: 10, y: 10, width: 100, height: 50 }, { x: 60, y: 35 })).toEqual({ dx: 0, dy: 0 });
  });

  it("frames what doesn't fit in view, and leaves what does", () => {
    const view = { x: -600, y: -400, width: 1200, height: 800 };
    expect(outOfView({ x: -720, y: -2025, width: 1440, height: 4051 }, view)).toBe(true);
    expect(outOfView({ x: -100, y: -50, width: 200, height: 100 }, view)).toBe(false);
  });
});
