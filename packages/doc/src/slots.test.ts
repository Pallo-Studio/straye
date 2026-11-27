import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  combineAsVariants,
  createComponent,
  createInstance,
  resetOverrides,
  setSlot,
  setVariant,
} from "./component-ops";
import { CanvasDoc } from "./doc";
import { docFromSnapshot, toSnapshot } from "./snapshot";

function fresh(ydoc = new Y.Doc()) {
  const doc = new CanvasDoc(ydoc, { origin: "test" });
  return { doc, pageId: doc.ensurePage() };
}

/** A card main with a title and a "Content" slot holding a default text. */
function card(doc: CanvasDoc, pageId: string, name = "Card") {
  const [main] = doc.insertSpecs(
    [
      {
        type: "frame",
        name,
        styles: { left: 0, top: 0, display: "flex", flexDirection: "column", padding: 16 },
        children: [
          { type: "text", name: "Title", text: "Title" },
          {
            type: "frame",
            name: "Content",
            styles: { display: "flex" },
            children: [{ type: "text", text: "Default" }],
          },
        ],
      },
    ],
    { parentId: null, pageId },
  ) as [string];
  createComponent(doc, [main]);
  const [title, slot] = doc.childIds(main) as [string, string];
  setSlot(doc, [slot], { name: "Content" });
  return { main, title, slot };
}

const texts = (doc: CanvasDoc, id: string) =>
  doc
    .subtreeIds(id)
    .map((each) => doc.node(each)?.text)
    .filter(Boolean);

describe("slots", () => {
  it("shows the main's default until an instance puts its own layers in the slot, which it owns", () => {
    const { doc, pageId } = fresh();
    const { main, slot } = card(doc, pageId);
    expect(doc.node(slot)?.slot).toEqual({ name: "Content" });
    const inst = createInstance(doc, main, { parentId: null, pageId });
    const slotVid = `${inst};${slot}`;
    expect(doc.node(slotVid)?.slot).toEqual({ name: "Content" });
    expect(texts(doc, inst)).toEqual(["Title", "Default"]);

    const [mine] = doc.insertSpecs([{ type: "text", text: "Mine" }], { parentId: slotVid }) as [string];
    expect(doc.rawNode(mine)).toMatchObject({ parentId: inst, slotOf: slot });
    expect(doc.node(mine)?.parentId).toBe(slotVid);
    expect(doc.childIds(slotVid)).toEqual([mine]);
    expect(doc.ancestorIds(mine)).toEqual([slotVid, inst]);
    expect(texts(doc, inst)).toEqual(["Title", "Mine"]);
    // Other instances and the main keep the default.
    expect(texts(doc, main)).toEqual(["Title", "Default"]);
    // Inside the slot it is an ordinary layer: styled, more layers added after it, reordered.
    doc.updateStyles(mine, { color: "#f00" });
    const [second] = doc.insertSpecs([{ type: "text", text: "Two" }], { parentId: slotVid }) as [string];
    expect(doc.childIds(slotVid)).toEqual([mine, second]);
    doc.moveNodes([second], { parentId: slotVid, index: 0 });
    expect(doc.childIds(slotVid)).toEqual([second, mine]);
  });

  it("keeps an instance's slot content through edits to the main, even when the slot moves", () => {
    const { doc, pageId } = fresh();
    const { main, slot } = card(doc, pageId);
    const inst = createInstance(doc, main, { parentId: null, pageId });
    const [mine] = doc.insertSpecs([{ type: "text", text: "Mine" }], { parentId: `${inst};${slot}` }) as [string];
    const wrapper = doc.createNode({ type: "frame", name: "Body" }, { parentId: main });
    doc.moveNodes([slot], { parentId: wrapper });
    doc.updateStyles(slot, { gap: 8 });
    expect(doc.node(mine)?.parentId).toBe(`${inst};${slot}`);
    expect(doc.node(`${inst};${slot}`)?.parentId).toBe(`${inst};${wrapper}`);
    expect(texts(doc, inst)).toEqual(["Title", "Mine"]);
  });

  it("moves layers in and out of slots, refusing to put an instance inside itself", () => {
    const { doc, pageId } = fresh();
    const { main, slot } = card(doc, pageId);
    const inst = createInstance(doc, main, { parentId: null, pageId });
    const loose = doc.createNode({ type: "rectangle", styles: { left: 500, top: 0 } }, { parentId: null, pageId });
    doc.moveNodes([loose], { parentId: `${inst};${slot}` });
    expect(doc.rawNode(loose)).toMatchObject({ parentId: inst, slotOf: slot });
    doc.moveNodes([loose], { parentId: null, pageId });
    expect(doc.rawNode(loose)?.slotOf).toBeUndefined();
    expect(doc.childIds(null, pageId)).toContain(loose);
    expect(() => doc.moveNodes([inst], { parentId: `${inst};${slot}` })).toThrow(/inside itself/);
    expect(() => createInstance(doc, main, { parentId: main })).toThrow(/own main/);
  });

  it("refuses frames outside a main, and anywhere inside an instance but a slot", () => {
    const { doc, pageId } = fresh();
    const { main, title } = card(doc, pageId);
    const loose = doc.createNode({ type: "frame" }, { parentId: null, pageId });
    expect(() => setSlot(doc, [loose], {})).toThrow(/inside a main/);
    const inst = createInstance(doc, main, { parentId: null, pageId });
    expect(() => doc.insertSpecs([{ type: "text", text: "x" }], { parentId: `${inst};${title}` })).toThrow(/detach/);
  });

  it("detaches keeping the slot content as the same layers, and duplicates copy it", () => {
    const { doc, pageId } = fresh();
    const { main, slot } = card(doc, pageId);
    const inst = createInstance(doc, main, { parentId: null, pageId });
    const [mine] = doc.insertSpecs([{ type: "text", text: "Mine" }], { parentId: `${inst};${slot}` }) as [string];
    const copy = doc.duplicateNodes([inst]).ids[0] as string;
    expect(texts(doc, copy)).toEqual(["Title", "Mine"]);
    expect(doc.childIds(`${copy};${slot}`)).not.toContain(mine);

    doc.detach(inst);
    expect(doc.node(mine)?.slotOf).toBeUndefined();
    const content = doc.node(doc.node(mine)?.parentId as string);
    expect(content).toMatchObject({ name: "Content", parentId: inst });
    expect(texts(doc, inst)).toEqual(["Title", "Mine"]);
  });

  it("clears slot content on reset, and undo brings it back", () => {
    const { doc, pageId } = fresh();
    const { main, slot } = card(doc, pageId);
    const inst = createInstance(doc, main, { parentId: null, pageId });
    doc.insertSpecs([{ type: "text", text: "Mine" }], { parentId: `${inst};${slot}` });
    const undo = new Y.UndoManager([doc.nodesMap], { trackedOrigins: new Set(["test"]) });
    resetOverrides(doc, `${inst};${slot}`, "slot");
    expect(texts(doc, inst)).toEqual(["Title", "Default"]);
    undo.undo();
    expect(texts(doc, inst)).toEqual(["Title", "Mine"]);
    resetOverrides(doc, inst);
    expect(texts(doc, inst)).toEqual(["Title", "Default"]);
  });

  it("fills a nested instance's slot from its main, and lets the outer instance replace it", () => {
    const { doc, pageId } = fresh();
    const { main: cardMain, slot } = card(doc, pageId);
    const [pageMain] = doc.insertSpecs([{ type: "frame", name: "Page", styles: { left: 0, top: 400 } }], {
      parentId: null,
      pageId,
    }) as [string];
    createComponent(doc, [pageMain]);
    const nested = createInstance(doc, cardMain, { parentId: pageMain });
    doc.insertSpecs([{ type: "text", text: "From the page" }], { parentId: `${nested};${slot}` });
    const inst = createInstance(doc, pageMain, { parentId: null, pageId });
    expect(texts(doc, inst)).toEqual(["Title", "From the page"]);
    const deep = `${inst};${nested};${slot}`;
    const [mine] = doc.insertSpecs([{ type: "text", text: "Outer wins" }], { parentId: deep }) as [string];
    expect(doc.rawNode(mine)).toMatchObject({ parentId: inst, slotOf: `${nested};${slot}` });
    expect(texts(doc, inst)).toEqual(["Title", "Outer wins"]);
  });

  it("carries slot content across a variant switch to the matching slot", () => {
    const { doc, pageId } = fresh();
    const a = card(doc, pageId, "Size=Small");
    const b = card(doc, pageId, "Size=Large");
    combineAsVariants(doc, [a.main, b.main]);
    const inst = createInstance(doc, a.main, { parentId: null, pageId });
    doc.insertSpecs([{ type: "text", text: "Mine" }], { parentId: `${inst};${a.slot}` });
    setVariant(doc, inst, "Size", "Large");
    expect(doc.node(inst)?.instance?.componentId).toBe(b.main);
    expect(texts(doc, inst)).toEqual(["Title", "Mine"]);
  });

  it("syncs and snapshots slot content like any layer", () => {
    const one = fresh();
    const { main, slot } = card(one.doc, one.pageId);
    const inst = createInstance(one.doc, main, { parentId: null, pageId: one.pageId });
    const twoY = new Y.Doc();
    Y.applyUpdate(twoY, Y.encodeStateAsUpdate(one.doc.ydoc));
    const two = new CanvasDoc(twoY, { origin: "two" });
    two.insertSpecs([{ type: "text", text: "From two" }], { parentId: `${inst};${slot}` });
    one.doc.setText(one.doc.childIds(main)[0] as string, "Renamed by one");
    Y.applyUpdate(one.doc.ydoc, Y.encodeStateAsUpdate(twoY));
    Y.applyUpdate(twoY, Y.encodeStateAsUpdate(one.doc.ydoc));
    for (const doc of [one.doc, two]) expect(texts(doc, inst)).toEqual(["Renamed by one", "From two"]);
    const restored = new CanvasDoc(docFromSnapshot(JSON.parse(JSON.stringify(toSnapshot(one.doc)))));
    expect(texts(restored, inst)).toEqual(["Renamed by one", "From two"]);
    expect(restored.node(slot)?.slot).toEqual({ name: "Content" });
  });
});
