import { iconSpec, type NodeSpec, type Placement } from "@straye/doc";
import type { IconHit } from "../../lib/icons/search";
import { contentOrigin, flexDrop, frameAt } from "../canvas/layout";
import type { EditorStore } from "../store";

// Where an icon from the library lands. A click puts it in the selected frame (at the end of a flex frame, in the
// middle of any other), or right after the selected layer, or in the middle of the view; a drag puts it where it is
// dropped, like a component from Assets. The new icon is selected, so several clicks line icons up one after another.

/** The drag payload an icon carries to the canvas: JSON of the hit and the panel's settings. */
export const ICON_DRAG = "application/x-straye-icon";

export type IconStyle = { size: number; strokeWidth: number; color: string };

function specFor(hit: IconHit, style: IconStyle): NodeSpec {
  return iconSpec({ ...hit, size: style.size, strokeWidth: style.strokeWidth, color: style.color });
}

function insert(
  store: EditorStore,
  spec: NodeSpec,
  placement: Placement,
  at?: { left: number; top: number },
): string | null {
  const styles = { ...(spec.styles ?? {}), ...(at ? { left: at.left, top: at.top, position: "absolute" } : {}) };
  // A top-level icon sits on the canvas without position: absolute (top-level nodes are always placed).
  if (placement.parentId === null && at) delete styles.position;
  store.checkpoint();
  const id = store.edit((doc) => doc.createNode({ ...spec, styles }, placement));
  store.checkpoint();
  if (id) store.select([id]);
  return id ?? null;
}

/** Inserts an icon by the selection, or in the middle of the view. */
export function insertIcon(store: EditorStore, hit: IconHit, style: IconStyle): string | null {
  const spec = specFor(hit, style);
  const first = store.node(store.view.selection[0] ?? "");
  if (first && !first.source) {
    if (first.type === "frame" && !first.instance) {
      if (store.isFlexParent(first.id)) return insert(store, spec, { parentId: first.id });
      const rect = store.rect(first.id);
      const at = rect
        ? { left: Math.round(rect.width / 2 - style.size / 2), top: Math.round(rect.height / 2 - style.size / 2) }
        : { left: 0, top: 0 };
      return insert(store, spec, { parentId: first.id }, at);
    }
    if (first.parentId !== null) {
      const siblings = store.childIds(first.parentId);
      if (store.isFlexParent(first.parentId))
        return insert(store, spec, { parentId: first.parentId, index: siblings.indexOf(first.id) + 1 });
      const left = Number.parseFloat(first.styles.left ?? "0") + (store.rect(first.id)?.width ?? 0) + 8;
      const top = Number.parseFloat(first.styles.top ?? "0");
      return insert(store, spec, { parentId: first.parentId }, { left: Math.round(left), top: Math.round(top) });
    }
  }
  const box = store.viewport?.getBoundingClientRect();
  const centre = box ? store.toWorld(box.left + box.width / 2, box.top + box.height / 2) : { x: 0, y: 0 };
  return insert(
    store,
    spec,
    { parentId: null, pageId: store.view.pageId },
    { left: Math.round(centre.x - style.size / 2), top: Math.round(centre.y - style.size / 2) },
  );
}

/** Inserts an icon where it was dropped: into the frame under the pointer, or on the canvas. */
export function dropIcon(store: EditorStore, hit: IconHit, style: IconStyle, clientX: number, clientY: number) {
  const spec = specFor(hit, style);
  const world = store.toWorld(clientX, clientY);
  const target = frameAt(store, clientX, clientY, new Set());
  const half = style.size / 2;
  if (target && store.isFlexParent(target))
    return insert(store, spec, { parentId: target, index: flexDrop(store, target, world, new Set()).index });
  if (target) {
    const origin = contentOrigin(store, target) ?? { x: 0, y: 0 };
    return insert(
      store,
      spec,
      { parentId: target },
      {
        left: Math.round(world.x - origin.x - half),
        top: Math.round(world.y - origin.y - half),
      },
    );
  }
  return insert(
    store,
    spec,
    { parentId: null, pageId: store.view.pageId },
    { left: Math.round(world.x - half), top: Math.round(world.y - half) },
  );
}
