import { compileSchema, parseSchema } from "kiwi-schema";
import { describe, expect, it } from "vitest";
import { figmaToSpecs } from "./convert";
import schemaText from "./fig.kiwi?raw";
import type { FigmaMessage } from "./types";

// Figma's grid auto layout (stackMode GRID) through the real schema: encoded with fig.kiwi and decoded again, so the
// field names and enum values are the ones Figma's clipboard carries, then converted to CSS grid.

// biome-ignore lint/suspicious/noExplicitAny: specs are read loosely, field by field.
type Loose = any;

const codec = compileSchema(parseSchema(schemaText)) as unknown as {
  encodeMessage(message: unknown): Uint8Array;
  decodeMessage(bytes: Uint8Array): FigmaMessage;
};
const guid = (localID: number) => ({ sessionID: 1, localID });
const at = (parent: number, position: string) => ({ guid: guid(parent), position });
const identity = (x = 0, y = 0) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });
const flex = (value: number) => ({ minSizing: { type: "FLEX", value }, maxSizing: { type: "FLEX", value } });
const fixed = (value: number) => ({ minSizing: { type: "FIXED", value }, maxSizing: { type: "FIXED", value } });

function message(): FigmaMessage {
  const cell = (id: number, name: string, column: number, row: number, extra: Record<string, unknown> = {}) => ({
    guid: guid(id),
    parentIndex: at(10, String.fromCharCode(64 + id)),
    type: "FRAME",
    name,
    visible: true,
    size: { x: 100, y: 80 },
    transform: identity(),
    gridColumnAnchor: guid(column),
    gridRowAnchor: guid(row),
    ...extra,
  });
  return codec.decodeMessage(
    codec.encodeMessage({
      type: "NODE_CHANGES",
      nodeChanges: [
        { guid: guid(0), type: "DOCUMENT", name: "Document" },
        { guid: guid(1), parentIndex: at(0, "!"), type: "CANVAS", name: "Page 1" },
        {
          guid: guid(10),
          parentIndex: at(1, "!"),
          type: "FRAME",
          name: "Work grid",
          visible: true,
          size: { x: 664, y: 400 },
          transform: identity(40, 40),
          stackMode: "GRID",
          stackPadding: 24,
          gridColumnGap: 16,
          gridRowGap: 12,
          // Positions out of order on purpose: tracks follow their position, not the list.
          gridColumns: {
            entries: [
              { id: guid(102), position: "c" },
              { id: guid(100), position: "a" },
              { id: guid(101), position: "b" },
            ],
          },
          gridRows: {
            entries: [
              { id: guid(200), position: "a" },
              { id: guid(201), position: "b" },
            ],
          },
          gridColumnsSizing: {
            entries: [
              { id: guid(100), trackSize: fixed(200) },
              { id: guid(101), trackSize: flex(1) },
              { id: guid(102), trackSize: flex(1) },
            ],
          },
          gridRowsSizing: {
            entries: [
              { id: guid(200), trackSize: { minSizing: { type: "HUG" }, maxSizing: { type: "HUG" } } },
              {
                id: guid(201),
                trackSize: { minSizing: { type: "FIXED", value: 120 }, maxSizing: { type: "FLEX", value: 1 } },
              },
            ],
          },
        },
        cell(11, "Feature", 100, 200, { gridColumnSpan: 2, gridChildVerticalAlign: "CENTER" }),
        cell(12, "Side", 102, 200, { gridRowSpan: 2, gridChildHorizontalAlign: "MAX" }),
        cell(13, "Footer", 100, 201),
      ],
    }),
  );
}

describe("Figma grid auto layout", () => {
  it("decodes the grid fields Figma's schema carries", () => {
    const decoded = message();
    const frame = decoded.nodeChanges?.find((node) => node.name === "Work grid");
    expect(frame?.stackMode).toBe("GRID");
    expect(frame?.gridColumnsSizing?.entries?.[0]?.trackSize?.minSizing?.type).toBe("FIXED");
  });

  it("pastes as a CSS grid with its tracks, gaps and padding, and children in their cells", () => {
    const { specs } = figmaToSpecs(message(), []);
    const frame = specs[0] as Loose;
    expect(frame.styles).toMatchObject({
      display: "grid",
      gridTemplateColumns: "200px 1fr 1fr",
      gridTemplateRows: "auto minmax(120px, 1fr)",
      columnGap: 16,
      rowGap: 12,
      paddingTop: 24,
      paddingLeft: 24,
    });
    const [feature, side, footer] = frame.children as Loose[];
    expect(feature.styles).toMatchObject({ gridColumn: "1 / span 2", gridRow: "1", alignSelf: "center" });
    expect(feature.styles.position).toBeUndefined();
    expect(side.styles).toMatchObject({ gridColumn: "3", gridRow: "1 / span 2", justifySelf: "end" });
    expect(footer.styles).toMatchObject({ gridColumn: "1", gridRow: "2" });
  });
});
