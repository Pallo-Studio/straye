import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createComponent, createInstance } from "./component-ops";
import { CanvasDoc } from "./doc";
import { toHtml, toJsx } from "./export";
import { htmlToRuns } from "./html";
import {
  listMarkers,
  mergeRuns,
  retextRuns,
  runsText,
  type TextRun,
  textLines,
  yTextFrom,
  yTextRuns,
} from "./rich-text";
import { docFromSnapshot, toSnapshot } from "./snapshot";

// Soft breaks (Shift Enter) inside a list item, and plain words over formatted text (retextRuns): an instance's text
// override and set_text_content keep the main's lists and formatting.

function setup() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "me" });
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId);
  return { doc, board };
}

const bold = { fontWeight: "700" };

// "Address" is one list item over two lines; "Phone" is the next item.
const contact = mergeRuns([
  { text: "Address", styles: bold },
  { text: "\n", soft: true },
  { text: "12 Harbour Road" },
  { text: "\n", block: { list: "bullet" } },
  { text: "Phone" },
  { text: "", block: { list: "bullet" } },
]);

describe("soft breaks", () => {
  it("keeps a soft break inside its paragraph, so the item has one marker over two lines", () => {
    const lines = textLines(contact);
    expect(lines.map((line) => runsText(line.runs))).toEqual(["Address\n12 Harbour Road", "Phone"]);
    expect(listMarkers(lines)).toEqual(["•", "•"]);
    expect(lines[0]?.end).toBe("Address\n12 Harbour Road".length);
  });

  it("round-trips through a Y.Text, the doc and a snapshot", () => {
    const text = yTextFrom(contact);
    new Y.Doc().getMap("test").set("text", text);
    expect(yTextRuns(text, { list: "bullet" })).toEqual(contact);
    const { doc, board } = setup();
    const id = doc.createNode({ type: "text", runs: contact }, { parentId: board });
    expect(doc.node(id)?.runs).toEqual(contact);
    expect(new CanvasDoc(docFromSnapshot(toSnapshot(doc))).node(id)?.runs).toEqual(contact);
    // Typing a soft break into the second item as the editor does (Shift Enter).
    const at = (doc.node(id)?.text ?? "").length;
    doc.editText(id, at, at, [{ text: "\n", soft: true }, { text: "Evenings" }]);
    expect(textLines(doc.node(id)?.runs ?? []).map((line) => runsText(line.runs))).toEqual([
      "Address\n12 Harbour Road",
      "Phone\nEvenings",
    ]);
    // Bullets set over the whole text keep each item whole.
    doc.setTextBlocks(id, 0, 100, () => ({ list: "ordered" }));
    expect(listMarkers(textLines(doc.node(id)?.runs ?? []))).toEqual(["1.", "2."]);
  });

  it("writes a soft break as a <br> inside its list item, and reads that back", () => {
    const { doc, board } = setup();
    const id = doc.createNode({ type: "text", runs: contact }, { parentId: board });
    const html = toHtml(doc, [id]);
    expect(html).toMatch(/<li><span style="font-weight: 700">Address<\/span><br>12 Harbour Road<\/li><li>Phone<\/li>/);
    expect(toJsx(doc, [id])).toContain("Address</span><br />12 Harbour Road</li>");
    const back = htmlToRuns("<ul><li><b>Address</b><br>12 Harbour Road</li><li>Phone</li></ul>");
    expect(textLines(back).map((line) => runsText(line.runs))).toEqual(["Address\n12 Harbour Road", "Phone"]);
  });
});

describe("plain words over formatted text", () => {
  const list = mergeRuns([
    { text: "Plans", styles: bold },
    { text: "\n" },
    { text: "Starter" },
    { text: "\n", block: { list: "bullet" } },
    { text: "Studio" },
    { text: "", block: { list: "bullet" } },
  ]);
  const blocks = (runs: TextRun[]) => textLines(runs).map((line) => line.block?.list ?? null);

  it("keeps each line's list format and the styles of the line it replaces", () => {
    const next = retextRuns(list, "Pricing\nSolo\nTeam");
    expect(runsText(next)).toBe("Pricing\nSolo\nTeam");
    expect(blocks(next)).toEqual([null, "bullet", "bullet"]);
    expect(next[0]).toEqual({ text: "Pricing", styles: bold });
  });

  it("makes lines added to a list list items, and drops removed ones", () => {
    expect(blocks(retextRuns(list, "Plans\nStarter\nStudio\nAgency"))).toEqual([null, "bullet", "bullet", "bullet"]);
    expect(blocks(retextRuns(list, "Our plans\nPlans\nStarter\nStudio"))).toEqual([null, null, "bullet", "bullet"]);
    expect(blocks(retextRuns(list, "Plans\nEverything"))).toEqual([null, "bullet"]);
  });

  it("keeps a link that covered a whole line, and the first run's styles for a one line text", () => {
    const linked = [{ text: "Read the guide", link: { href: "/guide" } }];
    expect(retextRuns(linked, "Read the manual")).toEqual([{ text: "Read the manual", link: { href: "/guide" } }]);
    expect(retextRuns([{ text: "Hi", styles: bold }, { text: "!" }], "Hello")).toEqual([
      { text: "Hello", styles: bold },
    ]);
  });

  it("keeps the main's lists under an instance's plain text override", () => {
    const { doc, board } = setup();
    const card = doc.createNode(
      { type: "frame", name: "Card", children: [{ type: "text", name: "Features", runs: list }] },
      { parentId: board },
    );
    const main = createComponent(doc, [card]);
    const instance = createInstance(doc, main, { parentId: board });
    const [label] = doc.childIds(instance) as [string];
    doc.setText(label, "Included\nHosting\nForms");
    const runs = doc.node(label)?.runs ?? [];
    expect(runsText(runs)).toBe("Included\nHosting\nForms");
    expect(blocks(runs)).toEqual([null, "bullet", "bullet"]);
    expect(runs[0]?.styles).toEqual(bold);
  });
});
