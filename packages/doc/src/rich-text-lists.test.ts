import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createComponent, createInstance } from "./component-ops";
import { CanvasDoc } from "./doc";
import { toHtml, toJsx } from "./export";
import { htmlToRuns, htmlToSpecs } from "./html";
import { renderNodeMarkup } from "./render";
import { linesIn, listMarkers, mergeRuns, setLineBlocks, textLines, typedRuns } from "./rich-text";
import { docFromSnapshot, restoreSnapshot, toSnapshot } from "./snapshot";
import { toTailwindJsx } from "./tailwind";

// Paragraphs and lists inside one text layer (rich-text.ts): a list item's block sits on the "\n" ending it, the
// last paragraph's on an empty end run (stored as "lastBlock").

// Joined as the doc keeps runs: a plain line break merges with the words around it.
const groceries = mergeRuns([
  { text: "Shopping" },
  { text: "\n" },
  { text: "Bread" },
  { text: "\n", block: { list: "bullet" } },
  { text: "Rye", styles: { fontWeight: "700" } },
  { text: "\n", block: { list: "bullet", indent: 1 } },
  { text: "Milk" },
  { text: "", block: { list: "bullet" } },
]);

function setup() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "me" });
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId);
  return { doc, board };
}

describe("lists in the model", () => {
  it("reads paragraphs with their blocks and numbers ordered items per level", () => {
    const lines = textLines(groceries);
    expect(lines.map((line) => [line.runs.map((run) => run.text).join(""), line.block])).toEqual([
      ["Shopping", null],
      ["Bread", { list: "bullet" }],
      ["Rye", { list: "bullet", indent: 1 }],
      ["Milk", { list: "bullet" }],
    ]);
    expect(listMarkers(lines)).toEqual([null, "•", "◦", "•"]);
    const ordered = setLineBlocks(groceries, 0, 100, (block) => (block ? { ...block, list: "ordered" } : null));
    expect(listMarkers(textLines(ordered))).toEqual([null, "1.", "1.", "2."]);
  });

  it("stores the last paragraph's block beside the Y.Text and sets blocks as the smallest change", () => {
    const { doc, board } = setup();
    const id = doc.createNode({ type: "text", runs: groceries }, { parentId: board });
    expect(doc.ynode(id).get("lastBlock")).toEqual({ list: "bullet" });
    expect(doc.node(id)?.runs).toEqual(groceries);
    expect(doc.node(id)?.text).toBe("Shopping\nBread\nRye\nMilk");
    // Number the first two items only; plain paragraphs stay plain.
    doc.setTextBlocks(id, 0, 10, (block) => (block ? { list: "ordered" } : null));
    expect(textLines(doc.node(id)?.runs ?? []).map((line) => line.block)).toEqual([
      null,
      { list: "ordered" },
      { list: "bullet", indent: 1 },
      { list: "bullet" },
    ]);
    doc.setTextBlocks(id, 22, 22, () => null);
    expect(doc.ynode(id).has("lastBlock")).toBe(false);
  });

  it("lists only the paragraphs a selection holds words of", () => {
    const lines = textLines([{ text: "One\nTwo\nThree" }]);
    // A triple click on One selects its line break too, ending where Two starts.
    expect(linesIn(lines, 0, 4)).toEqual([0]);
    expect(linesIn(lines, 0, 5)).toEqual([0, 1]);
    // A caret at the start of a paragraph is in it.
    expect(linesIn(lines, 4, 4)).toEqual([1]);
    const out = setLineBlocks([{ text: "One\nTwo\nThree" }], 0, 4, () => ({ list: "bullet" }));
    expect(textLines(out).map((line) => line.block)).toEqual([{ list: "bullet" }, null, null]);
  });

  it("joining two paragraphs keeps the first one's format, in a layer and in an instance", () => {
    const { doc, board } = setup();
    const bullets = [
      { text: "Alpha" },
      { text: "\n", block: { list: "bullet" as const } },
      { text: "Beta" },
      { text: "\n" },
      { text: "Gamma" },
      { text: "", block: { list: "bullet" as const } },
    ];
    const lines = (id: string) =>
      textLines(doc.node(id)?.runs ?? [{ text: doc.node(id)?.text ?? "" }]).map((line) => [
        line.runs.map((run) => run.text).join(""),
        line.block,
      ]);
    const id = doc.createNode({ type: "text", runs: bullets }, { parentId: board });
    // Backspace at the start of the plain Beta joins it to Alpha, which stays a bullet.
    doc.editText(id, 5, 6, []);
    expect(lines(id)).toEqual([
      ["AlphaBeta", { list: "bullet" }],
      ["Gamma", { list: "bullet" }],
    ]);
    // Deleting all of a paragraph with its break leaves the next one as it was.
    const other = doc.createNode({ type: "text", runs: bullets }, { parentId: board });
    doc.editText(other, 0, 6, []);
    expect(lines(other)).toEqual([
      ["Beta", null],
      ["Gamma", { list: "bullet" }],
    ]);
    const card = doc.createNode(
      { type: "frame", name: "Card", children: [{ type: "text", runs: bullets }] },
      { parentId: board },
    );
    const instance = createInstance(doc, createComponent(doc, [card]), { parentId: board });
    const [label] = doc.childIds(instance) as [string];
    doc.editText(label, 10, 11, []);
    expect(lines(label)).toEqual([
      ["Alpha", { list: "bullet" }],
      ["BetaGamma", null],
    ]);
  });

  it("pastes plain lines into a list item as items of that list", () => {
    const { doc, board } = setup();
    const id = doc.createNode(
      {
        type: "text",
        runs: [
          { text: "Apples" },
          { text: "\n", block: { list: "bullet" } },
          { text: "Pears" },
          { text: "", block: { list: "bullet" } },
        ],
      },
      { parentId: board },
    );
    doc.editText(id, 6, 6, typedRuns("\nBananas\nCherries", {}, { list: "bullet" }));
    expect(
      textLines(doc.node(id)?.runs ?? []).map((line) => [line.runs.map((run) => run.text).join(""), line.block]),
    ).toEqual([
      ["Apples", { list: "bullet" }],
      ["Bananas", { list: "bullet" }],
      ["Cherries", { list: "bullet" }],
      ["Pears", { list: "bullet" }],
    ]);
    expect(typedRuns("a\nb", { styles: { fontWeight: "700" } }, null)).toEqual([
      { text: "a\nb", styles: { fontWeight: "700" } },
    ]);
  });

  it("merges two people listing and typing in one text", () => {
    const { doc, board } = setup();
    const id = doc.createNode({ type: "text", text: "One\nTwo\nThree" }, { parentId: board });
    const other = new CanvasDoc(new Y.Doc());
    Y.applyUpdate(other.ydoc, Y.encodeStateAsUpdate(doc.ydoc));
    doc.setTextBlocks(id, 0, 13, () => ({ list: "bullet" }));
    other.editText(id, 7, 7, [{ text: " and a half" }]);
    Y.applyUpdate(other.ydoc, Y.encodeStateAsUpdate(doc.ydoc));
    Y.applyUpdate(doc.ydoc, Y.encodeStateAsUpdate(other.ydoc));
    expect(doc.node(id)?.text).toBe("One\nTwo and a half\nThree");
    expect(listMarkers(textLines(doc.node(id)?.runs ?? []))).toEqual(["•", "•", "•"]);
    expect(other.node(id)?.runs).toEqual(doc.node(id)?.runs);
  });

  it("keeps lists in instance overrides, copies and snapshots", () => {
    const { doc, board } = setup();
    const card = doc.createNode(
      { type: "frame", name: "Card", children: [{ type: "text", text: "Fast\nCheap" }] },
      { parentId: board },
    );
    const main = createComponent(doc, [card]);
    const instance = createInstance(doc, main, { parentId: board });
    const [label] = doc.childIds(instance) as [string];
    doc.setTextBlocks(label, 0, 10, () => ({ list: "ordered" }));
    expect(listMarkers(textLines(doc.node(label)?.runs ?? []))).toEqual(["1.", "2."]);
    expect(doc.node(doc.childIds(main)[0] as string)?.runs).toBeUndefined();
    const id = doc.createNode({ type: "text", runs: groceries }, { parentId: board });
    const copy = doc.duplicateNodes([id]).ids[0] as string;
    expect(doc.node(copy)?.runs).toEqual(groceries);
    const snapshot = toSnapshot(doc);
    expect(new CanvasDoc(docFromSnapshot(snapshot)).node(id)?.runs).toEqual(groceries);
    doc.setTextBlocks(id, 0, 100, () => null);
    restoreSnapshot(doc, snapshot);
    expect(doc.node(id)?.runs).toEqual(groceries);
  });
});

describe("lists in HTML and code", () => {
  it("reads a list of text, nested lists and paragraphs, as one text; a menu of links stays layers", () => {
    const [list] = htmlToSpecs('<ul style="color: #333"><li>Bread<ul><li><b>Rye</b></li></ul></li><li>Milk</li></ul>');
    expect(list).toMatchObject({ type: "text", text: "Bread\nRye\nMilk", styles: { color: "#333" } });
    expect(list?.runs).toEqual([
      { text: "Bread" },
      { text: "\n", block: { list: "bullet" } },
      { text: "Rye", styles: { fontWeight: "700" } },
      { text: "\n", block: { list: "bullet", indent: 1 } },
      { text: "Milk" },
      { text: "", block: { list: "bullet" } },
    ]);
    const [menu] = htmlToSpecs('<ul><li><a href="/a">A</a></li><li><a href="/b">B</a></li></ul>');
    expect(menu?.type).toBe("frame");
    const runs = htmlToRuns("<p>Intro</p><ol><li>One</li><li>Two</li></ol>");
    expect(textLines(runs).map((line) => line.block?.list ?? null)).toEqual([null, "ordered", "ordered"]);
  });

  it("pastes a Google Docs list with its nesting and emphasis, without the doc's body type", () => {
    const span = (text: string, weight = 400, style = "normal") =>
      `<span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:${weight};font-style:${style};text-decoration:none;white-space:pre-wrap;">${text}</span>`;
    const item = (level: number, content: string) =>
      `<li dir="ltr" style="list-style-type:disc;font-size:11pt;font-family:Arial,sans-serif;color:#000000;" aria-level="${level}"><p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;" role="presentation">${content}</p></li>`;
    const html = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">${item(1, span("First", 700) + span(" item"))}<ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">${item(2, span("Nested", 400, "italic"))}</ul>${item(1, span("Last"))}</ul></b>`;
    expect(htmlToRuns(html)).toEqual([
      { text: "First", styles: { fontWeight: "700" } },
      { text: " item" },
      { text: "\n", block: { list: "bullet" } },
      { text: "Nested", styles: { fontStyle: "italic" } },
      { text: "\n", block: { list: "bullet", indent: 1 } },
      { text: "Last" },
      { text: "", block: { list: "bullet" } },
    ]);
    // Inline words keep their bold and italic and lose the 11pt Arial black every span carries.
    expect(
      htmlToRuns(
        `<b style="font-weight:normal;" id="docs-internal-guid-2">${span("Bold", 700)}${span(" italic", 400, "italic")}</b>`,
      ),
    ).toEqual([
      { text: "Bold", styles: { fontWeight: "700" } },
      { text: " italic", styles: { fontWeight: "400", fontStyle: "italic" } },
    ]);
  });

  it("writes paragraphs and nested lists in HTML, JSX and Tailwind, and pastes its HTML back as one text", () => {
    const { doc, board } = setup();
    const id = doc.createNode(
      { type: "text", name: "Paragraph", runs: groceries, semantics: { tag: "p" } },
      { parentId: board },
    );
    const html = toHtml(doc, [id]);
    expect(html).toContain('<div data-straye-text layer-name="Paragraph"'.replace(" data-straye-text", ""));
    expect(html).toContain("data-straye-text");
    expect(html).not.toContain("<p layer-name");
    expect(html).toContain(
      '<p style="margin: 0">Shopping</p><ul style="margin: 0; padding-left: 1.5em; list-style-type: disc"><li>Bread<ul style="margin: 0; padding-left: 1.5em; list-style-type: circle"><li><span style="font-weight: 700">Rye</span></li></ul></li><li>Milk</li></ul>',
    );
    const [back] = htmlToSpecs(html);
    expect(back?.runs).toEqual(groceries);
    const jsx = toJsx(doc, [id]);
    expect(jsx).toContain('<ul style={{ margin: "0", paddingLeft: "1.5em", listStyleType: "disc" }}><li>Bread<ul');
    const tailwind = toTailwindJsx(doc, [id]);
    expect(tailwind).toContain("<li>Bread<ul");
    expect(tailwind).toContain("<li>Milk</li></ul>");
  });

  it("draws a row per paragraph with its marker as text on the render page", () => {
    const { doc, board } = setup();
    const id = doc.createNode({ type: "text", runs: groceries }, { parentId: board });
    const markup = renderNodeMarkup(doc, id);
    expect(markup.match(/data-line/g)).toHaveLength(4);
    expect(markup).toContain(">•</span>");
    expect(markup).toContain(">◦</span>");
    expect(markup).toContain("padding-left: calc(1.5em * 1)");
  });
});
