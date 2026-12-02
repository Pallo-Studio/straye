import { describe, expect, it } from "vitest";
import { type LiveCandidate, MAX_LIVE_SPLINE, planLiveScenes } from "./spline-live";

// The live-scene cap (spline-live.ts): which Spline scenes get a WebGL context of their own.

const layer = (id: number, extra: Partial<LiveCandidate> = {}): LiveCandidate => ({
  id,
  visible: true,
  live: false,
  pinned: 0,
  order: id,
  ...extra,
});

describe("the live Spline scene cap", () => {
  it("plays the first four scenes on screen and leaves the fifth to click to play", () => {
    expect(MAX_LIVE_SPLINE).toBe(4);
    const five = [1, 2, 3, 4, 5].map((id) => layer(id));
    expect([...planLiveScenes(five)].sort()).toEqual([1, 2, 3, 4]);
  });

  it("gives a clicked scene a place, taken from the last scene in page order", () => {
    const live = [1, 2, 3, 4].map((id) => layer(id, { live: true }));
    const plan = planLiveScenes([...live, layer(5, { pinned: 1 })]);
    expect([...plan].sort()).toEqual([1, 2, 3, 5]);
    // The latest click wins over an earlier one.
    const again = planLiveScenes([
      layer(1, { live: true, pinned: 1 }),
      ...[2, 3, 4].map((id) => layer(id, { live: true })),
      layer(5, { pinned: 2 }),
    ]);
    expect([...again].sort()).toEqual([1, 2, 3, 5]);
  });

  it("puts the prototype player's scene first, over the canvas scenes it covers", () => {
    const canvas = [1, 2, 3, 4].map((id) => layer(id, { live: true, pinned: id }));
    const plan = planLiveScenes([...canvas, layer(5, { front: true })]);
    expect(plan.has(5)).toBe(true);
    expect(plan.size).toBe(4);
  });

  it("keeps scenes that are playing over newly visible ones, so nothing flips back and forth", () => {
    const plan = planLiveScenes([layer(1), layer(2), ...[3, 4, 5, 6].map((id) => layer(id, { live: true }))]);
    expect([...plan].sort()).toEqual([3, 4, 5, 6]);
  });

  it("keeps off-screen scenes only while a place is free, and never counts them past the cap", () => {
    const hidden = [1, 2].map((id) => layer(id, { visible: false, live: true }));
    expect([...planLiveScenes([...hidden, layer(3), layer(4)])].sort()).toEqual([1, 2, 3, 4]);
    // Three scenes come on screen: one off-screen scene gives up its place.
    const plan = planLiveScenes([...hidden, layer(3), layer(4), layer(5)]);
    expect(plan.size).toBe(4);
    expect([...plan].filter((id) => id >= 3).sort()).toEqual([3, 4, 5]);
    // Off screen and never started: nothing loads.
    expect(planLiveScenes([layer(1, { visible: false })]).size).toBe(0);
  });
});
