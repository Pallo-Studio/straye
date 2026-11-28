import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { EditorStore } from "./store";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
  const store = new EditorStore(new Y.Doc(), { readOnly: false });
  const pageId = store.doc.ensurePage();
  return { store, pageId };
}

/** Every children list the store keeps, checked against the doc's own (sorted from scratch) lists. */
function expectListsMatchDoc(store: EditorStore, pageId: string) {
  const parents: (string | null)[] = [null, ...Array.from(store.allNodes(), (node) => node.id)];
  for (const parent of parents) expect(store.childIds(parent, pageId)).toEqual(store.doc.childIds(parent, pageId));
}

describe("children lists kept per parent", () => {
  it("follows adds, reorders, moves between parents and deletes without re-sorting the file", async () => {
    const { store, pageId } = setup();
    const [a, b] =
      store.edit((doc) =>
        doc.insertSpecs(
          [
            {
              type: "frame",
              name: "A",
              children: [
                { type: "text", text: "1" },
                { type: "text", text: "2" },
              ],
            },
            { type: "frame", name: "B", children: [{ type: "text", text: "3" }] },
          ],
          { parentId: null, pageId },
        ),
      ) ?? [];
    await settle();
    expectListsMatchDoc(store, pageId);
    const inA = store.childIds(a as string);
    const inB = store.childIds(b as string);
    expect(inA).toHaveLength(2);

    // A reorder inside A: A's list changes, B's keeps its array (what renders it doesn't re-render).
    store.edit((doc) => doc.moveNodes([inA[1] as string], { parentId: a as string, pageId, index: 0 }));
    await settle();
    expectListsMatchDoc(store, pageId);
    expect(store.childIds(a as string)).toEqual([inA[1], inA[0]]);
    expect(store.childIds(b as string)).toBe(inB);

    // A move from A to B touches both lists.
    store.edit((doc) => doc.moveNodes([inA[0] as string], { parentId: b as string, pageId }));
    await settle();
    expectListsMatchDoc(store, pageId);
    expect(store.childIds(b as string)).toContain(inA[0]);

    // A delete empties A, whose list goes.
    store.edit((doc) => doc.deleteNodes([inA[1] as string]));
    await settle();
    expectListsMatchDoc(store, pageId);
    expect(store.childIds(a as string)).toEqual([]);
  });

  it("leaves every list alone when a drag only writes left and top", async () => {
    const { store, pageId } = setup();
    const [board] =
      store.edit((doc) =>
        doc.insertSpecs(
          [
            {
              type: "frame",
              name: "Board",
              children: [{ type: "rectangle", name: "R", styles: { position: "absolute", left: 0, top: 0 } }],
            },
          ],
          { parentId: null, pageId },
        ),
      ) ?? [];
    await settle();
    const rect = store.childIds(board as string)[0] as string;
    const lists = store.childLists();
    const calls = vi.fn();
    const off = store.subscribeChildren(board as string, calls);
    for (let i = 1; i <= 5; i++) {
      store.edit((doc) => doc.updateStyles(rect, { left: i * 10, top: i * 5 }));
      await settle();
    }
    off();
    expect(calls).not.toHaveBeenCalled();
    // The flattened tree (layers panel) keeps its value too.
    expect(store.childLists()).toBe(lists);
  });

  it("matches a full sort after many random edits, remote ones included", async () => {
    const { store, pageId } = setup();
    // A second doc stands in for a collaborator; updates flow both ways.
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(store.ydoc));
    store.ydoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "remote") Y.applyUpdate(remote, update, "local");
    });
    remote.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "local") Y.applyUpdate(store.ydoc, update, "remote");
    });
    const { CanvasDoc } = await import("@straye/doc");
    const other = new CanvasDoc(remote);
    let seed = 7;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const pick = <T>(items: T[]): T | undefined => items[Math.floor(random() * items.length)];
    store.edit((doc) =>
      doc.insertSpecs(
        Array.from({ length: 6 }, (_, i) => ({ type: "frame" as const, name: `F${i}` })),
        { parentId: null, pageId },
      ),
    );
    await settle();
    for (let step = 0; step < 120; step++) {
      const doc = random() < 0.3 ? other : store.doc;
      const frames = Array.from(store.allNodes()).filter((node) => node.type === "frame");
      const all = Array.from(store.allNodes());
      const choice = random();
      doc.transact(() => {
        if (choice < 0.4 || all.length < 4) {
          const parent = pick(frames);
          doc.insertSpecs([{ type: random() < 0.5 ? "frame" : "rectangle", name: `n${step}` }], {
            parentId: parent?.id ?? null,
            pageId,
            index: Math.floor(random() * 3),
          });
        } else if (choice < 0.75) {
          const node = pick(all);
          const parent = pick(frames);
          if (node && parent && node.id !== parent.id && !store.ancestors(parent.id).includes(node.id))
            doc.moveNodes([node.id], { parentId: parent.id, pageId, index: Math.floor(random() * 3) });
        } else if (choice < 0.9) {
          const node = pick(all);
          if (node) doc.deleteNodes([node.id]);
        } else {
          const node = pick(all);
          if (node) doc.updateStyles(node.id, { left: Math.round(random() * 100) });
        }
      });
      // Several edits often land before the store's next turn: batches of one to three.
      if (random() < 0.5) await settle();
    }
    await settle();
    expectListsMatchDoc(store, pageId);
  });
});

describe("notifications per change", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("wakes subscribers once per transaction, however many nodes it changed", async () => {
    const { store, pageId } = setup();
    const ids =
      store.edit((doc) =>
        doc.insertSpecs(
          Array.from({ length: 20 }, (_, i) => ({ type: "rectangle" as const, name: `R${i}` })),
          { parentId: null, pageId },
        ),
      ) ?? [];
    await settle();
    const view = vi.fn();
    const off = store.subscribe(view);
    const nodeCalls = vi.fn();
    const offNode = store.subscribeNode(ids[0] as string, nodeCalls);
    store.edit((doc) => {
      for (const [i, id] of ids.entries()) doc.updateStyles(id, { left: i, top: i });
    });
    // Nothing is told while the change is still being applied.
    expect(view).not.toHaveBeenCalled();
    await settle();
    expect(view).toHaveBeenCalledTimes(1);
    expect(nodeCalls).toHaveBeenCalledTimes(1);
    off();
    offNode();
  });

  it("coalesces several transactions in one task into one notification", async () => {
    const { store, pageId } = setup();
    const [id] =
      store.edit((doc) => doc.insertSpecs([{ type: "rectangle", name: "R" }], { parentId: null, pageId })) ?? [];
    await settle();
    const view = vi.fn();
    const off = store.subscribe(view);
    const before = store.view.docTick;
    for (let i = 0; i < 10; i++) store.edit((doc) => doc.updateStyles(id as string, { left: i }));
    await settle();
    expect(view).toHaveBeenCalledTimes(1);
    expect(store.view.docTick).toBe(before + 1);
    off();
  });

  it("moves the layout tick for DOM readers once per frame, however many changes land in it", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const { store, pageId } = setup();
    const [id] =
      store.edit((doc) => doc.insertSpecs([{ type: "rectangle", name: "R" }], { parentId: null, pageId })) ?? [];
    await settle();
    for (const frame of frames.splice(0)) frame(0);
    const layoutTicks = vi.fn();
    const off = store.subscribeField("layoutTick", layoutTicks);
    for (let i = 0; i < 3; i++) {
      store.edit((doc) => doc.updateStyles(id as string, { left: i }));
      await settle();
    }
    // One move of the tick per change as it lands, and one more for the whole frame once it is drawn.
    expect(layoutTicks).toHaveBeenCalledTimes(3);
    for (const frame of frames.splice(0)) frame(16);
    expect(layoutTicks).toHaveBeenCalledTimes(4);
    off();
  });
});

describe("boxes from the model", () => {
  it("places top-level and absolutely placed layers without the DOM, and keeps them until an edit moves them", async () => {
    const { store, pageId } = setup();
    const [board] =
      store.edit((doc) =>
        doc.insertSpecs(
          [
            {
              type: "frame",
              name: "Board",
              styles: { left: 100, top: 50, width: 400, height: 300 },
              children: [
                {
                  type: "rectangle",
                  name: "Placed",
                  styles: { position: "absolute", left: 10, top: 20, width: 30, height: 40 },
                },
                { type: "text", name: "Flow", text: "hi" },
              ],
            },
          ],
          { parentId: null, pageId },
        ),
      ) ?? [];
    await settle();
    const [placed, flow] = store.childIds(board as string) as [string, string];
    expect(store.rect(board as string)).toEqual({ x: 100, y: 50, width: 400, height: 300 });
    expect(store.rect(placed)).toEqual({ x: 110, y: 70, width: 30, height: 40 });
    // A layer in the flow needs the DOM, which this test has none of.
    expect(store.rect(flow)).toBeNull();
    store.edit((doc) => doc.updateStyles(placed, { left: 15 }));
    await settle();
    expect(store.rect(placed)).toEqual({ x: 115, y: 70, width: 30, height: 40 });
    store.edit((doc) => doc.updateStyles(board as string, { left: 0 }));
    await settle();
    expect(store.rect(placed)).toEqual({ x: 15, y: 70, width: 30, height: 40 });
    // A border on the parent pushes placed children in: only the DOM knows by how much.
    store.edit((doc) => doc.updateStyles(board as string, { borderWidth: "2px", borderStyle: "solid" }));
    await settle();
    expect(store.rect(placed)).toBeNull();
  });

  it("moves an artboard's content version with every edit inside it, and no other artboard's", async () => {
    const { store, pageId } = setup();
    const [a, b] =
      store.edit((doc) =>
        doc.insertSpecs(
          [
            { type: "frame", name: "A", children: [{ type: "rectangle", name: "R" }] },
            { type: "frame", name: "B" },
          ],
          { parentId: null, pageId },
        ),
      ) ?? [];
    await settle();
    const inside = store.childIds(a as string)[0] as string;
    const va = store.layout.version(a as string);
    const vb = store.layout.version(b as string);
    store.edit((doc) => doc.updateStyles(inside, { backgroundColor: "#ff0000" }));
    await settle();
    expect(store.layout.version(a as string)).toBe(va + 1);
    expect(store.layout.version(b as string)).toBe(vb);
  });
});
