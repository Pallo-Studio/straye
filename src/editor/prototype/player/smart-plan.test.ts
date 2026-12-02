import { describe, expect, it } from "vitest";
import { type Layers, planSmartAnimate } from "./smart-plan";

const layer = (x: number, y: number, width: number, height: number, style: Record<string, string> = {}) => ({
  rect: { x, y, width, height },
  style: { opacity: "1", backgroundColor: "rgb(0, 0, 0)", ...style },
});

const layers = (entries: [string, ReturnType<typeof layer>][]): Layers => new Map(entries);

describe("planSmartAnimate", () => {
  it("scales a growing card from its old box, and leaves the text inside it to the scale", () => {
    const before = layers([
      ["", layer(0, 0, 1440, 900)],
      ["Card", layer(64, 160, 320, 240, { backgroundColor: "rgb(41, 111, 240)" })],
      ["Card/Title", layer(88, 184, 120, 30)],
    ]);
    const after = layers([
      ["", layer(0, 0, 1440, 900)],
      ["Card", layer(64, 120, 1280, 720, { backgroundColor: "rgb(17, 17, 17)" })],
      ["Card/Title", layer(112, 168, 240, 60)],
    ]);
    const steps = planSmartAnimate(before, after, { fixedRoot: true });
    expect(steps).toEqual([
      {
        kind: "tween",
        path: "Card",
        translate: [0, 40],
        scale: [0.25, 1 / 3],
        from: { backgroundColor: "rgb(41, 111, 240)" },
        to: { backgroundColor: "rgb(17, 17, 17)" },
      },
    ]);
  });

  it("keeps a screen's frame still and moves layers relative to their matched parent", () => {
    const before = layers([
      ["", layer(0, 0, 1440, 900)],
      ["Nav", layer(0, 0, 1440, 80)],
      ["Nav/Logo", layer(64, 24, 100, 30)],
    ]);
    const after = layers([
      ["", layer(0, 0, 1440, 2000)],
      ["Nav", layer(0, 40, 1440, 80)],
      ["Nav/Logo", layer(64, 64, 100, 30)],
    ]);
    const steps = planSmartAnimate(before, after, { fixedRoot: true });
    // The logo rides with the nav; only the nav moves. The taller frame doesn't scale.
    expect(steps).toEqual([{ kind: "tween", path: "Nav", translate: [0, -40], scale: null, from: {}, to: {} }]);
  });

  it("tweens a variant's root like any layer", () => {
    const before = layers([["", layer(0, 0, 100, 40)]]);
    const after = layers([["", layer(0, 0, 120, 40)]]);
    expect(planSmartAnimate(before, after)[0]).toMatchObject({ kind: "tween", path: "", scale: [100 / 120, 1] });
  });

  it("fades in new layers, outermost only", () => {
    const before = layers([["", layer(0, 0, 400, 400)]]);
    const after = layers([
      ["", layer(0, 0, 400, 400)],
      ["Badge", layer(10, 10, 40, 20, { opacity: "0.8" })],
      ["Badge/Label", layer(12, 12, 30, 16)],
    ]);
    expect(planSmartAnimate(before, after, { fixedRoot: true })).toEqual([
      { kind: "enter", path: "Badge", opacity: "0.8" },
    ]);
  });

  it("fades out layers that went, inside their parent, in the parent's new coordinates when it scales", () => {
    const before = layers([
      ["", layer(0, 0, 1440, 900)],
      ["Card", layer(64, 160, 320, 240)],
      ["Card/Tag", layer(84, 360, 80, 20)],
      ["Card/Tag/Text", layer(88, 362, 60, 16)],
      ["Banner", layer(0, 800, 1440, 100)],
    ]);
    const after = layers([
      ["", layer(0, 0, 1440, 900)],
      ["Card", layer(64, 120, 640, 480)],
    ]);
    const steps = planSmartAnimate(before, after, { fixedRoot: true });
    const exits = steps.filter((step) => step.kind === "exit");
    expect(exits).toEqual([
      // Card draws at half scale at the start, so the copy's box is doubled inside it.
      {
        kind: "exit",
        path: "Card/Tag",
        parent: "Card",
        box: { x: 40, y: 400, width: 160, height: 40 },
        parentScale: [0.5, 0.5],
        opacity: "1",
      },
      {
        kind: "exit",
        path: "Banner",
        parent: "",
        box: { x: 0, y: 800, width: 1440, height: 100 },
        parentScale: [1, 1],
        opacity: "1",
      },
    ]);
  });
});

describe("planSmartAnimate with 3D transforms", () => {
  it("tweens a card flip's transform fields, with no move or resize", () => {
    const front = "translateZ(0px) rotateX(0deg) rotateY(0deg) rotate(0deg) scale(1, 1)";
    const back = "translateZ(0px) rotateX(0deg) rotateY(180deg) rotate(0deg) scale(1, 1)";
    const before = layers([
      ["", layer(0, 0, 390, 844)],
      ["Card", layer(40, 200, 310, 420, { transform: front })],
    ]);
    const after = layers([
      ["", layer(0, 0, 390, 844)],
      ["Card", layer(40, 200, 310, 420, { transform: back })],
    ]);
    expect(planSmartAnimate(before, after, { fixedRoot: true })).toEqual([
      {
        kind: "tween",
        path: "Card",
        translate: null,
        scale: null,
        from: { transform: front },
        to: { transform: back },
      },
    ]);
  });
});
