import type { NodeData } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { PageFontIndex } from "./font-index";

const node = (patch: Partial<NodeData> = {}): NodeData => ({
  id: "text",
  type: "text",
  name: "Text",
  pageId: "page",
  parentId: null,
  index: "a0",
  locked: false,
  hidden: false,
  styles: { fontFamily: "Inter, sans-serif" },
  ...patch,
});

describe("page font index", () => {
  it("preserves the subscription snapshot across unrelated edits and shared family changes", () => {
    const index = new PageFontIndex();
    const first = node();
    const second = node({ id: "other" });
    index.replace(undefined, first);
    const snapshot = index.families("page");
    index.replace(undefined, second);
    index.replace(first, node({ styles: { ...first.styles, left: "20px" } }));
    index.replace(second, undefined);
    expect(index.families("page")).toBe(snapshot);
    expect(snapshot).toEqual(["Inter"]);
  });

  it("tracks run-only fonts, font changes, page moves and deletion", () => {
    const index = new PageFontIndex();
    const first = node({ runs: [{ text: "Hello", styles: { fontFamily: "'Lora', serif" } }] });
    index.replace(undefined, first);
    expect(index.families("page")).toEqual(["Inter", "Lora"]);
    const moved = { ...first, pageId: "other", styles: { fontFamily: "Geist" } };
    index.replace(first, moved);
    expect(index.families("page")).toEqual([]);
    expect(index.families("other")).toEqual(["Geist", "Lora"]);
    index.replace(moved, undefined);
    expect(index.families("other")).toEqual([]);
  });

  it("keeps other pages stable and clears removed fonts when rebuilt", () => {
    const index = new PageFontIndex();
    index.replace(undefined, node());
    const snapshot = index.families("page");
    index.replace(undefined, node({ pageId: "other", styles: { fontFamily: "Lora" } }));
    expect(index.families("page")).toBe(snapshot);
    index.clear();
    expect(index.families("page")).toEqual([]);
    expect(index.families("other")).toEqual([]);
  });
});
