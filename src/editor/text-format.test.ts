import { CanvasDoc } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { backspaceEndsList, linkUnderlines } from "./text-format";

describe("linkUnderlines", () => {
  it("finds the underlined linked words a link's removal takes the line off", () => {
    const doc = new CanvasDoc();
    const board = doc.createArtboard(doc.ensurePage());
    const id = doc.createNode(
      {
        type: "text",
        runs: [
          { text: "Read " },
          { text: "the guide", styles: { textDecorationLine: "underline" }, link: { href: "/guide" } },
          { text: " and " },
          { text: "this", styles: { textDecorationLine: "underline" } },
        ],
      },
      { parentId: board },
    );
    const node = doc.node(id);
    if (!node) throw new Error("no node");
    expect(linkUnderlines(node, 0, 22)).toEqual([{ start: 5, end: 14 }]);
    expect(linkUnderlines(node, 8, 22)).toEqual([{ start: 8, end: 14 }]);
    // A layer underlined all over keeps its line.
    doc.updateStyles(id, { textDecorationLine: "underline" });
    expect(linkUnderlines(doc.node(id) as NonNullable<typeof node>, 0, 22)).toEqual([]);
  });
});

describe("backspaceEndsList", () => {
  const runs = [
    { text: "Alpha" },
    { text: "\n", block: { list: "bullet" as const } },
    { text: "Beta" },
    { text: "", block: { list: "bullet" as const } },
  ];

  it("takes the list off when the caret is at the start of a list item", () => {
    expect(backspaceEndsList(runs, { start: 6, end: 6 })).toBe(true);
    expect(backspaceEndsList(runs, { start: 0, end: 0 })).toBe(true);
  });

  it("deletes as usual inside an item, over a selection, or before a plain paragraph", () => {
    expect(backspaceEndsList(runs, { start: 7, end: 7 })).toBe(false);
    expect(backspaceEndsList(runs, { start: 6, end: 8 })).toBe(false);
    expect(backspaceEndsList([{ text: "One\nTwo" }], { start: 4, end: 4 })).toBe(false);
    expect(backspaceEndsList(runs, null)).toBe(false);
  });
});
