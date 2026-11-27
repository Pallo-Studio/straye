import {
  addVariant,
  combineAsVariants,
  createComponent,
  createInstance,
  insertDetached,
  isVirtualId,
  mainOf,
  matchingLayers,
  type Placement,
  resetOverrides,
  setSlot,
} from "@straye/doc";
import { revealNode, wrapInFrame, zoomToSelection } from "./actions";
import { contentOrigin, flexDrop, frameAt } from "./canvas/layout";
import type { EditorStore } from "./store";

// Component commands for the editor (the doc side is @straye/doc's component-ops.ts): Ctrl Alt K, Ctrl Alt B, go to
// main, select matching layers, variants, and placing components from the Assets tab.

/** Ctrl Alt K: a selected frame becomes a main component; anything else is wrapped in a frame first. */
export function createComponentFromSelection(store: EditorStore) {
  const ids = store.doc.roots(store.view.selection);
  if (!ids.length) return;
  const only = ids.length === 1 ? store.node(ids[0]) : null;
  store.checkpoint();
  if (only && only.type === "frame" && !only.instance && !only.source && !only.componentSet) {
    store.edit((doc) => createComponent(doc, [only.id]));
    store.checkpoint();
    store.notify?.(`Made ${only.name} a component`);
    return;
  }
  // Wrapping comes first, so a refused component (inside another one) leaves nothing behind but that frame,
  // which undo takes away with it.
  const id = wrapInFrame(store, { name: "Component", andThen: (doc, frameId) => createComponent(doc, [frameId]) });
  if (id) store.notify?.("Made a component");
}

/** Ctrl Alt B: detaches the selected instances into plain layers. */
export function detachSelection(store: EditorStore) {
  const ids = store.view.selection.filter((id) => store.node(id)?.instance);
  if (!ids.length) return;
  const nested = ids.filter(isVirtualId);
  if (nested.length === ids.length) {
    store.notify?.("Detach the outer instance first: this one is part of another instance.");
    return;
  }
  store.checkpoint();
  store.edit((doc) => {
    for (const id of ids) if (!isVirtualId(id)) doc.detach(id);
  });
  store.checkpoint();
  store.select(ids.filter((id) => !isVirtualId(id)));
}

/** Resets the selected instances' overrides, or one layer's inside an instance. */
export function resetSelection(store: EditorStore, field?: string) {
  const ids = store.view.selection.filter((id) => store.node(id)?.instance || isVirtualId(id));
  if (!ids.length) return;
  store.checkpoint();
  store.edit((doc) => {
    for (const id of ids) resetOverrides(doc, id, field);
  });
  store.checkpoint();
}

/** Selects a layer's main (or the main's matching layer), or opens the library file it comes from. */
export function goToMain(store: EditorStore, id: string) {
  const main = mainOf(store.doc, id);
  if (!main) return;
  if (main.library) {
    window.open(`/file/${main.library}`, "_blank", "noopener");
    return;
  }
  const node = store.node(main.nodeId);
  // A paged file's main can sit on another page: the shell's index says which, and that page opens.
  const elsewhere = node ? null : store.shell?.main(main.nodeId);
  if (elsewhere) {
    revealNode(store, main.nodeId, elsewhere.pageId);
    return;
  }
  if (!node) {
    store.notify?.("The main component isn't in this file anymore.");
    return;
  }
  store.setPage(node.pageId);
  store.select([node.id]);
  zoomToSelection(store);
}

/** Ctrl Alt A on a component: every instance of it, or the same layer in every instance. */
export function selectMatchingLayers(store: EditorStore) {
  const [first] = store.view.selection;
  if (!first) return;
  const ids = matchingLayers(store.doc, first).filter((id) => store.node(id)?.pageId === store.view.pageId);
  if (ids.length) store.select(ids);
}

export function combineSelectionAsVariants(store: EditorStore) {
  const ids = store.view.selection;
  store.checkpoint();
  const set = store.edit((doc) => combineAsVariants(doc, ids));
  store.checkpoint();
  if (set) store.select([set]);
}

export function addVariantTo(store: EditorStore, id: string) {
  store.checkpoint();
  const added = store.edit((doc) => addVariant(doc, id));
  store.checkpoint();
  if (added) store.select([added]);
}

/**
 * Drops a component from the Assets tab at a client point: into the frame under it (at the pointer, or in the flow
 * of a flex frame), or onto the page. `detached` (Alt) inserts plain layers instead of an instance.
 */
export function placeComponent(store: EditorStore, ref: string, clientX: number, clientY: number, detached: boolean) {
  const world = store.toWorld(clientX, clientY);
  const target = frameAt(store, clientX, clientY, new Set());
  let placement: Placement;
  let at: { left?: number; top?: number } = {};
  if (target && store.isLayoutParent(target)) {
    placement = { parentId: target, index: flexDrop(store, target, world, new Set()).index };
  } else if (target) {
    const origin = contentOrigin(store, target) ?? { x: 0, y: 0 };
    placement = { parentId: target };
    at = { left: Math.round(world.x - origin.x), top: Math.round(world.y - origin.y) };
  } else {
    placement = { parentId: null, pageId: store.view.pageId };
    at = { left: Math.round(world.x), top: Math.round(world.y) };
  }
  store.checkpoint();
  const id = store.edit((doc) =>
    detached ? insertDetached(doc, ref, placement, at) : createInstance(doc, ref, placement, at),
  );
  store.checkpoint();
  if (id) store.select([id]);
}

/** Puts a component in the middle of the view (Enter or a click on an asset, rather than a drag). */
export function placeComponentInView(store: EditorStore, ref: string, detached = false) {
  const viewport = store.viewport?.getBoundingClientRect();
  if (!viewport) return;
  const pageId = store.view.pageId;
  const world = store.toWorld(viewport.left + viewport.width / 2, viewport.top + viewport.height / 2);
  const placement: Placement = { parentId: null, pageId };
  const at = { left: Math.round(world.x), top: Math.round(world.y) };
  store.checkpoint();
  const id = store.edit((doc) =>
    detached ? insertDetached(doc, ref, placement, at) : createInstance(doc, ref, placement, at),
  );
  store.checkpoint();
  if (id) store.select([id]);
}

/** Makes frames in a main slots, or plain frames again when they all are slots already. */
export function toggleSlots(store: EditorStore, ids: string[]) {
  const off = ids.every((id) => store.node(id)?.slot);
  store.checkpoint();
  store.edit((doc) => setSlot(doc, ids, off ? null : {}));
  store.checkpoint();
}
