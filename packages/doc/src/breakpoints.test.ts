import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  breakpointFrames,
  counterpartIds,
  createBreakpoint,
  frameForWidth,
  rangeLabel,
  resetBreakpointOverrides,
  setBreakpointFrom,
  setBreakpointOverrides,
} from "./breakpoints";
import { CanvasDoc, Refusal } from "./doc";

function design() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: { test: true } });
  const pageId = doc.ensurePage();
  const base = doc.createArtboard(pageId, {
    name: "Home",
    styles: { width: 1440, height: "fit-content", left: 0, top: 0, display: "flex", flexDirection: "column" },
  });
  const [title, cards] = doc.writeHtml(
    `<div layer-name="Title" style="font-size: 64px">Quiet tools for loud ideas</div>
     <div layer-name="Cards" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px">
       <div layer-name="A" style="height: 200px"></div><div layer-name="B" style="height: 200px"></div>
     </div>`,
    { parentId: base },
  ) as [string, string];
  return { doc, pageId, base, title, cards };
}

describe("breakpoints", () => {
  it("draw the base's layers live at their own width", () => {
    const { doc, base, title } = design();
    const tablet = createBreakpoint(doc, base, { width: 768 });
    expect(doc.node(tablet)?.name).toBe("Tablet");
    expect(doc.node(tablet)?.styles).toMatchObject({ width: "768px", display: "flex", height: "fit-content" });
    // To the right of the base, top aligned.
    expect(doc.node(tablet)?.styles.left).toBe("1520px");
    const layer = `${tablet};${title}`;
    expect(doc.childIds(tablet)[0]).toBe(layer);
    expect(doc.node(layer)?.source).toMatchObject({ instanceId: tablet, breakpoint: true });
    // Editing the base shows in the breakpoint.
    doc.setText(title, "Loud ideas");
    expect(doc.node(layer)?.text).toBe("Loud ideas");
  });

  it("store overrides as a diff over the base", () => {
    const { doc, base, title, cards } = design();
    const phone = createBreakpoint(doc, base, { width: 390 });
    doc.updateStyles(`${phone};${title}`, { fontSize: 32 });
    doc.updateStyles(`${phone};${cards}`, { gridTemplateColumns: "1fr" });
    doc.setText(`${phone};${title}`, "Loud ideas");
    expect(doc.node(`${phone};${title}`)?.styles.fontSize).toBe("32px");
    expect(doc.node(title)?.styles.fontSize).toBe("64px");
    // The base's later changes still reach properties the breakpoint didn't override.
    doc.updateStyles(title, { color: "#111111", fontSize: 72 });
    expect(doc.node(`${phone};${title}`)?.styles).toMatchObject({ fontSize: "32px", color: "#111111" });
    expect(doc.node(`${phone};${title}`)?.text).toBe("Loud ideas");
    expect(doc.node(`${phone};${cards}`)?.styles.gridTemplateColumns).toBe("1fr");
    // Overriding the frame itself keeps its width its own.
    doc.updateStyles(phone, { padding: 16 });
    expect(doc.node(phone)?.styles).toMatchObject({ padding: "16px", width: "390px" });
    expect(doc.node(base)?.styles.padding).toBeUndefined();
  });

  it("hide layers per breakpoint", () => {
    const { doc, base, cards } = design();
    const phone = createBreakpoint(doc, base, { width: 390 });
    doc.setHidden([`${phone};${cards}`], true);
    expect(doc.node(`${phone};${cards}`)?.hidden).toBe(true);
    expect(doc.node(cards)?.hidden).toBe(false);
  });

  it("inherit the overrides of the wider breakpoints between them and the base", () => {
    const { doc, base, title } = design();
    const tablet = createBreakpoint(doc, base, { width: 768 });
    const phone = createBreakpoint(doc, base, { width: 390 });
    doc.updateStyles(`${tablet};${title}`, { fontSize: 40, color: "red" });
    doc.updateStyles(`${phone};${title}`, { fontSize: 32 });
    expect(doc.node(`${phone};${title}`)?.styles).toMatchObject({ fontSize: "32px", color: "red" });
    expect(doc.node(`${tablet};${title}`)?.styles).toMatchObject({ fontSize: "40px", color: "red" });
    // A breakpoint added in between changes what the narrower one inherits.
    const small = createBreakpoint(doc, base, { width: 600, name: "Small" });
    doc.updateStyles(`${small};${title}`, { color: "blue" });
    expect(doc.node(`${phone};${title}`)?.styles.color).toBe("blue");
    // A mobile-first base: wider breakpoints inherit upwards.
    const wide = createBreakpoint(doc, base, { width: 1920 });
    expect(doc.node(`${wide};${title}`)?.styles.color).toBeUndefined();
  });

  it("cover screen ranges, with media queries that cascade the same way", () => {
    const { doc, base } = design();
    const tablet = createBreakpoint(doc, base, { width: 768 });
    const phone = createBreakpoint(doc, base, { width: 390 });
    const frames = breakpointFrames(doc, phone);
    // Designed at 1440, 768 and 390; the base applies from 1200, the tablet from 768, the phone below that.
    expect(
      frames.map(({ id, width, minWidth, maxWidth, media }) => ({ id, width, minWidth, maxWidth, media })),
    ).toEqual([
      { id: base, width: 1440, minWidth: 1200, maxWidth: null, media: null },
      { id: tablet, width: 768, minWidth: 768, maxWidth: 1199, media: "(width < 1200px)" },
      { id: phone, width: 390, minWidth: 0, maxWidth: 767, media: "(width < 768px)" },
    ]);
    expect(frames.map(rangeLabel)).toEqual(["1200 and up", "768 to 1199", "Up to 767"]);
    expect(frameForWidth(frames, 1920)?.id).toBe(base);
    // A 1300 px laptop gets the desktop layout, not the tablet one.
    expect(frameForWidth(frames, 1300)?.id).toBe(base);
    expect(frameForWidth(frames, 1024)?.id).toBe(tablet);
    expect(frameForWidth(frames, 320)?.id).toBe(phone);
    // The base keeps its range when its width changes later.
    doc.updateStyles(base, { width: 1000 });
    expect(breakpointFrames(doc, base)[0]?.minWidth).toBe(1200);
  });

  it("separate a range from the design width, and inherit by range", () => {
    const { doc, base, title } = design();
    const tablet = createBreakpoint(doc, base, { width: 820, from: 900, name: "Tablet" });
    const phone = createBreakpoint(doc, base, { width: 390 });
    setBreakpointFrom(doc, base, 1280);
    expect(breakpointFrames(doc, base).map((frame) => [frame.from, frame.media])).toEqual([
      [1280, null],
      [900, "(width < 1280px)"],
      [0, "(width < 900px)"],
    ]);
    // Inheritance follows the ranges: the phone takes the tablet's changes.
    doc.updateStyles(`${tablet};${title}`, { color: "red" });
    expect(doc.node(`${phone};${title}`)?.styles.color).toBe("red");
    expect(() => setBreakpointFrom(doc, phone, 900)).toThrow(/already starts at 900/);
    expect(() => createBreakpoint(doc, base, { width: 600, from: 1280 })).toThrow(/already starts/);
  });

  it("migrate frames made before ranges: a breakpoint starts at its width, the base at 1200 or less", () => {
    const { doc, base } = design();
    const tablet = createBreakpoint(doc, base, { width: 768 });
    // As stored before ranges existed: nothing on either frame.
    doc.transact(() => {
      doc.ynode(base).delete("breakpointFrom");
      doc.ynode(tablet).delete("breakpointFrom");
    });
    expect(breakpointFrames(doc, base).map((frame) => frame.from)).toEqual([1200, 768]);
    doc.updateStyles(base, { width: 1024 });
    expect(breakpointFrames(doc, base)[0]?.from).toBe(1024);
  });

  it("refuse structural changes inside them, and two frames of one width", () => {
    const { doc, base, title } = design();
    const tablet = createBreakpoint(doc, base, { width: 768 });
    expect(() => doc.deleteNodes([`${tablet};${title}`])).toThrow(Refusal);
    expect(() => doc.writeHtml("<div>New</div>", { parentId: tablet })).toThrow(/base design/);
    expect(() => createBreakpoint(doc, tablet, { width: 768 })).toThrow(/already/);
    expect(() => createBreakpoint(doc, title, { width: 600 })).toThrow(/page design/);
  });

  it("reset overrides one field or one layer at a time", () => {
    const { doc, base, title } = design();
    const phone = createBreakpoint(doc, base, { width: 390 });
    setBreakpointOverrides(doc, phone, [
      { layer: title, styles: { fontSize: 30, color: "red" }, text: "Hi", hidden: false },
      { layer: "", styles: { padding: 12 } },
    ]);
    resetBreakpointOverrides(doc, `${phone};${title}`, ["styles.fontSize"]);
    expect(doc.node(`${phone};${title}`)?.styles).toMatchObject({ fontSize: "64px", color: "red" });
    setBreakpointOverrides(doc, phone, [{ layer: title, styles: { color: null }, text: null }]);
    expect(doc.node(`${phone};${title}`)?.styles.color).toBeUndefined();
    expect(doc.node(`${phone};${title}`)?.text).toBe("Quiet tools for loud ideas");
    resetBreakpointOverrides(doc, phone);
    expect(doc.node(phone)?.styles.padding).toBeUndefined();
    expect(doc.rawNode(phone)?.breakpoint?.overrides).toEqual({});
    expect(doc.node(phone)?.styles.width).toBe("390px");
  });

  it("find the same layer in the other frames", () => {
    const { doc, base, title } = design();
    const tablet = createBreakpoint(doc, base, { width: 768 });
    const phone = createBreakpoint(doc, base, { width: 390 });
    expect(counterpartIds(doc, title).sort()).toEqual([`${phone};${title}`, `${tablet};${title}`].sort());
    expect(counterpartIds(doc, `${phone};${title}`).sort()).toEqual([title, `${tablet};${title}`].sort());
    expect(counterpartIds(doc, tablet).sort()).toEqual([base, phone].sort());
  });

  it("copy as breakpoints, and detach into plain frames when the base goes", () => {
    const { doc, base, title } = design();
    const phone = createBreakpoint(doc, base, { width: 390 });
    doc.setText(`${phone};${title}`, "Short");
    const { ids } = doc.duplicateNodes([phone]);
    const copy = ids[0] as string;
    expect(doc.rawNode(copy)?.breakpoint?.baseId).toBe(base);
    expect(doc.node(`${copy};${title}`)?.text).toBe("Short");
    doc.deleteNodes([base]);
    expect(doc.node(phone)?.breakpoint).toBeUndefined();
    const [plainTitle] = doc.childIds(phone);
    expect(doc.node(plainTitle as string)?.text).toBe("Short");
    expect(doc.node(phone)?.styles.width).toBe("390px");
  });

  it("undo and sync like any other edit", () => {
    const { doc, base, title } = design();
    const undo = new Y.UndoManager([doc.nodesMap], { trackedOrigins: new Set([doc.origin]) });
    const phone = createBreakpoint(doc, base, { width: 390 });
    undo.stopCapturing();
    doc.updateStyles(`${phone};${title}`, { fontSize: 20 });
    // A second client sees the breakpoint and its override.
    const other = new CanvasDoc(new Y.Doc());
    Y.applyUpdate(other.ydoc, Y.encodeStateAsUpdate(doc.ydoc));
    expect(other.node(`${phone};${title}`)?.styles.fontSize).toBe("20px");
    undo.undo();
    expect(doc.node(`${phone};${title}`)?.styles.fontSize).toBe("64px");
    undo.undo();
    expect(doc.has(phone)).toBe(false);
  });
});
