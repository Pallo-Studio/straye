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

  it("covers others' artboards with their last picture while the camera moves at low zoom, and only then", () => {
    const camera = { x: 0, y: 0, zoom: 0.1 };
    const viewport = { width: 1600, height: 600 };
    const base = {
      camera,
      viewport,
      // b0 is being worked on by an agent, b1 too but is also selected here, b2 by an agent with no picture yet.
      others: new Set(["b0", "b1", "b2"]),
      active: new Set(["b1"]),
      pictureOf: () => undefined,
      lastPictureOf: (id: string) => (id === "b2" ? undefined : `blob:${id}-old`),
    };
    // At rest: live, as they always were.
    const resting = plan(base);
    expect(["b0", "b1", "b2"].every((id) => resting.live.has(id))).toBe(true);
    expect(resting.covered.size).toBe(0);
    // Moving: still mounted, and the agent's artboard is drawn from its last picture, even an out of date one.
    const moving = plan({ ...base, moving: true, previous: resting });
    expect(["b0", "b1", "b2"].every((id) => moving.live.has(id))).toBe(true);
    expect([...moving.covered]).toEqual([["b0", "blob:b0-old"]]);
    // Not at a zoom where artboards are live anyway.
    expect(plan({ ...base, moving: true, camera: { x: 0, y: 0, zoom: 0.5 } }).covered.size).toBe(0);
    // Back at rest: live and uncovered again.
    expect(plan({ ...base, previous: moving }).covered.size).toBe(0);
  });

  it("draws others' artboards that aren't mounted yet from their pictures while moving or on a page just opened", () => {
    const camera = { x: 0, y: 0, zoom: 0.1 };
    const viewport = { width: 1600, height: 600 };
    const base = {
      camera,
      viewport,
      others: new Set(["b0", "b1"]),
      pictureOf: (id: string) => (id === "b0" ? "blob:b0" : undefined),
      lastPictureOf: (id: string) => (id === "b1" ? "blob:b1-old" : undefined),
    };
    const opened = plan({ ...base, moving: true });
    expect(opened.pictures.get("b0")).toBe("blob:b0");
    expect(opened.pictures.get("b1")).toBe("blob:b1-old");
    expect(opened.live.has("b0") || opened.live.has("b1")).toBe(false);
    // At rest they mount, as artboards someone else is in always have.
    const rested = plan({ ...base, previous: opened });
    expect(rested.live.has("b0") && rested.live.has("b1")).toBe(true);
    // One already mounted stays mounted (covered, not unmounted) when the camera moves again.
    const moved = plan({ ...base, moving: true, previous: rested });
    expect(moved.live.has("b0")).toBe(true);
    expect(moved.covered.get("b0")).toBe("blob:b0");
  });

  it("never covers an artboard that can't be a picture, and prefers a current picture to the last one", () => {
    const camera = { x: 0, y: 0, zoom: 0.1 };
    const viewport = { width: 1600, height: 600 };
    const base = {
      camera,
      viewport,
      others: new Set(["b0", "b1"]),
      pictureOf: (id: string) => (id === "b0" ? "blob:b0-now" : undefined),
      lastPictureOf: (id: string) => `blob:${id}-old`,
      // b1 holds a video (it moves): a picture would freeze it.
      still: (id: string) => id !== "b1",
    };
    const resting = plan(base);
    const moving = plan({ ...base, moving: true, previous: resting });
    expect(moving.covered.get("b0")).toBe("blob:b0-now");
    expect(moving.covered.has("b1")).toBe(false);
    expect(moving.live.has("b1")).toBe(true);
    // Not mounted yet: b1 mounts as it always did, b0 shows its current picture.
    const opened = plan({ ...base, moving: true });
    expect(opened.pictures.get("b0")).toBe("blob:b0-now");
    expect(opened.live.has("b1")).toBe(true);
  });

  it("hands back the same plan when nothing changed, so nothing re-renders", () => {
    const first = plan({});
    expect(plan({ previous: first, camera: { x: -5, y: -5, zoom: 1 } })).toBe(first);
  });

  it("draws artboards past the edge of the screen from their picture until they come close", () => {
    const camera = { x: 0, y: 0, zoom: 1 };
    const pictureOf = (id: string) => `blob:${id}`;
    // The viewport ends at 800 and b10 starts at 1060: mounted ahead without a picture, drawn from one it has.
    expect(plan({ camera }).live.has("b10")).toBe(true);
    const result = plan({ camera, pictureOf });
    expect([...result.live]).toEqual(["b0"]);
    expect(result.pictures.get("b10")).toBe("blob:b10");
    // Panned to 60 from it, it goes live, and stays live until it is well out again.
    const near = plan({ camera: { ...camera, y: -200 }, pictureOf, previous: result });
    expect(near.live.has("b10")).toBe(true);
    expect(plan({ camera, pictureOf, previous: near }).live.has("b10")).toBe(true);
    expect(plan({ camera: { ...camera, y: 100 }, pictureOf, previous: near }).live.has("b10")).toBe(false);
    // One being worked in stays live wherever it is, and so does one that moves.
    expect(plan({ camera, pictureOf, active: new Set(["b10"]) }).live.has("b10")).toBe(true);
    expect(plan({ camera, pictureOf, still: () => false }).live.has("b10")).toBe(true);
  });

  it("holds artboards back until they are let through, as their picture or a box", () => {
    const camera = { x: 0, y: 0, zoom: 0.3 };
    const viewport = { width: 1000, height: 300 };
    const admitted = new Set<string>();
    const held = () =>
      plan({
        camera,
        viewport,
        admit: (id) => admitted.has(id),
        pictureOf: (id) => (id === "b1" ? "blob:b1" : undefined),
        // One edited since its picture was drawn never shows how it was.
        lastPictureOf: () => "blob:old",
        active: new Set(["b2"]),
      });
    const first = held();
    expect([...first.live]).toEqual(["b2"]);
    expect(first.waiting.has("b0")).toBe(true);
    expect(first.placeholders.has("b0")).toBe(true);
    expect(first.pictures.get("b1")).toBe("blob:b1");
    admitted.add("b0");
    const next = held();
    expect(next.live.has("b0")).toBe(true);
    expect(next.waiting.has("b0")).toBe(false);
    // Once live it stays, whatever is let through after.
    admitted.clear();
    expect(plan({ camera, viewport, admit: () => false, previous: next }).live.has("b0")).toBe(true);
  });

  it("hands back the same plan while the same artboards wait", () => {
    const waiting = { camera: { x: 0, y: 0, zoom: 0.3 }, admit: () => false };
    const first = plan(waiting);
    expect(first.waiting.size).toBeGreaterThan(0);
    expect(plan({ ...waiting, previous: first })).toBe(first);
  });
});
