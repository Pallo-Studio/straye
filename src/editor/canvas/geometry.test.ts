import { describe, expect, it } from "vitest";
import { axisScale, normalizeAngle, orientedBox, type Quad, rotateAbout, type Scalable, scaledBox } from "./geometry";

const box = (cx: number, cy: number, width: number, height: number, angle = 0): Quad => ({
  cx,
  cy,
  width,
  height,
  angle,
});

const item = (quad: Quad, patch: Partial<Scalable> = {}): Scalable => ({
  cx: quad.cx,
  cy: quad.cy,
  width: quad.width,
  height: quad.height,
  angle: quad.angle,
  left: quad.cx - quad.width / 2,
  top: quad.cy - quad.height / 2,
  placed: true,
  parentAngle: 0,
  ...patch,
});

describe("group boxes", () => {
  it("bound several layers upright, and turned with the group", () => {
    const quads = [box(50, 20, 100, 40), box(250, 120, 100, 40)];
    expect(orientedBox(quads, 0)).toMatchObject({ cx: 150, cy: 70, width: 300, height: 140, angle: 0 });
    // Turn both layers 90 degrees about their shared centre: the turned box is the same size as before.
    const turned = quads.map((quad) => {
      const c = rotateAbout({ x: quad.cx, y: quad.cy }, { x: 150, y: 70 }, 90);
      return box(c.x, c.y, quad.width, quad.height, 90);
    });
    const group = orientedBox(turned, 90) as Quad;
    expect(group.cx).toBeCloseTo(150);
    expect(group.cy).toBeCloseTo(70);
    expect(group.width).toBeCloseTo(300);
    expect(group.height).toBeCloseTo(140);
  });

  it("keep angles in -180 to 180", () => {
    expect(normalizeAngle(190)).toBe(-170);
    expect(normalizeAngle(-190)).toBe(170);
    expect(normalizeAngle(45.04)).toBe(45);
  });
});

describe("scaling layers inside a box", () => {
  it("stretches a turned layer along its own axes, not its bounding box", () => {
    // At 45 degrees a horizontal stretch pulls both of the layer's sides equally.
    const factor = axisScale(45, 1.5, 1);
    expect(factor.x).toBeCloseTo(factor.y);
    expect(factor.x).toBeCloseTo(Math.sqrt((1.5 ** 2 + 1) / 2));
    // Square to the box: the plain factors; across it: swapped.
    expect(axisScale(0, 2, 3)).toEqual({ x: 2, y: 3 });
    expect(axisScale(90, 2, 3).x).toBeCloseTo(3);
  });

  it("scales every layer by the same factor when the box scales evenly, turned or not", () => {
    const from = box(150, 20, 300, 40);
    const upright = item(box(50, 20, 100, 40));
    const turned = item(box(150, 20, 100, 40, 45));
    const center = { x: 225, y: 30 };
    const a = scaledBox(upright, from, center, 1.5, 1.5, true, true);
    const b = scaledBox(turned, from, center, 1.5, 1.5, true, true);
    expect(a.width).toBe(150);
    expect(b.width).toBe(150);
    expect(a.height).toBe(60);
    expect(b.height).toBe(60);
  });

  it("writes only the sides an edge handle changes on a layer square to the box", () => {
    const from = box(50, 20, 100, 40);
    const text = item(from);
    const out = scaledBox(text, from, { x: 75, y: 20 }, 1.5, 1, true, false);
    expect(out).toEqual({ width: 150, left: 0, top: 0 });
  });

  it("moves a placed layer by its centre's travel, in its turned parent's axes", () => {
    const from = box(0, 0, 100, 100);
    // A 10 by 10 layer at the box's right edge, inside a parent turned 90 degrees.
    const child = item(box(50, 0, 10, 10), { left: 0, top: 0, parentAngle: 90 });
    const out = scaledBox(child, from, { x: 0, y: 0 }, 2, 2, true, true);
    // The centre travels 50 to the right in the world: in a parent turned a quarter clockwise, 50 up its own y axis.
    expect(out.width).toBe(20);
    expect(out.left).toBeCloseTo(-5);
    expect(out.top).toBeCloseTo(-55);
  });
});
