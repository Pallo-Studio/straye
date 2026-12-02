import { CanvasDoc, nodeStyles } from "@straye/doc";
import { compileSchema, parseSchema } from "kiwi-schema";
import { describe, expect, it } from "vitest";
import { figmaToSpecs } from "./convert";
import schemaText from "./fig.kiwi?raw";
import type { FigmaMessage } from "./types";

// Figma's 3D transforms (Transform3d on layers, Scene3d on frames) through the real schema: encoded with fig.kiwi and
// decoded again, so the field names and enum values are the ones Figma's clipboard carries, then mapped to the
// transform and scene3d fields.

// biome-ignore lint/suspicious/noExplicitAny: specs are read loosely, field by field.
type Loose = any;

const codec = compileSchema(parseSchema(schemaText)) as unknown as {
  encodeMessage(message: unknown): Uint8Array;
  decodeMessage(bytes: Uint8Array): FigmaMessage;
};
const guid = (localID: number) => ({ sessionID: 1, localID });
const at = (parent: number, position: string) => ({ guid: guid(parent), position });
const identity = (x = 0, y = 0) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });

/** Turned by `angle` degrees and flipped vertically, as Figma stores a mirrored layer. */
function flippedTurn(angle: number, x = 0, y = 0) {
  const r = (angle * Math.PI) / 180;
  return { m00: Math.cos(r), m01: Math.sin(r), m02: x, m10: Math.sin(r), m11: -Math.cos(r), m12: y };
}

function convert(layers: Record<string, unknown>[], frame: Record<string, unknown> = {}) {
  const message = codec.decodeMessage(
    codec.encodeMessage({
      type: "NODE_CHANGES",
      nodeChanges: [
        { guid: guid(0), type: "DOCUMENT", name: "Document" },
        { guid: guid(1), parentIndex: at(0, "!"), type: "CANVAS", name: "Page 1" },
        {
          guid: guid(10),
          parentIndex: at(1, "!"),
          type: "FRAME",
          name: "Stage",
          visible: true,
          size: { x: 400, y: 300 },
          transform: identity(),
          ...frame,
        },
        ...layers.map((layer, i) => ({
          guid: guid(20 + i),
          parentIndex: at(10, String.fromCharCode(65 + i)),
          type: "RECTANGLE",
          visible: true,
          size: { x: 100, y: 60 },
          transform: identity(20, 20),
          ...layer,
        })),
      ],
    }),
  );
  return figmaToSpecs(message, []).specs;
}

const layer = (specs: Loose[], name: string): Loose => specs[0].children.find((child: Loose) => child.name === name);

describe("Figma 3D paste", () => {
  it("maps a fixed order Transform3d and backfaceHidden to the transform fields", () => {
    const specs = convert([
      {
        name: "Card",
        transform3d: {
          type: "FIXED_ORDER",
          value: { fixedOrderTransform3d: { translateZ: 40, rotateX: 20, rotateY: 30 } },
          backfaceHidden: true,
        },
      },
    ]);
    const card = layer(specs, "Card");
    expect(card.transform).toEqual({ depth: 40, rotateX: 20, rotateY: 30, backface: "hidden" });
    expect(card.styles.transform).toBeUndefined();
  });

  it("reads a function list, keeping a layer's own perspective and what the fields can't say as raw CSS", () => {
    const specs = convert([
      {
        name: "Tilted",
        transform3d: {
          type: "FREEFORM",
          value: {
            transformFunctions: [
              { type: "PERSPECTIVE", value: { perspective: 800 } },
              { type: "TRANSLATE_Z", value: { translateValue: 12 } },
              { type: "ROTATE_Y", value: { rotateAngle: 45 } },
            ],
          },
        },
      },
      {
        name: "Matrix",
        transform3d: {
          type: "FREEFORM",
          value: {
            transformFunctions: [
              {
                type: "MATRIX_3D",
                value: {
                  matrix3d: {
                    m00: 1,
                    m01: 0,
                    m02: 0,
                    m03: 0,
                    m10: 0,
                    m11: 1,
                    m12: 0,
                    m13: 0,
                    m20: 0,
                    m21: 0,
                    m22: 1,
                    m23: 5,
                    m30: 0,
                    m31: 0,
                    m32: -0.002,
                    m33: 1,
                  },
                },
              },
            ],
          },
        },
      },
    ]);
    const tilted = layer(specs, "Tilted");
    expect(tilted.transform).toEqual({ depth: 12, rotateY: 45 });
    expect(tilted.styles.transform).toBe("perspective(800px)");
    const matrix = layer(specs, "Matrix");
    expect(matrix.transform).toBeUndefined();
    // Column by column, as CSS lists it.
    expect(matrix.styles.transform).toBe("matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -0.002, 0, 0, 5, 1)");
  });

  it("maps a frame's Scene3d to its camera", () => {
    const specs = convert([{ name: "Face" }], {
      scene3d: {
        perspective: 1200,
        perspectiveOrigin: { x: { value: 50, units: "PERCENT" }, y: { value: 0, units: "PIXELS" } },
        preserve3d: true,
      },
    });
    expect(specs[0]?.scene3d).toEqual({ perspective: 1200, perspectiveOrigin: [0.5, 0], mode: "preserve" });
    expect(layer(specs, "Face").scene3d).toBeUndefined();
  });

  it("keeps a flip with 3D, as fields when they can say it and as raw CSS when they can't", () => {
    const specs = convert([
      {
        name: "Flipped",
        transform: flippedTurn(0, 20, 20),
        transform3d: { type: "FIXED_ORDER", value: { fixedOrderTransform3d: { rotateY: 30 } } },
      },
      {
        name: "Flipped and turned",
        transform: flippedTurn(30, 20, 20),
        transform3d: { type: "FIXED_ORDER", value: { fixedOrderTransform3d: { rotateX: 15 } } },
      },
    ]);
    expect(layer(specs, "Flipped").transform).toEqual({ rotateY: 30, flipY: true });
    // A 2D turn outside a tilt has no place in the fixed order: the whole list stays CSS, flip included.
    const turned = layer(specs, "Flipped and turned");
    expect(turned.transform).toBeUndefined();
    expect(turned.styles.transform).toBe("rotate(30deg) scaleY(-1) rotateX(15deg)");

    // Pasted into a file, both draw what Figma drew, and the fielded one keeps its flip through a turn.
    const doc = new CanvasDoc();
    const pageId = doc.ensurePage();
    const [stage] = doc.insertSpecs(specs, { parentId: null, pageId });
    const [flipped, flippedTurned] = doc.childIds(stage as string) as [string, string];
    expect(nodeStyles(doc.requireNode(flippedTurned)).transform).toBe("rotate(30deg) scaleY(-1) rotateX(15deg)");
    doc.setTransform([flipped], { rotate: 20 });
    expect(doc.requireNode(flipped).transform).toEqual({ rotateY: 30, rotate: 20, flipY: true });
    expect(nodeStyles(doc.requireNode(flipped)).transform).toBe("rotateY(30deg) rotate(20deg) scaleY(-1)");
  });
});
