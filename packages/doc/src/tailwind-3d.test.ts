import { describe, expect, it } from "vitest";
import { CanvasDoc } from "./doc";
import { stylesToTailwind, toTailwindJsx, transformClasses } from "./tailwind";
import { type Transform, transformFunctions } from "./transform";

// 3D transforms as Tailwind 4 utilities. Tailwind draws translate, rotate and scale as separate properties around
// the transform list, so the classes are checked by the picture they draw, not only by their names.

type M = number[];
const mul = (a: M, b: M): M => {
  const out = new Array(16).fill(0);
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[r * 4 + c] += (a[r * 4 + k] ?? 0) * (b[k * 4 + c] ?? 0);
  return out;
};
const I: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const rad = (deg: number) => (deg * Math.PI) / 180;
const rx = (d: number): M => [
  1,
  0,
  0,
  0,
  0,
  Math.cos(rad(d)),
  -Math.sin(rad(d)),
  0,
  0,
  Math.sin(rad(d)),
  Math.cos(rad(d)),
  0,
  0,
  0,
  0,
  1,
];
const ry = (d: number): M => [
  Math.cos(rad(d)),
  0,
  Math.sin(rad(d)),
  0,
  0,
  1,
  0,
  0,
  -Math.sin(rad(d)),
  0,
  Math.cos(rad(d)),
  0,
  0,
  0,
  0,
  1,
];
const rz = (d: number): M => [
  Math.cos(rad(d)),
  -Math.sin(rad(d)),
  0,
  0,
  Math.sin(rad(d)),
  Math.cos(rad(d)),
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  1,
];
const tz = (z: number): M => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, z, 0, 0, 0, 1];
const sc = (x: number, y: number): M => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** What Tailwind 4 draws for these classes: translate, rotate, scale, then transform (rotate-x, -y, -z). */
function tailwindMatrix(classes: string[]): M {
  let translate = I;
  let rotate = I;
  let scale = I;
  const list = { x: I, y: I, z: I };
  for (const cls of classes) {
    const negative = cls.startsWith("-");
    const body = negative ? cls.slice(1) : cls;
    const value = (raw: string, unit: number) => {
      const arbitrary = /^\[(-?[\d.]+)(?:px|deg)\]$/.exec(raw);
      const n = arbitrary ? Number(arbitrary[1]) : Number(raw) * unit;
      return negative ? -n : n;
    };
    const depth = /^translate-z-(.+)$/.exec(body);
    const tilt = /^rotate-([xyz])-(.+)$/.exec(body);
    const turn = /^rotate-(.+)$/.exec(body);
    if (depth) translate = tz(value(depth[1] as string, 4));
    else if (tilt) {
      const angle = value(tilt[2] as string, 1);
      list[tilt[1] as "x" | "y" | "z"] = tilt[1] === "x" ? rx(angle) : tilt[1] === "y" ? ry(angle) : rz(angle);
    } else if (turn) rotate = rz(value(turn[1] as string, 1));
    else if (cls === "-scale-x-100") scale = sc(-1, 1);
    else if (cls === "-scale-y-100") scale = sc(1, -1);
    else if (cls === "-scale-100") scale = sc(-1, -1);
    else throw new Error(`No matrix for ${cls}`);
  }
  return [translate, rotate, scale, list.x, list.y, list.z].reduce(mul);
}

function cssMatrix(t: Transform): M {
  let m = I;
  if (t.depth) m = mul(m, tz(t.depth));
  if (t.rotateX) m = mul(m, rx(t.rotateX));
  if (t.rotateY) m = mul(m, ry(t.rotateY));
  if (t.rotate) m = mul(m, rz(t.rotate));
  if (t.flipX || t.flipY) m = mul(m, sc(t.flipX ? -1 : 1, t.flipY ? -1 : 1));
  return m;
}

const close = (a: M, b: M) => a.every((value, i) => Math.abs(value - (b[i] as number)) < 1e-9);

describe("3D transforms as Tailwind classes", () => {
  it("writes the utilities", () => {
    expect(transformClasses("rotate(45deg)")).toEqual(["rotate-45"]);
    expect(transformClasses("rotate(-12.5deg)")).toEqual(["-rotate-[12.5deg]"]);
    expect(transformClasses("rotateX(20deg) rotateY(-30deg)")).toEqual(["rotate-x-20", "-rotate-y-30"]);
    expect(transformClasses("translateZ(40px) rotateY(180deg)")).toEqual(["translate-z-10", "rotate-y-180"]);
    expect(transformClasses("translateZ(15px)")).toEqual(["translate-z-[15px]"]);
    expect(transformClasses("scaleX(-1)")).toEqual(["-scale-x-100"]);
    expect(transformClasses("skewX(10deg)")).toBeNull();
    expect(
      stylesToTailwind({
        transformOrigin: "0% 100%",
        backfaceVisibility: "hidden",
        perspective: "800px",
        perspectiveOrigin: "50% 0%",
        transformStyle: "preserve-3d",
      }).classes,
    ).toEqual([
      "origin-bottom-left",
      "backface-hidden",
      "perspective-midrange",
      "perspective-origin-top",
      "transform-3d",
    ]);
    expect(stylesToTailwind({ transformOrigin: "25% 75%", perspective: "650px" }).classes).toEqual([
      "origin-[25%_75%]",
      "perspective-[650px]",
    ]);
  });

  it("draws the same picture as the CSS it stands for, flips included", () => {
    const samples: Transform[] = [
      { rotate: 30 },
      { rotate: 30, flipY: true },
      { rotateX: 20, rotateY: 35 },
      { rotateX: 20, rotateY: 35, rotate: 15 },
      { rotateX: 20, rotateY: 35, rotate: 15, flipX: true },
      { rotateX: -40, rotate: 70, flipY: true, depth: 24 },
      { rotateY: 180, flipX: true, flipY: true, rotate: 10 },
    ];
    for (const sample of samples) {
      const classes = transformClasses(transformFunctions(sample)) ?? [];
      expect(close(tailwindMatrix(classes), cssMatrix(sample)), `${JSON.stringify(sample)} ${classes}`).toBe(true);
    }
  });

  it("puts a layer's 3D fields and a frame's camera on the JSX", () => {
    const doc = new CanvasDoc();
    const pageId = doc.ensurePage();
    const board = doc.createNode(
      {
        type: "frame",
        name: "Scene",
        styles: { width: 300, height: 300 },
        scene3d: { perspective: 800, mode: "preserve" },
        children: [
          {
            type: "rectangle",
            name: "Card",
            styles: { width: 100, height: 140 },
            transform: { rotateY: 180, backface: "hidden" },
          },
        ],
      },
      { parentId: null, pageId },
    );
    const jsx = toTailwindJsx(doc, [board], { header: false });
    expect(jsx).toContain("perspective-midrange");
    expect(jsx).toContain("transform-3d");
    expect(jsx).toContain("rotate-y-180");
    expect(jsx).toContain("backface-hidden");
  });
});
