import { describe, expect, it } from "vitest";
import { CanvasDoc } from "./doc";
import { renderStyle } from "./render";
import {
  compileScene,
  compileTransform,
  mixTransform,
  nodeStyles,
  parseOrigin,
  parseTransform,
  type Transform,
  transformFunctions,
} from "./transform";

// A 4x4 matrix model of the CSS transform functions the fields cover, to check that parsing keeps the picture: the
// parsed fields, compiled back, must draw exactly what the original list did.
type M = number[];
const I: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mul = (a: M, b: M): M => {
  const out = new Array(16).fill(0);
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[r * 4 + c] += (a[r * 4 + k] ?? 0) * (b[k * 4 + c] ?? 0);
  return out;
};
const rad = (deg: number) => (deg * Math.PI) / 180;
const rx = (d: number): M => {
  const [c, s] = [Math.cos(rad(d)), Math.sin(rad(d))];
  return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1];
};
const ry = (d: number): M => {
  const [c, s] = [Math.cos(rad(d)), Math.sin(rad(d))];
  return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1];
};
const rz = (d: number): M => {
  const [c, s] = [Math.cos(rad(d)), Math.sin(rad(d))];
  return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
};
const tz = (z: number): M => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, z, 0, 0, 0, 1];
const sc = (x: number, y: number): M => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** The matrix of a CSS transform list (the subset above), composed left to right as CSS does. */
function matrixOf(css: string): M {
  let m = I;
  for (const match of css.matchAll(/(\w+)\(([^)]*)\)/g)) {
    const name = match[1] as string;
    const args = (match[2] as string).split(/\s*,\s*/).map((arg) => Number.parseFloat(arg));
    const [a = 0, b] = args;
    const step =
      name === "rotateX"
        ? rx(a)
        : name === "rotateY"
          ? ry(a)
          : name === "rotate" || name === "rotateZ"
            ? rz(a)
            : name === "translateZ"
              ? tz(a)
              : name === "scaleX"
                ? sc(a, 1)
                : name === "scaleY"
                  ? sc(1, a)
                  : name === "scale"
                    ? sc(a, b ?? a)
                    : null;
    if (!step) throw new Error(`No matrix for ${name}`);
    m = mul(m, step);
  }
  return m;
}

const close = (a: M, b: M) => a.every((value, i) => Math.abs(value - (b[i] as number)) < 1e-9);

describe("compileTransform", () => {
  it("writes the functions in one fixed order, with origin and backface", () => {
    const transform: Transform = {
      rotate: 30,
      rotateX: 20,
      rotateY: -45,
      depth: 40,
      origin: [0, 1],
      backface: "hidden",
      flipX: true,
    };
    expect(compileTransform(transform)).toEqual({
      transform: "translateZ(40px) rotateX(20deg) rotateY(-45deg) rotate(30deg) scaleX(-1)",
      transformOrigin: "0% 100%",
      backfaceVisibility: "hidden",
    });
  });

  it("keeps a raw remainder in front, and leaves nothing for the identity", () => {
    expect(compileTransform({ rotateY: 30 }, "perspective(800px)").transform).toBe("perspective(800px) rotateY(30deg)");
    expect(compileTransform({})).toEqual({});
    expect(compileTransform({ flipX: true, flipY: true }).transform).toBe("scale(-1)");
  });

  it("compiles a frame's camera, never inlining perspective into a layer", () => {
    expect(compileScene({ perspective: 1200, perspectiveOrigin: [0.5, 0], mode: "preserve" })).toEqual({
      perspective: "1200px",
      perspectiveOrigin: "50% 0%",
      transformStyle: "preserve-3d",
    });
    expect(compileScene({ perspective: 0 })).toEqual({});
  });
});

describe("parseTransform", () => {
  it("reads the legacy 2D strings the editor and Figma paste wrote", () => {
    expect(parseTransform("rotate(12deg)")).toEqual({ transform: { rotate: 12 } });
    expect(parseTransform("rotate(-90deg)")).toEqual({ transform: { rotate: -90 } });
    expect(parseTransform("scaleY(-1)")).toEqual({ transform: { flipY: true } });
    expect(parseTransform("scaleX(-1)")).toEqual({ transform: { flipX: true } });
    // Figma paste puts the flip first: mirrored, the turn goes the other way.
    expect(parseTransform("scaleY(-1) rotate(30deg)")).toEqual({ transform: { rotate: -30, flipY: true } });
    expect(parseTransform("rotate(30deg) scaleY(-1)")).toEqual({ transform: { rotate: 30, flipY: true } });
    expect(parseTransform("rotate(0.25turn)")).toEqual({ transform: { rotate: 90 } });
    expect(parseTransform("none")).toEqual({});
    expect(parseTransform("")).toEqual({});
  });

  it("reads 3D functions, axis-aligned rotate3d and translate3d depth", () => {
    expect(parseTransform("rotateX(20deg) rotateY(30deg)")).toEqual({ transform: { rotateX: 20, rotateY: 30 } });
    expect(parseTransform("rotate3d(0, 1, 0, 45deg)")).toEqual({ transform: { rotateY: 45 } });
    expect(parseTransform("rotate3d(-1, 0, 0, 45deg)")).toEqual({ transform: { rotateX: -45 } });
    expect(parseTransform("translateZ(60px) rotateY(90deg)")).toEqual({ transform: { depth: 60, rotateY: 90 } });
    expect(parseTransform("translate3d(0, 0, 12px)")).toEqual({ transform: { depth: 12 } });
    // A turn about z and a depth commute.
    expect(parseTransform("rotate(10deg) translateZ(5px)")).toEqual({ transform: { rotate: 10, depth: 5 } });
  });

  it("keeps a leading perspective() raw, and the whole list raw when the fields can't say it", () => {
    expect(parseTransform("perspective(800px) rotateY(30deg)")).toEqual({
      transform: { rotateY: 30 },
      raw: "perspective(800px)",
    });
    expect(parseTransform("skewX(10deg) rotate(5deg)")).toEqual({ raw: "skewX(10deg) rotate(5deg)" });
    expect(parseTransform("translate(10px, 0)")).toEqual({ raw: "translate(10px, 0)" });
    expect(parseTransform("matrix(1, 0, 0, 1, 0, 0)")).toEqual({ raw: "matrix(1, 0, 0, 1, 0, 0)" });
    // Out of the fixed order: rotateY then rotateX is a different picture.
    expect(parseTransform("rotateY(30deg) rotateX(20deg)")).toEqual({ raw: "rotateY(30deg) rotateX(20deg)" });
    expect(parseTransform("rotate3d(1, 1, 0, 45deg)")).toEqual({ raw: "rotate3d(1, 1, 0, 45deg)" });
    expect(parseTransform("scale(2)")).toEqual({ raw: "scale(2)" });
  });

  it("round trips: compiled fields parse back to the same fields", () => {
    const samples: Transform[] = [
      { rotate: 45 },
      { rotateX: 60, rotateY: -30, depth: 100 },
      { rotate: 15, flipY: true },
      { rotateX: 10, rotateY: 20, rotate: 30, depth: -40, flipX: true },
      { flipX: true, flipY: true, rotate: -120 },
    ];
    for (const sample of samples) expect(parseTransform(transformFunctions(sample)).transform).toEqual(sample);
  });

  it("keeps the picture: any list of the functions it accepts draws the same once compiled (fuzz)", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const angle = () => Math.round(random() * 720 - 360);
    let checked = 0;
    for (let round = 0; round < 400; round++) {
      const parts: string[] = [];
      const count = 1 + Math.floor(random() * 5);
      for (let i = 0; i < count; i++) {
        const pick = Math.floor(random() * 7);
        parts.push(
          pick === 0
            ? `rotateX(${angle()}deg)`
            : pick === 1
              ? `rotateY(${angle()}deg)`
              : pick === 2
                ? `rotate(${angle()}deg)`
                : pick === 3
                  ? `translateZ(${Math.round(random() * 200 - 100)}px)`
                  : pick === 4
                    ? "scaleX(-1)"
                    : pick === 5
                      ? "scaleY(-1)"
                      : "scale(-1)",
        );
      }
      const css = parts.join(" ");
      const parsed = parseTransform(css);
      if (parsed.raw !== undefined) {
        expect(parsed.raw).toBe(css);
        continue;
      }
      checked++;
      expect(close(matrixOf(transformFunctions(parsed.transform)), matrixOf(css)), css).toBe(true);
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe("parseOrigin", () => {
  it("reads keywords and percentages, not lengths", () => {
    expect(parseOrigin("center")).toEqual([0.5, 0.5]);
    expect(parseOrigin("top left")).toEqual([0, 0]);
    expect(parseOrigin("right bottom")).toEqual([1, 1]);
    expect(parseOrigin("25% 75%")).toEqual([0.25, 0.75]);
    expect(parseOrigin("50% 50% 0")).toEqual([0.5, 0.5]);
    expect(parseOrigin("10px 20px")).toBeNull();
  });
});

describe("transform fields in the doc", () => {
  const setup = () => {
    const doc = new CanvasDoc();
    const pageId = doc.ensurePage();
    const board = doc.createNode(
      { type: "frame", name: "Board", styles: { width: 400, height: 400 } },
      { parentId: null, pageId },
    );
    return { doc, pageId, board };
  };

  it("moves transform CSS written as styles into the fields", () => {
    const { doc, board } = setup();
    const card = doc.createNode(
      {
        type: "rectangle",
        styles: { width: 100, height: 100, transform: "rotateY(180deg)", backfaceVisibility: "hidden" },
      },
      { parentId: board },
    );
    const node = doc.requireNode(card);
    expect(node.styles.transform).toBeUndefined();
    expect(node.styles.backfaceVisibility).toBeUndefined();
    expect(node.transform).toEqual({ rotateY: 180, backface: "hidden" });
    expect(nodeStyles(node).transform).toBe("rotateY(180deg)");
    expect(renderStyle(node).backfaceVisibility).toBe("hidden");
  });

  it("keeps a flip when a rotation is written over a flipped and rotated Figma paste", () => {
    const { doc, board } = setup();
    // What Figma paste writes for a layer flipped vertically and turned (figma/convert.ts placement).
    const pasted = doc.createNode(
      { type: "rectangle", styles: { width: 80, height: 40, transform: "scaleY(-1) rotate(30deg)" } },
      { parentId: board },
    );
    expect(doc.requireNode(pasted).transform).toEqual({ rotate: -30, flipY: true });
    // The rotate gesture and the inspector's angle field set the turn alone.
    doc.setTransform([pasted], { rotate: 45 });
    expect(doc.requireNode(pasted).transform).toEqual({ rotate: 45, flipY: true });
    // A whole rotate() string (an agent, an old client) sets the turn too, and the flip goes with it, as CSS says.
    doc.updateStyles(pasted, { transform: "rotate(10deg)" });
    expect(doc.requireNode(pasted).transform).toEqual({ rotate: 10 });
  });

  it("lifts a legacy string on its first write, and migrates files that still have them", () => {
    const { doc, board } = setup();
    const legacy = doc.createNode({ type: "rectangle", styles: { width: 10, height: 10 } }, { parentId: board });
    // Written before the fields existed: straight into the style map.
    const styles = doc.ynode(legacy).get("styles") as import("yjs").Map<string>;
    doc.transact(() => styles.set("transform", "scaleY(-1) rotate(30deg)"));
    expect(doc.requireNode(legacy).transform).toBeUndefined();
    doc.setTransform([legacy], { rotate: 90 });
    expect(doc.requireNode(legacy).transform).toEqual({ rotate: 90, flipY: true });
    expect(doc.requireNode(legacy).styles.transform).toBeUndefined();

    const other = doc.createNode({ type: "rectangle", styles: { width: 10, height: 10 } }, { parentId: board });
    const skewed = doc.createNode({ type: "rectangle", styles: { width: 10, height: 10 } }, { parentId: board });
    doc.transact(() => {
      (doc.ynode(other).get("styles") as import("yjs").Map<string>).set("transform", "rotate(12deg)");
      (doc.ynode(skewed).get("styles") as import("yjs").Map<string>).set("transform", "skewX(10deg)");
    });
    expect(doc.migrateTransforms()).toBe(1);
    expect(doc.requireNode(other).transform).toEqual({ rotate: 12 });
    expect(doc.requireNode(other).styles.transform).toBeUndefined();
    // What the fields can't say stays CSS, drawn as before.
    expect(doc.requireNode(skewed).styles.transform).toBe("skewX(10deg)");
    expect(doc.migrateTransforms()).toBe(0);
  });

  it("sets fields relatively, and refuses bad ones", () => {
    const { doc, board } = setup();
    const id = doc.createNode({ type: "rectangle", styles: { width: 10, height: 10 } }, { parentId: board });
    doc.setTransform([id], { rotateY: 30, depth: 10 });
    doc.setTransform([id], { rotateY: 15, depth: -10 }, { relative: true });
    expect(doc.requireNode(id).transform).toEqual({ rotateY: 45 });
    expect(() => doc.setTransform([id], { spin: 3 } as never)).toThrow(/Unknown transform field/);
    expect(() => doc.setTransform([id], { rotateX: "a lot" } as never)).toThrow(/Bad value/);
  });

  it("gives frames a camera, and drops what would flatten a preserved 3D space", () => {
    const { doc, board } = setup();
    doc.updateStyles(board, { perspective: "900px", transformStyle: "preserve-3d", opacity: 0.5, background: "red" });
    const node = doc.requireNode(board);
    expect(node.scene3d).toEqual({ perspective: 900, mode: "preserve" });
    expect(node.styles.perspective).toBeUndefined();
    const style = renderStyle(node);
    expect(style.perspective).toBe("900px");
    expect(style.transformStyle).toBe("preserve-3d");
    expect(style.opacity).toBeUndefined();
    expect(style.background).toBeUndefined();
    // The values stay stored: flattening the frame brings them back.
    doc.setScene3d([board], { mode: null });
    expect(renderStyle(doc.requireNode(board)).opacity).toBe("0.5");
    const rect = doc.createNode({ type: "rectangle", styles: { width: 10, height: 10 } }, { parentId: board });
    expect(() => doc.setScene3d([rect], { perspective: 100 })).toThrow(/only frames/);
  });

  it("stores an instance's transform fields as overrides, field by field", () => {
    const { doc, pageId, board } = setup();
    const main = doc.createNode(
      {
        type: "frame",
        name: "Card",
        component: {},
        styles: { width: 100, height: 100 },
        transform: { rotateY: 20 },
        children: [{ type: "rectangle", name: "Face", styles: { width: 50, height: 50 }, transform: { rotateX: 10 } }],
      },
      { parentId: null, pageId },
    );
    const instance = doc.createNode(
      { type: "frame", instance: { componentId: main, overrides: {} } },
      { parentId: board },
    );
    expect(doc.requireNode(instance).transform).toEqual({ rotateY: 20 });
    const [face] = doc.childIds(instance);
    expect(doc.requireNode(face as string).transform).toEqual({ rotateX: 10 });
    doc.setTransform([face as string], { rotate: 5 });
    expect(doc.requireNode(face as string).transform).toEqual({ rotateX: 10, rotate: 5 });
    // A reset inside an instance undoes the main's value.
    doc.setTransform([face as string], { rotateX: null });
    expect(nodeStyles(doc.requireNode(face as string)).transform).toBe("rotate(5deg)");
    // The instance's own root: a reset undoes its main's tilt.
    doc.setTransform([instance], { rotateY: null, rotate: 15 });
    expect(nodeStyles(doc.requireNode(instance)).transform).toBe("rotate(15deg)");
    // The main changing still reaches the fields the instance left alone.
    doc.setTransform([main], { depth: 8 });
    expect(nodeStyles(doc.requireNode(instance)).transform).toBe("translateZ(8px) rotate(15deg)");
  });

  it("moves legacy transform overrides inside an instance into field overrides", () => {
    const { doc, pageId, board } = setup();
    const main = doc.createNode(
      {
        type: "frame",
        name: "Card",
        component: {},
        styles: { width: 100, height: 100 },
        children: [{ type: "rectangle", name: "Face", styles: { width: 50, height: 50 } }],
      },
      { parentId: null, pageId },
    );
    const [face] = doc.childIds(main) as [string];
    const turned = doc.createNode(
      { type: "frame", instance: { componentId: main, overrides: {} } },
      { parentId: board },
    );
    const cleared = doc.createNode(
      { type: "frame", instance: { componentId: main, overrides: {} } },
      { parentId: board },
    );
    // Written before the fields existed: the main's turn as a string, one instance turning it further, one taking
    // it off.
    doc.transact(() => {
      (doc.ynode(face).get("styles") as import("yjs").Map<string>).set("transform", "rotate(10deg) scaleX(-1)");
      doc.overridesY(turned).set(`${face}|s.transform`, "rotate(30deg)");
      doc.overridesY(cleared).set(`${face}|s.transform`, "");
    });
    doc.migrateTransforms();
    expect(doc.requireNode(face).transform).toEqual({ rotate: 10, flipX: true });
    // Each instance draws what its string said, not the main's fields on top of it.
    expect(nodeStyles(doc.requireNode(`${turned};${face}`)).transform).toBe("rotate(30deg)");
    expect(nodeStyles(doc.requireNode(`${cleared};${face}`)).transform).toBeUndefined();
    expect(doc.overridesY(turned).get(`${face}|s.transform`)).toBeUndefined();
    expect(doc.overridesY(turned).get(`${face}|t.rotate`)).toBe(30);
    expect(doc.overridesY(turned).get(`${face}|t.flipX`)).toBe(false);
    // The main changing still reaches what the string never said.
    doc.setTransform([face], { depth: 6 });
    expect(nodeStyles(doc.requireNode(`${turned};${face}`)).transform).toBe("translateZ(6px) rotate(30deg)");
  });

  it("lifts an instance root's string as its whole transform over its main's", () => {
    const { doc, pageId, board } = setup();
    // The main turns and flips, and has CSS the fields can't say.
    const main = doc.createNode(
      {
        type: "frame",
        name: "Card",
        component: {},
        styles: { width: 100, height: 100, transform: "skewX(5deg)" },
        transform: { rotate: 10, flipX: true },
      },
      { parentId: null, pageId },
    );
    const turned = doc.createNode(
      { type: "frame", instance: { componentId: main, overrides: {} } },
      { parentId: board },
    );
    const flat = doc.createNode({ type: "frame", instance: { componentId: main, overrides: {} } }, { parentId: board });
    doc.transact(() => {
      (doc.ynode(turned).get("styles") as import("yjs").Map<string>).set("transform", "rotate(30deg)");
      (doc.ynode(flat).get("styles") as import("yjs").Map<string>).set("transform", "none");
    });
    doc.migrateTransforms();
    // Neither picks up the main's flip, turn or skew.
    expect(nodeStyles(doc.requireNode(turned)).transform).toBe("rotate(30deg)");
    expect(nodeStyles(doc.requireNode(flat)).transform).toBeUndefined();
  });

  it("lets a legacy string written over the fields win, and never draws both", () => {
    const { doc, board } = setup();
    const id = doc.createNode(
      { type: "rectangle", styles: { width: 10, height: 10 }, transform: { rotate: 10 } },
      { parentId: board },
    );
    // A client from before the fields writes the turn as a string.
    doc.transact(() => (doc.ynode(id).get("styles") as import("yjs").Map<string>).set("transform", "rotate(30deg)"));
    expect(nodeStyles(doc.requireNode(id)).transform).toBe("rotate(10deg)");
    doc.setTransform([id], { depth: 4 });
    expect(doc.requireNode(id).transform).toEqual({ rotate: 30, depth: 4 });
    expect(doc.requireNode(id).styles.transform).toBeUndefined();
  });

  it("copies the fields with the layer", () => {
    const { doc, board } = setup();
    const id = doc.createNode(
      { type: "frame", styles: { width: 10, height: 10 }, transform: { rotateX: 30 }, scene3d: { perspective: 500 } },
      { parentId: board },
    );
    const { ids } = doc.duplicateNodes([id]);
    const copy = doc.requireNode(ids[0] as string);
    expect(copy.transform).toEqual({ rotateX: 30 });
    expect(copy.scene3d).toEqual({ perspective: 500 });
  });
});

describe("mixTransform", () => {
  it("goes field by field", () => {
    expect(mixTransform({ rotateY: 0 }, { rotateY: 180 }, 0.5)).toEqual({ rotateY: 90 });
    expect(mixTransform(undefined, { rotate: 40, depth: 20 }, 0.25)).toEqual({ rotate: 10, depth: 5 });
  });
});
