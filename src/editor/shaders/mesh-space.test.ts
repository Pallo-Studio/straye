import { newShaderFill } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { boxToShader, shaderToBox } from "./mesh-space";

describe("mesh spot placement", () => {
  const params = newShaderFill("mesh-gradient").params;

  it("puts the shader's centre in the middle of the box", () => {
    expect(shaderToBox([0.5, 0.5], params, 400, 200)).toEqual({ x: 200, y: 100 });
  });

  it("fits the shader's unit square inside the box (contain), y up", () => {
    // A 400 by 200 box shows shader x from -0.5 to 1.5 and y from 0 (bottom) to 1 (top).
    expect(shaderToBox([0, 1], params, 400, 200)).toEqual({ x: 100, y: 0 });
    expect(shaderToBox([1.5, 0], params, 400, 200)).toEqual({ x: 400, y: 200 });
  });

  it("follows rotation, scale and offset both ways", () => {
    const moved = { ...params, rotation: 30, scale: 1.7, offsetX: 0.2, offsetY: -0.1, fit: "cover" };
    for (const point of [
      [0.1, 0.9],
      [0.7, 0.2],
      [1.2, -0.3],
    ] as [number, number][]) {
      const at = shaderToBox(point, moved, 640, 360);
      const back = boxToShader(at.x, at.y, moved, 640, 360);
      expect(back[0]).toBeCloseTo(point[0], 9);
      expect(back[1]).toBeCloseTo(point[1], 9);
    }
  });

  it("matches the vertex shader for a rotated graphic", () => {
    // A quarter turn: object space is the layer turned by +90 degrees, so the layer's right edge centre maps to the
    // shader's top centre (x 0.5, y 1) in a square box.
    const turned = { ...params, rotation: 90 };
    const [x, y] = boxToShader(200, 100, turned, 200, 200);
    expect(x).toBeCloseTo(0.5, 9);
    expect(y).toBeCloseTo(1, 9);
  });
});
