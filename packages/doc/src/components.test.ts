import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addComponentProperty,
  addVariant,
  addVariantProperty,
  applyLibrary,
  buildLibrary,
  combineAsVariants,
  createComponent,
  createInstance,
  insertDetached,
  instanceProperties,
  instancesOf,
  listComponents,
  mainOf,
  matchingLayers,
  removedComponents,
  removeLibrary,
  renameLayer,
  renameVariantProperty,
  resetOverrides,
  setInstanceProperty,
  setVariant,
  setVariantValues,
  swapInstance,
  variantInfo,
} from "./component-ops";
import { CanvasDoc } from "./doc";
import { toHtml, toJsx } from "./export";
import { renderDocumentHtml } from "./render";
import { docFromSnapshot, restoreSnapshot, toSnapshot } from "./snapshot";

function fresh(ydoc = new Y.Doc()) {
  const doc = new CanvasDoc(ydoc, { origin: "test" });
  const pageId = doc.ensurePage();
  return { doc, pageId };
}

/** A button main: a flex frame holding an icon frame and a label. */
function button(doc: CanvasDoc, pageId: string) {
  const [main] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Button",
        styles: { left: 40, top: 40, display: "flex", gap: 8, padding: 12, backgroundColor: "#296FF0" },
        children: [
          { type: "frame", name: "Icon", styles: { width: 16, height: 16, backgroundColor: "#fff" } },
          { type: "text", name: "Label", text: "Click me", styles: { color: "#fff" } },
        ],
      },
    ],
    { parentId: null, pageId },
  ) as [string];
  createComponent(doc, [main]);
  const [icon, label] = doc.childIds(main) as [string, string];
  return { main, icon, label };
}

function sync(a: Y.Doc, b: Y.Doc) {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
}

describe("main components and instances", () => {
  it("makes a frame a main component in place", () => {
    const { doc, pageId } = fresh();
    const { main } = button(doc, pageId);
    expect(doc.node(main)?.component).toEqual({});
    expect(listComponents(doc).map((info) => info.name)).toEqual(["Button"]);
  });

  it("wraps other layers before making them a component", () => {
    const { doc, pageId } = fresh();
    const board = doc.createArtboard(pageId);
    const [a, b] = doc.insertSpecs(
      [
        { type: "rectangle", styles: { position: "absolute", left: 10, top: 20, width: 30, height: 30 } },
        { type: "rectangle", styles: { position: "absolute", left: 60, top: 40, width: 20, height: 20 } },
      ],
      { parentId: board },
    ) as [string, string];
    const id = createComponent(doc, [a, b], { name: "Pair" });
    expect(doc.node(id)).toMatchObject({ name: "Pair", parentId: board, component: {} });
    expect(doc.node(id)?.styles).toMatchObject({ left: "10px", top: "20px", width: "70px", height: "40px" });
    expect(doc.node(a)?.styles).toMatchObject({ left: "0", top: "0" });
    expect(() => createComponent(doc, [b])).toThrow(/inside another component/);
  });

  it("puts an instance in the flow of a flex or grid frame, and places it anywhere else", () => {
    const { doc, pageId } = fresh();
    const { main } = button(doc, pageId);
    const board = doc.createArtboard(pageId);
    const [grid, row, free] = doc.insertSpecs(
      [
        { type: "frame", name: "Grid", styles: { display: "grid", gridTemplateColumns: "repeat(3, 1fr)" } },
        { type: "frame", name: "Row", styles: { display: "flex" } },
        { type: "frame", name: "Free", styles: { width: 200, height: 200 } },
      ],
      { parentId: board },
    ) as [string, string, string];
    for (const parentId of [grid, row]) {
      const inst = createInstance(doc, main, { parentId });
      expect(doc.node(inst)?.styles.position).toBeUndefined();
      expect(doc.node(inst)?.styles.left).toBeUndefined();
    }
    const placed = createInstance(doc, main, { parentId: free });
    expect(doc.node(placed)?.styles).toMatchObject({ position: "absolute", left: "0", top: "0" });
  });

  it("draws the main's layers under virtual ids, placed where the instance is", () => {
    const { doc, pageId } = fresh();
    const { main, icon, label } = button(doc, pageId);
    const inst = createInstance(doc, main, { parentId: null, pageId }, { left: 400, top: 40 });
    expect(doc.childIds(inst)).toEqual([`${inst};${icon}`, `${inst};${label}`]);
    expect(doc.rawChildIds(inst)).toEqual([]);
    const node = doc.node(inst);
    expect(node?.styles).toMatchObject({ left: "400px", top: "40px", display: "flex", backgroundColor: "#296FF0" });
    expect(node?.instance?.componentId).toBe(main);
    expect(doc.node(`${inst};${label}`)).toMatchObject({
      type: "text",
      text: "Click me",
      parentId: inst,
      pageId,
      source: { instanceId: inst, key: label, mainId: label },
    });
    expect(doc.subtreeIds(inst)).toHaveLength(3);
    expect(doc.ancestorIds(`${inst};${label}`)).toEqual([inst]);
  });

  it("follows edits to the main live", () => {
    const { doc, pageId } = fresh();
    const { main, label } = button(doc, pageId);
    const inst = createInstance(doc, main, { parentId: null, pageId });
    doc.setText(label, "Buy now");
    doc.updateStyles(main, { backgroundColor: "#111111" });
    const [badge] = doc.insertSpecs([{ type: "text", text: "New" }], { parentId: main }) as [string];
    expect(doc.node(`${inst};${label}`)?.text).toBe("Buy now");
    expect(doc.node(inst)?.styles.backgroundColor).toBe("#111111");
    expect(doc.childIds(inst)).toContain(`${inst};${badge}`);
  });

  it("refuses structural changes inside an instance, with a clear reason", () => {
    const { doc, pageId } = fresh();
    const { main, label } = button(doc, pageId);
    const inst = createInstance(doc, main, { parentId: null, pageId });
    const layer = `${inst};${label}`;
    expect(() => doc.writeHtml("<div>hi</div>", { parentId: inst })).toThrow(/detach the instance/);
    expect(() => doc.writeHtml("<div>hi</div>", { parentId: layer })).toThrow(/detach the instance/);
    expect(() => doc.deleteNodes([layer])).toThrow(/main component/);
    expect(() => doc.moveNodes([layer], { parentId: null, pageId })).toThrow(/main component/);
    expect(() => doc.duplicateNodes([layer])).toThrow(/main component/);
    expect(() => doc.setLocked([layer], true)).toThrow(/main component/);
    expect(() => createInstance(doc, main, { parentId: main })).toThrow(/its own main/);
    expect(() => doc.moveNodes([inst], { parentId: main })).toThrow(/own main component/);
  });
});

describe("overrides", () => {
  function setup() {
    const { doc, pageId } = fresh();
    const parts = button(doc, pageId);
    const inst = createInstance(doc, parts.main, { parentId: null, pageId });
    return {
      doc,
      pageId,
      main: parts.main,
      raw: { label: parts.label, icon: parts.icon },
      inst,
      label: `${inst};${parts.label}`,
      icon: `${inst};${parts.icon}`,
    };
  }

  it("stores text, fills, visibility, names and image fills as a diff keyed by the main's ids", () => {
    const { doc, inst, label, icon, raw } = setup();
    doc.setText(label, "Buy");
    doc.updateStyles(label, { color: "#000" });
    doc.updateStyles(icon, { backgroundImage: "url(/api/assets/x.png)", backgroundSize: "cover" });
    doc.setHidden([icon], true);
    doc.rename(label, "Price");
    expect(doc.node(label)).toMatchObject({ text: "Buy", name: "Price", styles: { color: "#000" } });
    expect(doc.node(icon)).toMatchObject({ hidden: true, styles: { backgroundImage: "url(/api/assets/x.png)" } });
    expect(doc.rawNode(inst)?.instance?.overrides).toEqual({
      [raw.label]: { text: "Buy", name: "Price", styles: { color: "#000" } },
      [raw.icon]: { hidden: true, styles: { backgroundImage: "url(/api/assets/x.png)", backgroundSize: "cover" } },
    });
    // The main is untouched.
    expect(doc.node(raw.label)).toMatchObject({ text: "Click me", styles: { color: "#fff" } });
  });

  it("removes a main's style on the instance, and keeps the instance root's own styles as overrides", () => {
    const { doc, inst, icon, main } = setup();
    doc.updateStyles(icon, { backgroundColor: null });
    expect(doc.node(icon)?.styles.backgroundColor).toBeUndefined();
    doc.updateStyles(inst, { backgroundColor: null, padding: 20 });
    expect(doc.node(inst)?.styles.backgroundColor).toBeUndefined();
    expect(doc.node(inst)?.styles.padding).toBe("20px");
    doc.updateStyles(main, { backgroundColor: "#ff0000", padding: 4 });
    expect(doc.node(inst)?.styles.backgroundColor).toBeUndefined();
    expect(doc.node(inst)?.styles.padding).toBe("20px");
  });

  it("survives edits to the main: restyling, moving the layer into another frame, deleting others", () => {
    const { doc, label, icon, main, raw, inst } = setup();
    doc.setText(label, "Buy");
    doc.updateStyles(label, { color: "#000" });
    const wrapper = doc.createNode({ type: "frame", name: "Wrap" }, { parentId: main });
    doc.moveNodes([raw.label], { parentId: wrapper });
    doc.updateStyles(raw.label, { fontSize: 20 });
    doc.deleteNodes([raw.icon]);
    expect(doc.node(label)).toMatchObject({ text: "Buy", parentId: `${inst};${wrapper}` });
    expect(doc.node(label)?.styles).toMatchObject({ color: "#000", fontSize: "20px" });
    expect(doc.has(icon)).toBe(false);
  });

  it("resets one property, one layer, or the whole instance (keeping its place)", () => {
    const { doc, inst, label, icon } = setup();
    doc.setText(label, "Buy");
    doc.updateStyles(label, { color: "#000" });
    doc.setHidden([icon], true);
    doc.updateStyles(inst, { padding: 30, left: 500 });
    resetOverrides(doc, label, "styles.color");
    expect(doc.node(label)).toMatchObject({ text: "Buy", styles: { color: "#fff" } });
    resetOverrides(doc, label);
    expect(doc.node(label)?.text).toBe("Click me");
    expect(doc.node(icon)?.hidden).toBe(true);
    resetOverrides(doc, inst);
    expect(doc.node(icon)?.hidden).toBe(false);
    expect(doc.node(inst)?.styles).toMatchObject({ padding: "12px", left: "500px" });
  });

  it("undoes overrides as ordinary edits", () => {
    const { doc, label } = setup();
    const undo = new Y.UndoManager([doc.nodesMap, doc.librariesMap], { trackedOrigins: new Set(["test"]) });
    doc.setText(label, "Buy");
    undo.stopCapturing();
    doc.updateStyles(label, { color: "#000" });
    undo.undo();
    expect(doc.node(label)).toMatchObject({ text: "Buy", styles: { color: "#fff" } });
    undo.undo();
    expect(doc.node(label)?.text).toBe("Click me");
    undo.redo();
    expect(doc.node(label)?.text).toBe("Buy");
  });
});

describe("detach, duplicate and copy", () => {
  it("detaches into plain layers carrying the overrides, keeping the instance's id", () => {
    const { doc, pageId } = fresh();
    const { main, label } = button(doc, pageId);
    const inst = createInstance(doc, main, { parentId: null, pageId }, { left: 300, top: 0 });
    doc.setText(`${inst};${label}`, "Buy");
    doc.detach(inst);
    const node = doc.node(inst);
    expect(node?.instance).toBeUndefined();
    expect(node?.styles).toMatchObject({ left: "300px", display: "flex", backgroundColor: "#296FF0" });
    const children = doc.rawChildIds(inst);
    expect(children).toHaveLength(2);
    expect(doc.node(children[1] as string)).toMatchObject({ type: "text", text: "Buy", name: "Label" });
    // Detached: the main's edits no longer reach it.
    doc.setText(label, "Changed");
    expect(doc.node(children[1] as string)?.text).toBe("Buy");
  });

  it("inserts a component detached (Alt drag from Assets)", () => {
    const { doc, pageId } = fresh();
    const { main } = button(doc, pageId);
    const id = insertDetached(doc, main, { parentId: null, pageId }, { left: 0, top: 200 });
    expect(doc.node(id)?.instance).toBeUndefined();
    expect(doc.rawChildIds(id)).toHaveLength(2);
  });

  it("duplicates instances as instances, and mains as new mains whose properties follow the copies", () => {
    const { doc, pageId } = fresh();
    const { main, label } = button(doc, pageId);
    const prop = addComponentProperty(doc, main, { name: "Label", type: "text", targets: [label] });
    const inst = createInstance(doc, main, { parentId: null, pageId });
    doc.setText(`${inst};${label}`, "Buy");
    const { ids, idMap } = doc.duplicateNodes([inst, main]);
    const [copy, mainCopy] = ids as [string, string];
    expect(doc.node(copy)?.instance?.componentId).toBe(main);
    expect(doc.node(`${copy};${label}`)?.text).toBe("Buy");
    const def = doc.node(mainCopy)?.component;
    expect(def?.properties?.[0]).toMatchObject({ id: prop, targets: [idMap[label]] });
  });

  it("pastes an instance as its layers where the main doesn't exist", () => {
    const { doc, pageId } = fresh();
    const { main, label } = button(doc, pageId);
    const inst = createInstance(doc, main, { parentId: null, pageId });
    doc.setText(`${inst};${label}`, "Buy");
    const spec = JSON.parse(JSON.stringify(doc.toSpec(inst)));
    const other = fresh();
    const [pasted] = other.doc.insertSpecs([spec], { parentId: null, pageId: other.pageId }) as [string];
    expect(other.doc.node(pasted)?.instance).toBeUndefined();
    expect(other.doc.node(pasted)?.styles.backgroundColor).toBe("#296FF0");
    const texts = other.doc.subtreeIds(pasted).map((id) => other.doc.node(id)?.text);
    expect(texts).toContain("Buy");
    // In the same file it stays linked.
    const [again] = doc.insertSpecs([spec], { parentId: null, pageId }) as [string];
    expect(doc.node(again)?.instance?.componentId).toBe(main);
  });

  it("detaches the instances of a deleted main, and undo brings both back", () => {
    const { doc, pageId } = fresh();
    const { main, label } = button(doc, pageId);
    const inst = createInstance(doc, main, { parentId: null, pageId });
    doc.setText(`${inst};${label}`, "Buy");
    const undo = new Y.UndoManager([doc.nodesMap], { trackedOrigins: new Set(["test"]) });
    doc.deleteNodes([main]);
    expect(doc.has(main)).toBe(false);
    expect(doc.node(inst)?.instance).toBeUndefined();
    expect(doc.subtreeIds(inst).map((id) => doc.node(id)?.text)).toContain("Buy");
    undo.undo();
    expect(doc.has(main)).toBe(true);
    expect(doc.node(inst)?.instance?.componentId).toBe(main);
    expect(doc.rawChildIds(inst)).toEqual([]);
    expect(doc.node(`${inst};${label}`)?.text).toBe("Buy");
  });
});

describe("nested instances", () => {
  function card() {
    const { doc, pageId } = fresh();
    const parts = button(doc, pageId);
    const [cardMain] = doc.insertSpecs(
      [
        {
          type: "frame",
          name: "Card",
          styles: { left: 0, top: 300, display: "flex", flexDirection: "column", padding: 16 },
          children: [{ type: "text", name: "Title", text: "Plan" }],
        },
      ],
      { parentId: null, pageId },
    ) as [string];
    createComponent(doc, [cardMain]);
    const nested = createInstance(doc, parts.main, { parentId: cardMain });
    const inst = createInstance(doc, cardMain, { parentId: null, pageId });
    return { doc, pageId, ...parts, cardMain, nested, inst };
  }

  it("expands through nested instances, with one id segment per instance boundary", () => {
    const { doc, inst, nested, label } = card();
    const deep = `${inst};${nested};${label}`;
    expect(doc.node(deep)).toMatchObject({ text: "Click me", parentId: `${inst};${nested}` });
    expect(doc.node(`${inst};${nested}`)?.instance).toMatchObject({ nested: true });
    doc.setText(deep, "Upgrade");
    expect(doc.rawNode(inst)?.instance?.overrides[`${nested};${label}`]).toEqual({ text: "Upgrade" });
    expect(doc.node(deep)?.text).toBe("Upgrade");
  });

  it("lets the outer instance win over the nested instance's own overrides", () => {
    const { doc, inst, nested, label } = card();
    doc.setText(`${nested};${label}`, "From the card");
    expect(doc.node(`${inst};${nested};${label}`)?.text).toBe("From the card");
    doc.setText(`${inst};${nested};${label}`, "From the page");
    expect(doc.node(`${inst};${nested};${label}`)?.text).toBe("From the page");
    resetOverrides(doc, `${inst};${nested};${label}`);
    expect(doc.node(`${inst};${nested};${label}`)?.text).toBe("From the card");
  });

  it("swaps a nested instance for another component, as an override", () => {
    const { doc, pageId, inst, nested } = card();
    const [chip] = doc.insertSpecs(
      [{ type: "frame", name: "Chip", styles: { left: 0, top: 600 }, children: [{ type: "text", text: "Chip" }] }],
      { parentId: null, pageId },
    ) as [string];
    createComponent(doc, [chip]);
    swapInstance(doc, `${inst};${nested}`, chip);
    expect(doc.node(`${inst};${nested}`)?.instance?.componentId).toBe(chip);
    expect(doc.childIds(`${inst};${nested}`).map((id) => doc.node(id)?.text)).toEqual(["Chip"]);
    expect(doc.rawNode(inst)?.instance?.overrides[nested]).toEqual({ swap: chip });
    // Swapping back to the main's own component removes the override.
    swapInstance(doc, `${inst};${nested}`, doc.rawNode(nested)?.instance?.componentId as string);
    expect(doc.rawNode(inst)?.instance?.overrides[nested]).toBeUndefined();
  });

  it("keeps nested instances as instances when the outer one is detached, overrides carried", () => {
    const { doc, inst, nested, label, main } = card();
    doc.setText(`${inst};${nested};${label}`, "Carried");
    doc.detach(inst);
    const copy = doc.rawChildIds(inst).find((id) => doc.node(id)?.instance);
    expect(copy).toBeDefined();
    expect(doc.node(copy as string)?.instance?.componentId).toBe(main);
    expect(doc.node(`${copy};${label}`)?.text).toBe("Carried");
  });

  it("draws a cycle made by concurrent edits as an empty frame instead of looping", () => {
    const { doc, inst, cardMain, main } = card();
    // Force a cycle the API refuses: the button's main now holds an instance of the card.
    const map = new Y.Map<unknown>();
    map.set("type", "frame");
    map.set("parentId", main);
    map.set("pageId", doc.node(main)?.pageId);
    map.set("index", "a9");
    map.set("name", "Loop");
    map.set("styles", new Y.Map());
    map.set("locked", false);
    map.set("hidden", false);
    map.set("componentId", cardMain);
    map.set("overrides", new Y.Map());
    doc.transact(() => doc.nodesMap.set("loop", map));
    expect(() => doc.subtreeIds(inst)).not.toThrow();
    expect(doc.subtreeIds(inst).length).toBeLessThan(20);
  });
});

describe("variants and properties", () => {
  function variants() {
    const { doc, pageId } = fresh();
    const specs = ["Size=Small, State=Default", "Size=Large, State=Default", "Size=Large, State=Hover"].map(
      (name, i) => ({
        type: "frame" as const,
        name,
        styles: { left: i * 200, top: 0, display: "flex", padding: 4 + i * 4 },
        children: [{ type: "text" as const, name: "Label", text: name }],
      }),
    );
    const mains = doc.insertSpecs(specs, { parentId: null, pageId });
    for (const id of mains) createComponent(doc, [id]);
    const set = combineAsVariants(doc, mains, { name: "Button" });
    return { doc, pageId, set, mains: mains as [string, string, string] };
  }

  it("combines mains into a set with variant properties from their names", () => {
    const { doc, set, mains } = variants();
    expect(doc.node(set)).toMatchObject({ name: "Button", componentSet: {} });
    expect(doc.childIds(set)).toEqual(mains);
    const info = variantInfo(doc, mains[0]);
    expect(info?.properties).toEqual([
      { name: "Size", options: ["Small", "Large"] },
      { name: "State", options: ["Default", "Hover"] },
    ]);
    expect(listComponents(doc).map((entry) => entry.name)).toContain("Button / Size=Large, State=Hover");
  });

  it("switches variants, keeping overrides on layers that match by name", () => {
    const { doc, pageId, mains } = variants();
    const inst = createInstance(doc, mains[0], { parentId: null, pageId });
    expect(doc.node(inst)?.name).toBe("Button");
    const label = doc.childIds(inst)[0] as string;
    doc.setText(label, "Custom");
    setVariant(doc, inst, "Size", "Large");
    expect(doc.node(inst)?.instance?.componentId).toBe(mains[1]);
    expect(doc.node(inst)?.styles.padding).toBe("8px");
    expect(doc.node(doc.childIds(inst)[0] as string)?.text).toBe("Custom");
    setVariant(doc, inst, "State", "Hover");
    expect(doc.node(inst)?.instance?.componentId).toBe(mains[2]);
    expect(() => setVariant(doc, inst, "Size", "Huge")).toThrow(/No variant/);
  });

  it("adds a variant as a copy with the next free value", () => {
    const { doc, set, mains } = variants();
    const added = addVariant(doc, set);
    expect(doc.childIds(set)).toEqual([...mains, added]);
    expect(doc.node(added)?.component?.variant).toEqual({ Size: "Large", State: "Variant 3" });
  });

  it("drives text, visibility and nested swaps through component properties", () => {
    const { doc, pageId } = fresh();
    const { main, label, icon } = button(doc, pageId);
    const [star] = doc.insertSpecs([{ type: "frame", name: "Star", styles: { left: 0, top: 500 } }], {
      parentId: null,
      pageId,
    }) as [string];
    createComponent(doc, [star]);
    const [heart] = doc.insertSpecs([{ type: "frame", name: "Heart", styles: { left: 0, top: 600 } }], {
      parentId: null,
      pageId,
    }) as [string];
    createComponent(doc, [heart]);
    const glyph = createInstance(doc, star, { parentId: icon });
    addComponentProperty(doc, main, { name: "Label", type: "text", targets: [label] });
    addComponentProperty(doc, main, { name: "Show icon", type: "boolean", targets: [icon] });
    addComponentProperty(doc, main, { name: "Glyph", type: "instance", targets: [glyph] });
    expect(() => addComponentProperty(doc, main, { name: "Bad", type: "text", targets: [icon] })).toThrow(/text layer/);
    const inst = createInstance(doc, main, { parentId: null, pageId });
    setInstanceProperty(doc, inst, "Label", "Go");
    setInstanceProperty(doc, inst, "Show icon", false);
    setInstanceProperty(doc, inst, "Glyph", heart);
    expect(instanceProperties(doc, inst).map((entry) => [entry.property.name, entry.value])).toEqual([
      ["Label", "Go"],
      ["Show icon", false],
      ["Glyph", heart],
    ]);
    expect(doc.node(`${inst};${glyph}`)?.instance?.componentId).toBe(heart);
  });

  it("finds mains, instances and matching layers", () => {
    const { doc, pageId } = fresh();
    const { main, label } = button(doc, pageId);
    const a = createInstance(doc, main, { parentId: null, pageId });
    const b = createInstance(doc, main, { parentId: null, pageId });
    expect(instancesOf(doc, main).sort()).toEqual([a, b].sort());
    expect(matchingLayers(doc, `${a};${label}`).sort()).toEqual([`${a};${label}`, `${b};${label}`].sort());
    expect(matchingLayers(doc, main).sort()).toEqual([a, b].sort());
    expect(mainOf(doc, `${a};${label}`)).toEqual({ ref: main, nodeId: label, library: null });
    expect(mainOf(doc, a)).toEqual({ ref: main, nodeId: main, library: null });
  });
});

describe("two people at once", () => {
  it("merges concurrent overrides of different properties on one layer", () => {
    const one = fresh();
    const { main, label } = button(one.doc, one.pageId);
    const inst = createInstance(one.doc, main, { parentId: null, pageId: one.pageId });
    const twoY = new Y.Doc();
    sync(one.doc.ydoc, twoY);
    const two = new CanvasDoc(twoY, { origin: "two" });
    one.doc.setText(`${inst};${label}`, "From one");
    two.updateStyles(`${inst};${label}`, { color: "#ff0000" });
    two.setHidden([`${inst};${label}`], false);
    sync(one.doc.ydoc, twoY);
    for (const doc of [one.doc, two])
      expect(doc.node(`${inst};${label}`)).toMatchObject({ text: "From one", styles: { color: "#ff0000" } });
  });

  it("applies a main edit and an instance override made at the same time", () => {
    const one = fresh();
    const { main, label, icon } = button(one.doc, one.pageId);
    const inst = createInstance(one.doc, main, { parentId: null, pageId: one.pageId });
    const twoY = new Y.Doc();
    sync(one.doc.ydoc, twoY);
    const two = new CanvasDoc(twoY, { origin: "two" });
    one.doc.updateStyles(label, { fontSize: 24 });
    one.doc.updateStyles(icon, { width: 32 });
    two.setText(`${inst};${label}`, "Mine");
    sync(one.doc.ydoc, twoY);
    for (const doc of [one.doc, two]) {
      expect(doc.node(`${inst};${label}`)).toMatchObject({ text: "Mine", styles: { fontSize: "24px" } });
      expect(doc.node(`${inst};${icon}`)?.styles.width).toBe("32px");
    }
  });

  it("survives one person deleting the main while the other places an instance", () => {
    const one = fresh();
    const { main } = button(one.doc, one.pageId);
    const twoY = new Y.Doc();
    sync(one.doc.ydoc, twoY);
    const two = new CanvasDoc(twoY, { origin: "two" });
    one.doc.deleteNodes([main]);
    const inst = createInstance(two, main, { parentId: null, pageId: one.pageId });
    sync(one.doc.ydoc, twoY);
    for (const doc of [one.doc, two]) {
      expect(doc.node(inst)?.instance?.missing).toBe(true);
      expect(doc.childIds(inst)).toEqual([]);
      expect(() => renderDocumentHtml(doc, [inst])).not.toThrow();
    }
  });

  it("keeps undo to each person's own overrides", () => {
    const one = fresh();
    const { main, label } = button(one.doc, one.pageId);
    const inst = createInstance(one.doc, main, { parentId: null, pageId: one.pageId });
    const twoY = new Y.Doc();
    sync(one.doc.ydoc, twoY);
    const two = new CanvasDoc(twoY, { origin: "two" });
    const undoTwo = new Y.UndoManager([two.nodesMap], { trackedOrigins: new Set(["two"]) });
    two.setText(`${inst};${label}`, "Two's");
    one.doc.updateStyles(`${inst};${label}`, { color: "#00ff00" });
    sync(one.doc.ydoc, twoY);
    undoTwo.undo();
    sync(one.doc.ydoc, twoY);
    for (const doc of [one.doc, two])
      expect(doc.node(`${inst};${label}`)).toMatchObject({ text: "Click me", styles: { color: "#00ff00" } });
  });
});

describe("libraries", () => {
  function published() {
    const lib = fresh();
    const parts = button(lib.doc, lib.pageId);
    lib.doc.createTokens([{ name: "color-accent", type: "color", light: "#296FF0", dark: "#5B8CFF" }]);
    lib.doc.updateStyles(parts.main, { backgroundColor: "var(--color-accent)" });
    const copy = buildLibrary(lib.doc, { fileId: "libfile", name: "Straye UI", version: 1, publishedAt: 1 });
    return { lib, parts, copy };
  }

  it("publishes mains and their subtrees with the file's tokens", () => {
    const { copy, parts } = published();
    expect(copy.nodes.map((node) => node.id).sort()).toEqual([parts.main, parts.icon, parts.label].sort());
    expect(copy.nodes.find((node) => node.id === parts.main)?.parentId).toBeNull();
    expect(copy.tokens.map((token) => token.name)).toEqual(["color-accent"]);
  });

  it("uses a library's components in another file, and keeps overrides across an accepted update", () => {
    const { lib, parts, copy } = published();
    const app = fresh();
    applyLibrary(app.doc, copy);
    expect(app.doc.token("color-accent")?.light).toBe("#296FF0");
    const ref = `libfile:${parts.main}`;
    expect(listComponents(app.doc).find((info) => info.ref === ref)?.library).toBe("libfile");
    const inst = createInstance(app.doc, ref, { parentId: null, pageId: app.pageId });
    const label = `${inst};${parts.label}`;
    app.doc.setText(label, "Overridden");
    expect(app.doc.node(inst)?.styles.backgroundColor).toBe("var(--color-accent)");
    expect(mainOf(app.doc, label)).toEqual({ ref, nodeId: parts.label, library: "libfile" });

    // The library changes and publishes again; nothing moves until the file accepts.
    lib.doc.updateStyles(parts.label, { fontSize: 18 });
    lib.doc.setText(parts.label, "New default");
    const next = buildLibrary(lib.doc, { fileId: "libfile", name: "Straye UI", version: 2, publishedAt: 2 });
    expect(app.doc.node(label)?.styles.fontSize).toBeUndefined();
    applyLibrary(app.doc, next);
    expect(app.doc.node(label)).toMatchObject({ text: "Overridden", styles: { fontSize: "18px" } });
  });

  it("takes a new version's token values unless the file changed that token itself", () => {
    const { lib, copy } = published();
    lib.doc.createTokens([{ name: "color-mesh", type: "color", light: "#FF6B3D", dark: "#7C3AED" }]);
    const first = buildLibrary(lib.doc, { fileId: "libfile", name: "Straye UI", version: 1, publishedAt: 1 });
    const app = fresh();
    applyLibrary(app.doc, first);
    // The client re-themes one token; the other stays as the library gave it.
    app.doc.setTokens([{ name: "color-mesh", light: "#00C2A8" }]);
    lib.doc.setTokens([
      { name: "color-accent", light: "#7C3AED" },
      { name: "color-mesh", light: "#E11D48" },
    ]);
    lib.doc.createTokens([{ name: "color-new", type: "color", light: "#000000" }]);
    applyLibrary(app.doc, buildLibrary(lib.doc, { fileId: "libfile", name: "Straye UI", version: 2, publishedAt: 2 }));
    expect(app.doc.token("color-accent")).toMatchObject({ light: "#7C3AED", dark: "#5B8CFF" });
    expect(app.doc.token("color-mesh")?.light).toBe("#00C2A8");
    expect(app.doc.token("color-new")?.light).toBe("#000000");

    // A file that had its own token of that name before enabling the library keeps it.
    const own = fresh();
    own.doc.createTokens([{ name: "color-accent", type: "color", light: "#111111" }]);
    applyLibrary(own.doc, copy);
    expect(own.doc.token("color-accent")?.light).toBe("#111111");
  });

  it("detaches instances of components a new version drops, and of a removed library", () => {
    const { lib, parts, copy } = published();
    const app = fresh();
    applyLibrary(app.doc, copy);
    const inst = createInstance(app.doc, `libfile:${parts.main}`, { parentId: null, pageId: app.pageId });
    lib.doc.deleteNodes([parts.main]);
    const next = buildLibrary(lib.doc, { fileId: "libfile", name: "Straye UI", version: 2, publishedAt: 2 });
    expect(removedComponents(copy, next)).toEqual(["Button"]);
    expect(applyLibrary(app.doc, next)).toEqual({ detached: 1 });
    expect(app.doc.node(inst)?.instance).toBeUndefined();
    expect(app.doc.rawChildIds(inst)).toHaveLength(2);

    const again = fresh();
    applyLibrary(again.doc, copy);
    const other = createInstance(again.doc, `libfile:${parts.main}`, { parentId: null, pageId: again.pageId });
    removeLibrary(again.doc, "libfile");
    expect(again.doc.librariesMap.size).toBe(0);
    expect(again.doc.node(other)?.instance).toBeUndefined();
    expect(again.doc.rawChildIds(other)).toHaveLength(2);
  });

  it("publishes nested instances of other libraries detached, so files without them still draw", () => {
    const { parts, copy } = published();
    const mid = fresh();
    applyLibrary(mid.doc, copy);
    const [cardMain] = mid.doc.insertSpecs([{ type: "frame", name: "Card", styles: { left: 0, top: 0 } }], {
      parentId: null,
      pageId: mid.pageId,
    }) as [string];
    createComponent(mid.doc, [cardMain]);
    createInstance(mid.doc, `libfile:${parts.main}`, { parentId: cardMain });
    const cards = buildLibrary(mid.doc, { fileId: "cards", name: "Cards", version: 1, publishedAt: 1 });
    expect(cards.nodes.some((node) => node.instance)).toBe(false);
    const app = fresh();
    applyLibrary(app.doc, cards);
    const inst = createInstance(app.doc, `cards:${cardMain}`, { parentId: null, pageId: app.pageId });
    expect(app.doc.subtreeIds(inst).length).toBe(4);
  });
});

describe("snapshots, rendering and code", () => {
  it("round-trips instances, overrides, component definitions and libraries through a snapshot", () => {
    const { lib, parts, copy } = (() => {
      const l = fresh();
      const p = button(l.doc, l.pageId);
      return { lib: l, parts: p, copy: buildLibrary(l.doc, { fileId: "f", name: "L", version: 1, publishedAt: 1 }) };
    })();
    const inst = createInstance(lib.doc, parts.main, { parentId: null, pageId: lib.pageId });
    lib.doc.setText(`${inst};${parts.label}`, "Snap");
    applyLibrary(lib.doc, copy);
    const snapshot = JSON.parse(JSON.stringify(toSnapshot(lib.doc)));
    const restored = new CanvasDoc(docFromSnapshot(snapshot));
    expect(restored.node(`${inst};${parts.label}`)?.text).toBe("Snap");
    expect(restored.node(parts.main)?.component).toEqual({});
    expect(restored.librariesMap.get("f")?.version).toBe(1);

    lib.doc.setText(`${inst};${parts.label}`, "Later");
    lib.doc.detach(inst);
    restoreSnapshot(lib.doc, snapshot);
    expect(lib.doc.node(inst)?.instance?.componentId).toBe(parts.main);
    expect(lib.doc.rawChildIds(inst)).toEqual([]);
    expect(lib.doc.node(`${inst};${parts.label}`)?.text).toBe("Snap");
  });

  it("renders and exports instances like plain layers", () => {
    const { doc, pageId } = fresh();
    const { main, label } = button(doc, pageId);
    const inst = createInstance(doc, main, { parentId: null, pageId });
    doc.setText(`${inst};${label}`, "Rendered");
    const html = renderDocumentHtml(doc, [inst]);
    expect(html).toContain("Rendered");
    expect(html).toContain(`data-node-id="${inst};${label}"`);
    expect(toHtml(doc, [inst])).toContain("Rendered");
    expect(toJsx(doc, [inst])).toContain("Rendered");
  });
});

describe("naming component sets", () => {
  it("names a set after its variants' shared prefix or a plain name, never a variant value", () => {
    const { doc, pageId } = fresh();
    const make = (names: string[]) => {
      const ids = doc.insertSpecs(
        names.map((name, i) => ({ type: "frame" as const, name, styles: { left: i * 100, top: 0 } })),
        { parentId: null, pageId },
      );
      for (const id of ids) createComponent(doc, [id]);
      return combineAsVariants(doc, ids);
    };
    expect(doc.node(make(["Size=Small", "Size=Large"]))?.name).toBe("Component");
    const set = make(["Button/Primary", "Button/Ghost"]);
    expect(doc.node(set)?.name).toBe("Button");
    expect(variantInfo(doc, doc.childIds(set)[0] as string)?.properties).toEqual([
      { name: "Property 1", options: ["Primary", "Ghost"] },
    ]);
    expect(doc.node(make(["Chip", "Size=Large"]))?.name).toBe("Chip");
  });

  it("makes a lone component the Default variant of a set named after it", () => {
    const { doc, pageId } = fresh();
    const { main } = button(doc, pageId);
    const set = combineAsVariants(doc, [main]);
    const added = addVariant(doc, set);
    expect(doc.node(set)?.name).toBe("Button");
    expect(doc.node(main)?.name).toBe("Property 1=Default");
    expect(doc.node(added)?.name).toBe("Property 1=Variant 2");
  });
});

describe("editing a set's variant properties", () => {
  function sizes() {
    const { doc, pageId } = fresh();
    const { main } = button(doc, pageId);
    const set = combineAsVariants(doc, [main]);
    const second = addVariant(doc, set);
    return { doc, pageId, set, main, second };
  }

  it("renames a property on every variant, keeping values, and refuses a name in use", () => {
    const { doc, set, main, second } = sizes();
    renameVariantProperty(doc, set, "Property 1", "Size");
    expect(doc.node(main)?.component?.variant).toEqual({ Size: "Default" });
    expect(doc.node(second)?.name).toBe("Size=Variant 2");
    addVariantProperty(doc, set, "State");
    expect(() => renameVariantProperty(doc, set, "Size", "State")).toThrow(/already has a property called State/);
  });

  it("adds a property to every variant, set to Default, and instances switch on it", () => {
    const { doc, pageId, set, main, second } = sizes();
    renameVariantProperty(doc, set, "Property 1", "Size");
    expect(addVariantProperty(doc, set, "State")).toBe("State");
    expect(doc.node(second)?.component?.variant).toEqual({ Size: "Variant 2", State: "Default" });
    renameLayer(doc, second, "Size=Large, State=Hover");
    expect(doc.node(second)?.component?.variant).toEqual({ Size: "Large", State: "Hover" });
    const inst = createInstance(doc, main, { parentId: null, pageId });
    setVariant(doc, inst, "State", "Hover");
    expect(doc.node(inst)?.instance?.componentId).toBe(second);
    expect(variantInfo(doc, main)?.properties).toEqual([
      { name: "Size", options: ["Default", "Large"] },
      { name: "State", options: ["Default", "Hover"] },
    ]);
  });

  it("keeps a variant's values clean of the separators its name uses", () => {
    const { doc, set, second } = sizes();
    setVariantValues(doc, second, { "Property 1": "Big, bold" });
    expect(doc.node(second)?.name).toBe("Property 1=Big bold");
    // A plain rename of a variant is just a rename; one with values sets them.
    renameLayer(doc, second, "Huge");
    expect(doc.node(second)?.name).toBe("Huge");
    expect(addVariantProperty(doc, set)).toBe("Property 2");
  });
});

describe("set-wide properties", () => {
  it("lets every variant use a property one variant defines, on its own matching layers", () => {
    const { doc, pageId } = fresh();
    const mains = doc.insertSpecs(
      ["State=Default", "State=Hover"].map((name, i) => ({
        type: "frame" as const,
        name,
        styles: { left: i * 200, top: 0 },
        children: [{ type: "text" as const, name: "Label", text: name }],
      })),
      { parentId: null, pageId },
    ) as [string, string];
    for (const id of mains) createComponent(doc, [id]);
    combineAsVariants(doc, mains);
    addComponentProperty(doc, mains[0], {
      name: "Label",
      type: "text",
      targets: [doc.childIds(mains[0])[0] as string],
    });
    const inst = createInstance(doc, mains[0], { parentId: null, pageId });
    setVariant(doc, inst, "State", "Hover");
    setInstanceProperty(doc, inst, "Label", "Buy");
    expect(doc.node(doc.childIds(inst)[0] as string)?.text).toBe("Buy");
    expect(instanceProperties(doc, inst).map((entry) => entry.property.name)).toEqual(["Label"]);
  });
});

describe("pasting a main with its instances into another file", () => {
  it("points the instances at the pasted copy, overrides included, whichever comes first", () => {
    const from = fresh();
    const { main, label } = button(from.doc, from.pageId);
    const inst = createInstance(from.doc, main, { parentId: null, pageId: from.pageId });
    from.doc.setText(`${inst};${label}`, "Buy");
    const specs = [from.doc.toSpec(inst), from.doc.toSpec(main)];

    const to = fresh();
    const [pastedInst, pastedMain] = to.doc.insertSpecs(specs, { parentId: null, pageId: to.pageId }) as [
      string,
      string,
    ];
    const newLabel = to.doc.childIds(pastedMain)[1] as string;
    expect(to.doc.node(pastedInst)?.instance?.componentId).toBe(pastedMain);
    expect(to.doc.node(`${pastedInst};${newLabel}`)?.text).toBe("Buy");
    expect(to.doc.node(pastedMain)?.component).toBeDefined();
    expect(instancesOf(to.doc, pastedMain)).toEqual([pastedInst]);

    // Without its main, the instance still lands as the layers it showed.
    const alone = fresh();
    const [plain] = alone.doc.insertSpecs([from.doc.toSpec(inst)], { parentId: null, pageId: alone.pageId }) as [
      string,
    ];
    expect(alone.doc.node(plain)?.instance).toBeUndefined();
    expect(alone.doc.node(alone.doc.childIds(plain)[1] as string)?.text).toBe("Buy");
  });
});
