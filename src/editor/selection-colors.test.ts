import type { NodeData } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { collectColors, colorsIn, recolor, replaceColor, replaceSvgColor } from "./selection-colors";

const node = (id: string, patch: Partial<NodeData>): NodeData => ({
  id,
  type: "frame",
  parentId: null,
  pageId: "p",
  index: "a0",
  name: id,
  styles: {},
  locked: false,
  hidden: false,
  ...patch,
});

describe("selection colours", () => {
  it("reads every way a colour is written as one colour", () => {
    expect(colorsIn("0 4px 12px rgb(255 0 0 / 0.5), 0 0 0 1px #F00").map((c) => c.key)).toEqual([
      "rgb(255 0 0 / 0.5)",
      "#FF0000",
    ]);
    expect(colorsIn("linear-gradient(180deg, red 0%, var(--color-accent) 100%)").map((c) => c.key)).toEqual([
      "#FF0000",
      "var(--color-accent)",
    ]);
  });

  it("counts the layers using each colour, across styles, text and SVG paints", () => {
    const colors = collectColors([
      node("a", { styles: { backgroundColor: "#FF0000", borderColor: "#000" } }),
      node("b", { type: "text", styles: {} }),
      node("c", { type: "svg", styles: {}, svg: '<svg><path d="M0 0" fill="#ff0000" stroke="none"/></svg>' }),
      node("d", { styles: { fontFamily: "Red Hat Display", color: "var(--color-text)" } }),
    ]);
    expect(colors).toEqual([
      { key: "#FF0000", count: 2, ids: ["a", "c"] },
      { key: "#000000", count: 2, ids: ["a", "b"] },
      { key: "var(--color-text)", count: 1, ids: ["d"] },
    ]);
  });

  it("changes one colour everywhere it is written, and binds tokens", () => {
    expect(replaceColor("0 1px 2px #F00, inset 0 0 0 1px red", "#FF0000", "var(--color-danger)")).toBe(
      "0 1px 2px var(--color-danger), inset 0 0 0 1px var(--color-danger)",
    );
    expect(replaceSvgColor('<path fill="#F00" stroke="#000"/>', "#FF0000", "#00FF00")).toBe(
      '<path fill="#00FF00" stroke="#000"/>',
    );
    const text = node("t", { type: "text", styles: {} });
    expect(recolor(text, "#000000", "#123456")).toEqual({ styles: { color: "#123456" } });
    expect(recolor(text, "#FF0000", "#123456")).toBeNull();
  });

  it("counts and changes the colours of words in formatted text", () => {
    const rich = node("r", {
      type: "text",
      styles: { color: "#444444" },
      runs: [
        { text: "We build " },
        { text: "fast", styles: { color: "var(--color-accent)" } },
        { text: " and ", styles: { backgroundColor: "#FF0000" } },
      ],
    });
    expect(collectColors([rich]).map((color) => color.key)).toEqual(["#444444", "var(--color-accent)", "#FF0000"]);
    expect(recolor(rich, "var(--color-accent)", "#00FF00")).toEqual({
      styles: {},
      runs: [
        { text: "We build " },
        { text: "fast", styles: { color: "#00FF00" } },
        { text: " and ", styles: { backgroundColor: "#FF0000" } },
      ],
    });
    // A new colour for the layer brings its runs back, which the layer's colour would otherwise clear.
    expect(recolor(rich, "#444444", "#111111")?.runs?.[1]).toEqual({
      text: "fast",
      styles: { color: "var(--color-accent)" },
    });
  });
});
