import { describe, expect, it } from "vitest";
import type { Rect } from "../store";
import { type BoardPlan, type PlanInput, planBoards } from "./board-plan";

// Fifty 1440 x 900 artboards ten across, 160 apart, as scripts/seed-big-page.ts lays them out.
const boxes = new Map<string, Rect>(
  Array.from({ length: 50 }, (_, i) => [
    `b${i}`,
    { x: (i % 10) * 1600, y: Math.floor(i / 10) * 1060, width: 1440, height: 900 },
  ]),
);
const ids = Array.from(boxes.keys());

function plan(overrides: Partial<PlanInput>): BoardPlan {
  return planBoards({
    ids,
    camera: { x: 0, y: 0, zoom: 1 },
    viewport: { width: 1000, height: 800 },
    boxOf: (id) => boxes.get(id) ?? null,
    active: new Set(),
    pictureOf: () => undefined,
    still: () => true,
    previous: null,
    ...overrides,
  });
}

describe("which artboards the canvas mounts", () => {
  it("mounts only what is in view, plus a margin", () => {
    const result = plan({});
    // The viewport (0..1000 x 0..800) and half of it again on each side reach the first board and the one under it.
    expect([...result.live]).toEqual(["b0", "b10"]);
    expect(result.pictures.size).toBe(0);
  });

  it("keeps an artboard mounted a little past where it would mount, so a wobbling pan doesn't churn", () => {
    const first = plan({ camera: { x: -1000, y: 0, zoom: 1 } });
    expect(first.live.has("b1")).toBe(true);
    // Panned back left: b1 starts at 1600, past the mount margin (to 1550) but inside the unmount margin (to 2050).
    const back = plan({ camera: { x: -50, y: 0, zoom: 1 }, previous: first });
    expect(back.live.has("b1")).toBe(true);
    expect(plan({ camera: { x: -50, y: 0, zoom: 1 } }).live.has("b1")).toBe(false);
  });

  it("keeps selected and pinned artboards live off screen", () => {
    expect(plan({ active: new Set(["b49"]) }).live.has("b49")).toBe(true);
  });

  it("mounts an artboard whose box isn't known yet, so it can be measured", () => {
    expect(plan({ boxOf: (id) => (id === "b30" ? null : (boxes.get(id) ?? null)) }).live.has("b30")).toBe(true);
  });

  it("mounts nothing before the viewport has been measured", () => {
    expect(plan({ viewport: { width: 0, height: 0 } }).live.size).toBe(0);
  });

  it("draws inactive artboards as pictures at low zoom, or placeholders until their picture is ready", () => {
    const camera = { x: 0, y: 0, zoom: 0.1 };
    const viewport = { width: 1600, height: 600 };
    const result = plan({
      camera,
      viewport,
      pictureOf: (id) => (id === "b0" ? "blob:b0" : undefined),
      active: new Set(["b1"]),
      still: (id) => id !== "b2",
    });
    expect(result.pictures.get("b0")).toBe("blob:b0");
    // Selected (active) and moving (a shader or video) artboards stay live.
    expect(result.live.has("b1")).toBe(true);
    expect(result.live.has("b2")).toBe(true);
    expect(result.placeholders.has("b3")).toBe(true);
    // One live when the zoom went below the line stays live until its picture is ready...
    const before = plan({ camera: { x: 0, y: 0, zoom: 0.3 }, viewport });
    expect(before.live.has("b0")).toBe(true);
    const zoomedOut = plan({ camera, viewport, previous: before });
    expect(zoomedOut.live.has("b0")).toBe(true);
    expect(plan({ camera: { ...camera, x: -1 }, viewport, previous: zoomedOut }).live.has("b0")).toBe(true);
    // ...while one mounted at low zoom only for a while (pinned by an export) goes back to its box when let go.
    const pinned = plan({ camera, viewport, previous: zoomedOut, active: new Set(["b5"]) });
    expect(pinned.live.has("b5")).toBe(true);
    expect(plan({ camera, viewport, previous: pinned }).placeholders.has("b5")).toBe(true);
  });

  it("hands back the same plan when nothing changed, so nothing re-renders", () => {
    const first = plan({});
    expect(plan({ previous: first, camera: { x: -5, y: -5, zoom: 1 } })).toBe(first);
  });
});
