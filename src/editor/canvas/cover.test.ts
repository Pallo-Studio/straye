// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { EditorStore } from "../store";
import { CAMERA_SETTLE_MS } from "./board-plan";
import { coverBoards, isCovered, setCovered, watchMotion } from "./cover";

function board() {
  const store = new EditorStore(new Y.Doc(), { readOnly: false });
  const page = store.doc.ensurePage();
  store.setPage(page);
  const id = store.doc.createNode({ type: "frame", name: "Board" }, { parentId: null, pageId: page });
  const child = store.doc.createNode({ type: "frame", name: "Child" }, { parentId: id });
  const element = document.createElement("div");
  document.body.append(element);
  store.elements.set(id, element);
  return { store, id, child, element };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("covering an artboard", () => {
  it("keeps the box it had, and keeps no box read from its unlaid-out layers until it is uncovered", async () => {
    const { store, id, child, element } = board();
    store.layout.keep(id, { x: 0, y: 0, width: 400, height: 250 }, true);
    setCovered(store, id, true);
    expect(element.hasAttribute("data-board-covered")).toBe(true);
    // content-visibility hidden contains its size: without this, a board hugging its content would collapse.
    expect(element.style.getPropertyValue("--board-cover-size")).toBe("400px 250px");
    // An agent edits it while the camera moves: what the DOM says meanwhile (collapsed, out of date) isn't kept.
    store.doc.updateStyles(child, { height: "300px" });
    store.layout.keep(child, { x: 0, y: 0, width: 0, height: 0 }, false);
    store.layout.keep(id, { x: 0, y: 0, width: 400, height: 0 }, false);
    expect(store.layout.get(child)).toBeUndefined();
    expect(store.layout.fresh(id)).toBe(false);
    // Uncovered, everything in it is read again, and kept once the DOM is current.
    const geometry = store.layout.geometry;
    setCovered(store, id, false);
    expect(element.hasAttribute("data-board-covered")).toBe(false);
    expect(element.style.getPropertyValue("--board-cover-size")).toBe("");
    expect(store.layout.get(id)).toBeUndefined();
    expect(store.layout.geometry).toBeGreaterThan(geometry);
    expect(store.layout.fresh(id)).toBe(false);
    // Fresh again once the DOM has drawn it.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    expect(store.layout.fresh(id)).toBe(true);
    store.layout.keep(id, { x: 0, y: 0, width: 400, height: 300 }, false);
    expect(store.layout.get(id)?.height).toBe(300);
    store.detach();
  });

  it("covers only what has a box, uncovers what is no longer asked for, and covers a remounted element", () => {
    const { store, id, element } = board();
    // No box known: left drawn rather than collapsed.
    coverBoards(store, [id]);
    expect(element.hasAttribute("data-board-covered")).toBe(false);
    store.layout.keep(id, { x: 0, y: 0, width: 400, height: 250 }, true);
    coverBoards(store, [id]);
    expect(element.hasAttribute("data-board-covered")).toBe(true);
    // The root element is swapped while covered: the new one is covered as it registers (node-view.tsx).
    const next = document.createElement("div");
    store.elements.set(id, next);
    expect(isCovered(store, id)).toBe(true);
    setCovered(store, id, true);
    expect(next.hasAttribute("data-board-covered")).toBe(true);
    coverBoards(store, []);
    expect(next.hasAttribute("data-board-covered")).toBe(false);
    expect(isCovered(store, id)).toBe(false);
    store.detach();
  });
});

describe("when artboards are covered", () => {
  it("moves with the camera and a page switch, rests CAMERA_SETTLE_MS after, and ignores an equal camera", () => {
    vi.useFakeTimers();
    const { store } = board();
    // Whatever opening the page set off settles first.
    vi.advanceTimersByTime(1_000);
    const changed = vi.fn();
    const motion = watchMotion(store, changed);
    // Following someone sets an equal camera on each of their pointer updates: not a move.
    for (let i = 0; i < 5; i++) {
      store.set({ camera: { ...store.view.camera } });
      vi.advanceTimersByTime(CAMERA_SETTLE_MS / 2);
    }
    expect(motion.moving()).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    store.set({ camera: { x: 10, y: 0, zoom: 0.1 } });
    expect(motion.moving()).toBe(true);
    vi.advanceTimersByTime(CAMERA_SETTLE_MS - 1);
    store.set({ camera: { x: 10, y: 0, zoom: 0.1 } });
    vi.advanceTimersByTime(1);
    expect(motion.moving()).toBe(false);
    const page = store.doc.createPage("Other");
    store.setPage(page);
    expect(motion.moving()).toBe(true);
    // Let go mid-move: no timer left behind, and not moving.
    motion.off();
    expect(motion.moving()).toBe(false);
    const calls = changed.mock.calls.length;
    vi.advanceTimersByTime(CAMERA_SETTLE_MS * 2);
    expect(changed.mock.calls.length).toBe(calls);
    store.detach();
  });
});
