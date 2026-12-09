import type { EditorStore } from "../store";
import { CAMERA_SETTLE_MS } from "./board-plan";

// Covering an artboard (board-plan.ts covered): while the camera moves at low zoom, an artboard someone else is in is
// drawn from its picture, and its own element stays mounted but isn't laid out or painted (app.css
// [data-board-covered]: content-visibility and visibility hidden). content-visibility hidden gives the element size
// containment, so it keeps the box it had through --board-cover-size (contain-intrinsic-size) instead of collapsing to
// nothing when it hugs its content; the layout cache keeps no box read from it meanwhile and reads it all again once
// it is uncovered.

/** The artboards covered on each store now: a root element registered meanwhile is covered as it mounts. */
const coveredIds = new WeakMap<EditorStore, Set<string>>();

/** Whether an artboard is covered now. */
export function isCovered(store: EditorStore, id: string): boolean {
  return coveredIds.get(store)?.has(id) ?? false;
}

/** Covers exactly `ids` (live artboards); every other artboard covered before is uncovered. */
export function coverBoards(store: EditorStore, ids: Iterable<string>) {
  const next = new Set(ids);
  const before = coveredIds.get(store) ?? new Set<string>();
  for (const id of before) if (!next.has(id)) setCovered(store, id, false);
  for (const id of next) setCovered(store, id, true);
  coveredIds.set(store, next);
}

/** Covers or uncovers one artboard's element, if it is mounted. Called again with the same state, does nothing. */
export function setCovered(store: EditorStore, id: string, covered: boolean) {
  const element = store.elements.get(id);
  if (!covered) {
    store.layout.cover(id, false);
    if (!element?.hasAttribute("data-board-covered")) return;
    element.removeAttribute("data-board-covered");
    element.style.removeProperty("--board-cover-size");
    return;
  }
  if (!element || element.hasAttribute("data-board-covered")) return;
  // Its box as it is drawn now, before its layers stop being laid out.
  const box = store.rect(id);
  if (!box?.width || !box.height) return;
  element.style.setProperty("--board-cover-size", `${box.width}px ${box.height}px`);
  element.setAttribute("data-board-covered", "");
  store.layout.cover(id, true);
}

/**
 * Whether the camera is moving or a page has just opened, which is when artboards are covered: from a pan, zoom or
 * page switch until CAMERA_SETTLE_MS after the last of them. Only a camera that actually moved counts: following
 * someone sets an equal camera on each of their pointer updates. `changed` is called when it starts and stops.
 */
export function watchMotion(store: EditorStore, changed: () => void): { moving: () => boolean; off: () => void } {
  let moving = false;
  let rest: ReturnType<typeof setTimeout> | null = null;
  let last = store.view.camera;
  const move = () => {
    moving = true;
    if (rest) clearTimeout(rest);
    rest = setTimeout(() => {
      rest = null;
      moving = false;
      changed();
    }, CAMERA_SETTLE_MS);
    changed();
  };
  const offCamera = store.subscribeField("camera", () => {
    const next = store.view.camera;
    if (next.x === last.x && next.y === last.y && next.zoom === last.zoom) return;
    last = next;
    move();
  });
  let page = store.view.pageId;
  const offPage = store.subscribeField("pageId", () => {
    if (store.view.pageId === page) return;
    page = store.view.pageId;
    move();
  });
  return {
    moving: () => moving,
    off: () => {
      offCamera();
      offPage();
      if (rest) clearTimeout(rest);
      rest = null;
      moving = false;
    },
  };
}
