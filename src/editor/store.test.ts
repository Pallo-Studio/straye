import { createComponent, createInstance, setSlot } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { EditorStore } from "./store";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the editor's cache of the doc", () => {
  it("updates page fonts when component text changes, without rescanning after geometry edits", async () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    const ids = store.edit((doc) => {
      const [main] = doc.insertSpecs(
        [{ type: "frame", name: "Card", children: [{ type: "text", text: "Hello", styles: { fontFamily: "Lora" } }] }],
        { parentId: null, pageId },
      );
      createComponent(doc, [main as string]);
      const instance = createInstance(doc, main as string, { parentId: null, pageId });
      return { main: main as string, instance, text: doc.childIds(main as string)[0] as string };
    });
    if (!ids) throw new Error("The edit made nothing.");
    await settle();
    expect(store.fontFamilies(pageId)).toEqual(["Lora"]);
    const fonts = store.fontFamilies(pageId);
    store.edit((doc) => doc.updateStyles(ids.text, { left: 10 }));
    await settle();
    expect(store.fontFamilies(pageId)).toBe(fonts);
    store.edit((doc) => doc.updateStyles(ids.text, { fontFamily: "Geist" }));
    await settle();
    expect(store.fontFamilies(pageId)).toEqual(["Geist"]);
    store.detach();
  });

  it("moves docTick once per doc change, for panels that only read the doc", async () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    await settle();
    const before = store.view.docTick;
    const [id] = store.edit((doc) => doc.insertSpecs([{ type: "frame", name: "A" }], { parentId: null, pageId })) ?? [];
    store.edit((doc) => doc.updateStyles(id as string, { left: 10 }));
    await settle();
    // Two edits in one task still make one change for the panels.
    expect(store.view.docTick).toBe(before + 1);
    store.edit((doc) => doc.updateStyles(id as string, { left: 20 }));
    await settle();
    expect(store.view.docTick).toBe(before + 2);
  });

  it("lists an instance dropped in another instance's slot under that slot, like any slot content", async () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    const ids = store.edit((doc) => {
      const [card, icon] = doc.insertSpecs(
        [
          {
            type: "frame",
            name: "Card",
            styles: { left: 0, top: 0, display: "flex", flexDirection: "column" },
            children: [
              { type: "text", name: "Title", text: "Title" },
              { type: "frame", name: "Content", styles: { display: "flex" } },
              { type: "text", name: "Body", text: "Body" },
            ],
          },
          { type: "frame", name: "Icon", styles: { left: 400, top: 0, width: 24, height: 24 } },
        ],
        { parentId: null, pageId },
      ) as [string, string];
      createComponent(doc, [card]);
      createComponent(doc, [icon]);
      const slot = doc.childIds(card)[1] as string;
      setSlot(doc, [slot], { name: "Content" });
      const inst = createInstance(doc, card, { parentId: null, pageId }, { left: 0, top: 200 });
      const placed = createInstance(doc, icon, { parentId: `${inst};${slot}` });
      return { inst, slot, placed };
    });
    await settle();
    if (!ids) throw new Error("The edit made nothing.");
    const slotVid = `${ids.inst};${ids.slot}`;
    expect(store.node(ids.placed)?.parentId).toBe(slotVid);
    expect(store.childIds(slotVid)).toEqual([ids.placed]);
    expect(store.childIds(ids.inst)).not.toContain(ids.placed);
  });
});
