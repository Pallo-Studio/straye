import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createBreakpoint } from "./breakpoints";
import { createComponent, createInstance, resetOverrides } from "./component-ops";
import { CanvasDoc } from "./doc";
import { htmlToRuns } from "./html";
import {
  applyRuns,
  formatAt,
  formatRuns,
  linkRange,
  normalizeLink,
  normalizeRuns,
  rangeFormats,
  retextRuns,
  spliceRuns,
  type TextRun,
  yTextFrom,
  yTextRuns,
} from "./rich-text";
import { docFromSnapshot, restoreSnapshot, toSnapshot } from "./snapshot";

const bold = { fontWeight: "700" };
const sample: TextRun[] = [
  { text: "Read the " },
  { text: "guide", styles: bold },
  { text: " or " },
  { text: "more", link: { href: "/more" } },
];

function setup() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "me" });
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId);
  return { doc, pageId, board };
}

describe("runs", () => {
  it("normalizes: drops empty runs and unknown props, joins alike neighbours, refuses unsafe links", () => {
    const runs = normalizeRuns([
      { text: "a", styles: { fontWeight: 700, width: "10px" } },
      { text: "", styles: { color: "red" } },
      { text: "b", styles: { fontWeight: "700" } },
      { text: "c", link: { href: "javascript:alert(1)" } },
      { text: "d", link: { nodeId: "frame1", target: "_blank" } },
    ]);
    expect(runs).toEqual([
      { text: "ab", styles: { fontWeight: "700" } },
      { text: "c" },
      { text: "d", link: { nodeId: "frame1", target: "_blank" } },
    ]);
    // Browsers drop tabs and line breaks inside a URL and control characters before it, so these are javascript: too.
    for (const href of ["java\tscript:alert(1)", "\u0001javascript:alert(1)", "java\nscript:alert(1)", " JaVaScRiPt:x"])
      expect(normalizeLink({ href })).toBeUndefined();
    expect(normalizeLink({ href: "https://example.com/a\tb" })).toEqual({ href: "https://example.com/a\tb" });
    expect(htmlToRuns('<p>click <a href="java&#9;script:alert(1)">here</a></p>').some((run) => run.link)).toBe(false);
    expect(() => normalizeRuns("nope")).toThrow(/list of runs/);
    expect(() => normalizeRuns([{ styles: {} }])).toThrow(/text/);
  });

  it("splices and formats ranges, merging what ends up alike", () => {
    const spliced = spliceRuns(sample, 9, 14, [{ text: "manual", styles: bold }]);
    expect(spliced.map((run) => run.text)).toEqual(["Read the ", "manual", " or ", "more"]);
    const formatted = formatRuns(sample, 0, 9, { styles: { fontWeight: "700" } });
    expect(formatted[0]).toEqual({ text: "Read the guide", styles: bold });
    const unlinked = formatRuns(sample, 18, 22, { link: null });
    expect(unlinked.at(-1)).toEqual({ text: " or more" });
  });

  it("knows what typing continues and which link the caret touches", () => {
    expect(formatAt(sample, 12).styles).toEqual(bold);
    // Typing right after a link isn't more link; inside it is.
    expect(formatAt(sample, 22).link).toBeUndefined();
    expect(formatAt(sample, 20).link).toEqual({ href: "/more" });
    expect(linkRange(sample, 22)).toEqual({ start: 18, end: 22, link: { href: "/more" } });
    expect(rangeFormats(sample, 7, 12)).toEqual([{ styles: {} }, { styles: bold }]);
  });

  it("keeps the first run's style for new plain words, and the runs for the same words", () => {
    expect(retextRuns(sample, "Read the guide or more")).toBe(sample);
    expect(retextRuns([{ text: "Hi", styles: bold }, { text: "!" }], "Hello")).toEqual([
      { text: "Hello", styles: bold },
    ]);
  });
});

describe("Y.Text", () => {
  it("round-trips runs, and applies new runs as the smallest change", () => {
    const ydoc = new Y.Doc();
    const text = yTextFrom(sample);
    ydoc.getMap("m").set("t", text);
    expect(yTextRuns(text)).toEqual(sample);
    let deltas = 0;
    text.observe((event) => {
      deltas += event.delta.length;
    });
    const next = formatRuns(sample, 0, 4, { styles: { fontStyle: "italic" } });
    applyRuns(text, next);
    expect(yTextRuns(text)).toEqual(next);
    // One format op over the first word, nothing deleted or inserted.
    expect(deltas).toBe(1);
    applyRuns(text, spliceRuns(next, 9, 14, [{ text: "manual", styles: bold }]));
    expect(text.toString()).toBe("Read the manual or more");
  });

  it("merges two people typing in one paragraph", () => {
    const left = setup();
    const id = left.doc.createNode({ type: "text", runs: sample }, { parentId: left.board });
    const right = new CanvasDoc(new Y.Doc());
    Y.applyUpdate(right.ydoc, Y.encodeStateAsUpdate(left.doc.ydoc));
    left.doc.editText(id, 0, 0, [{ text: "Please " }]);
    right.editText(id, 22, 22, [{ text: " today", styles: { color: "var(--color-accent)" } }]);
    right.formatText(id, 9, 14, { styles: { fontStyle: "italic" } });
    Y.applyUpdate(right.ydoc, Y.encodeStateAsUpdate(left.doc.ydoc));
    Y.applyUpdate(left.doc.ydoc, Y.encodeStateAsUpdate(right.ydoc));
    const merged = left.doc.node(id);
    expect(merged?.text).toBe("Please Read the guide or more today");
    expect(merged?.runs).toEqual(right.node(id)?.runs);
    expect(merged?.runs?.find((run) => run.text === "guide")?.styles).toEqual({ ...bold, fontStyle: "italic" });
    expect(merged?.runs?.at(-1)).toEqual({ text: " today", styles: { color: "var(--color-accent)" } });
  });

  it("undoes only this person's typing and formatting", () => {
    const { doc, board } = setup();
    const undo = new Y.UndoManager([doc.nodesMap], { trackedOrigins: new Set(["me"]) });
    const id = doc.createNode({ type: "text", text: "Hello world" }, { parentId: board });
    undo.stopCapturing();
    const other = new CanvasDoc(doc.ydoc, { origin: "them" });
    doc.formatText(id, 0, 5, { styles: bold });
    undo.stopCapturing();
    other.editText(id, 11, 11, [{ text: "!" }]);
    undo.undo();
    expect(doc.node(id)).toMatchObject({ text: "Hello world!" });
    expect(doc.node(id)?.runs).toBeUndefined();
  });

  it("turns a plain string from an older file into a Y.Text on first write", () => {
    const { doc, board } = setup();
    const id = doc.createNode({ type: "text", text: "Old" }, { parentId: board });
    doc.ynode(id).set("text", "Old words");
    expect(doc.node(id)?.text).toBe("Old words");
    doc.formatText(id, 0, 3, { styles: bold });
    expect(doc.ynode(id).get("text")).toBeInstanceOf(Y.Text);
    expect(doc.node(id)?.runs).toEqual([{ text: "Old", styles: bold }, { text: " words" }]);
  });
});

describe("text layers", () => {
  it("keeps plain text plain, and setText keeps unchanged words' runs", () => {
    const { doc, board } = setup();
    const plain = doc.createNode({ type: "text", text: "Plain" }, { parentId: board });
    expect(doc.node(plain)).not.toHaveProperty("runs");
    const rich = doc.createNode({ type: "text", runs: sample }, { parentId: board });
    expect(doc.node(rich)).toMatchObject({ text: "Read the guide or more", name: "Read the guide or more" });
    doc.setText(rich, "Read the guide or more");
    expect(doc.node(rich)?.runs).toEqual(sample);
    doc.setText(rich, "Something else");
    expect(doc.node(rich)?.runs).toBeUndefined();
    expect(doc.node(rich)?.text).toBe("Something else");
  });

  it("a style set on the whole layer takes that prop off its runs", () => {
    const { doc, board } = setup();
    const id = doc.createNode(
      { type: "text", runs: [{ text: "a", styles: { color: "red", ...bold } }, { text: "b" }] },
      { parentId: board },
    );
    doc.updateStyles(id, { color: "#111" });
    expect(doc.node(id)?.runs).toEqual([{ text: "a", styles: bold }, { text: "b" }]);
    expect(doc.node(id)?.styles.color).toBe("#111");
  });

  it("copies keep their runs, and token renames reach run colours", () => {
    const { doc, board } = setup();
    doc.createTokens([{ name: "color-accent", type: "color", light: "#f00" }]);
    const id = doc.createNode(
      { type: "text", runs: [{ text: "Go", styles: { color: "var(--color-accent)" } }, { text: " on" }] },
      { parentId: board },
    );
    const copy = doc.duplicateNodes([id]).ids[0] as string;
    expect(doc.node(copy)?.runs).toEqual(doc.node(id)?.runs);
    doc.setTokens([{ name: "color-accent", rename: "color-brand" }]);
    expect(doc.node(id)?.runs?.[0]?.styles?.color).toBe("var(--color-brand)");
  });

  it("instances draw their main's runs, and override text keeping its formatting", () => {
    const { doc, board } = setup();
    const card = doc.createNode(
      { type: "frame", name: "Card", children: [{ type: "text", runs: sample }] },
      { parentId: board },
    );
    const main = createComponent(doc, [card]);
    const instance = createInstance(doc, main, { parentId: board });
    const [label] = doc.childIds(instance) as [string];
    expect(doc.node(label)?.runs).toEqual(sample);
    doc.formatText(label, 0, 4, { styles: { color: "#00f" } });
    expect(doc.node(label)?.runs?.[0]).toEqual({ text: "Read", styles: { color: "#00f" } });
    // The main is untouched.
    expect(doc.node(doc.childIds(main)[0] as string)?.runs).toEqual(sample);
    doc.editText(label, 0, 4, [{ text: "Skim", styles: { color: "#00f" } }]);
    expect(doc.node(label)?.text).toBe("Skim the guide or more");
    // Plain words from a component property keep the first run's style.
    doc.setText(label, "Buy");
    expect(doc.node(label)?.runs).toEqual([{ text: "Buy", styles: { color: "#00f" } }]);
    resetOverrides(doc, label, "text");
    expect(doc.node(label)?.runs).toEqual(sample);
  });

  it("an instance can take its main's formatting off", () => {
    const { doc, board } = setup();
    const card = doc.createNode(
      {
        type: "frame",
        name: "Card",
        children: [{ type: "text", runs: [{ text: "Buy " }, { text: "now", styles: bold, link: { href: "/buy" } }] }],
      },
      { parentId: board },
    );
    const main = createComponent(doc, [card]);
    const instance = createInstance(doc, main, { parentId: board });
    const [label] = doc.childIds(instance) as [string];
    doc.formatText(label, 4, 7, { styles: { fontWeight: null }, link: null });
    expect(doc.node(label)).toMatchObject({ text: "Buy now" });
    expect(doc.node(label)?.runs).toBeUndefined();
    // Still plain after more typing, and the main keeps its formatting.
    doc.editText(label, 7, 7, [{ text: "!" }]);
    expect(doc.node(label)?.runs).toBeUndefined();
    expect(doc.node(doc.childIds(main)[0] as string)?.runs?.[1]?.styles).toEqual(bold);
  });

  it("a phone breakpoint can retype and unformat words a wider breakpoint formatted", () => {
    const { doc, pageId } = setup();
    const base = doc.createNode(
      {
        type: "frame",
        name: "Home",
        styles: { left: 0, top: 0, width: 1440, height: 900 },
        children: [{ type: "text", text: "Ship faster today" }],
      },
      { parentId: null, pageId },
    );
    const tablet = createBreakpoint(doc, base, { width: 768, from: 768 });
    const phone = createBreakpoint(doc, base, { width: 390, from: 0 });
    const [tabletText] = doc.childIds(tablet) as [string];
    const [phoneText] = doc.childIds(phone) as [string];
    doc.formatText(tabletText, 5, 11, { styles: bold });
    expect(doc.node(phoneText)?.runs?.[1]).toEqual({ text: "faster", styles: bold });
    doc.formatText(phoneText, 5, 11, { styles: { fontWeight: null } });
    expect(doc.node(phoneText)?.runs).toBeUndefined();
    doc.editText(phoneText, 0, 17, [{ text: "Ship now" }]);
    expect(doc.node(phoneText)).toMatchObject({ text: "Ship now" });
    expect(doc.node(tabletText)?.runs?.[1]).toEqual({ text: "faster", styles: bold });
    // A tablet that took the base's bold off, and a phone given plain words: the tablet's runs don't hide them.
    const bolded = doc.createNode(
      {
        type: "frame",
        name: "About",
        styles: { left: 2000, top: 0, width: 1440, height: 900 },
        children: [{ type: "text", runs: [{ text: "Ship " }, { text: "faster", styles: bold }] }],
      },
      { parentId: null, pageId },
    );
    const [plainTablet] = doc.childIds(createBreakpoint(doc, bolded, { width: 768, from: 768 })) as [string];
    const [plainPhone] = doc.childIds(createBreakpoint(doc, bolded, { width: 390, from: 0 })) as [string];
    doc.formatText(plainTablet, 5, 11, { styles: { fontWeight: null } });
    doc.setText(plainPhone, "Ship now");
    expect(doc.node(plainPhone)).toMatchObject({ text: "Ship now" });
    expect(doc.node(plainPhone)?.runs).toBeUndefined();
    expect(doc.node(plainTablet)).toMatchObject({ text: "Ship faster" });
  });

  it("snapshots keep runs, and restoring brings them back as an edit", () => {
    const { doc, board } = setup();
    const id = doc.createNode({ type: "text", runs: sample }, { parentId: board });
    const snapshot = toSnapshot(doc);
    expect(new CanvasDoc(docFromSnapshot(snapshot)).node(id)?.runs).toEqual(sample);
    doc.setText(id, "Changed");
    restoreSnapshot(doc, snapshot);
    expect(doc.node(id)?.runs).toEqual(sample);
    expect(doc.ynode(id).get("text")).toBeInstanceOf(Y.Text);
  });
});
