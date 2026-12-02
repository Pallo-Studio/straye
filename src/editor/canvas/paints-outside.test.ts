import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { EditorStore, type Rect } from "../store";
import { type BoardPlan, planBoards } from "./board-plan";
import { paintedExtent, planExtent } from "./paints-outside";

const BOARD = { left: "3000px", top: "0px", width: "1440px", height: "900px" };

function artboard(
  rootStyles: Record<string, string>,
  childStyles: Record<string, string>,
  child: { type: "frame" | "text"; text?: string } = { type: "frame" },
) {
  const store = new EditorStore(new Y.Doc(), { readOnly: false });
  const pageId = store.doc.ensurePage();
  const [id] = store.doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Board",
        styles: { ...BOARD, ...rootStyles },
        children: [{ ...child, name: "Child", styles: childStyles }],
      },
    ],
    { parentId: null, pageId },
  );
  if (!id) throw new Error("Missing artboard");
  return { store, id };
}

const FAR_CHILD = { position: "absolute", left: "-2900px", top: "100px", width: "200px", height: "200px" };

describe("where an artboard paints", () => {
  it("takes in a layer placed far outside an unclipped artboard", () => {
    const { store, id } = artboard({}, FAR_CHILD);
    expect(paintedExtent(store, id)).toEqual({ box: { x: 100, y: 0, width: 4340, height: 900 }, spills: true });
  });

  it("is the artboard's box when it clips", () => {
    const { store, id } = artboard({ overflow: "hidden" }, FAR_CHILD);
    expect(paintedExtent(store, id)).toEqual({ box: { x: 3000, y: 0, width: 1440, height: 900 }, spills: false });
  });

  it("is the artboard's box for layers placed inside it", () => {
    const { store, id } = artboard(
      {},
      { position: "absolute", left: "40px", top: "40px", width: "72px", height: "40px" },
    );
    expect(paintedExtent(store, id)).toEqual({ box: { x: 3000, y: 0, width: 1440, height: 900 }, spills: false });
  });

  it("is unknown when a layer with no box is placed past the artboard's edge", () => {
    // The reviewer's case: the text sizes itself, so only the DOM knows its box, and its corner is outside.
    const { store, id } = artboard({ left: "-3000px" }, { position: "absolute", left: "3100px", top: "10px" });
    expect(paintedExtent(store, id)).toBeNull();
    const inside = artboard({ left: "-3000px" }, { position: "absolute", left: "100px", top: "10px" });
    expect(paintedExtent(inside.store, inside.id)?.spills).toBe(false);
  });

  it("takes in the most room placed text that sizes itself can cover", () => {
    // Round 3's case: the text starts inside a far-off artboard and runs on past its edge.
    const { store, id } = artboard(
      { left: "-4000px", width: "100px", height: "100px" },
      { position: "absolute", left: "50px", top: "0px", fontSize: "200px", whiteSpace: "nowrap" },
      { type: "text", text: "Long text that starts inside an artboard" },
    );
    const extent = paintedExtent(store, id);
    expect(extent?.spills).toBe(true);
    expect((extent?.box.x ?? 0) + (extent?.box.width ?? 0)).toBeGreaterThan(0);
  });

  it("bounds text with no width as unwrapped, and counts tracking in ems", () => {
    // Round 5's cases: default white-space (pre-wrap) still draws max-content, and 1em tracking doubles the width.
    const wrapped = artboard(
      { left: "-6000px", width: "100px", height: "100px" },
      { position: "absolute", left: "50px", top: "0px", fontSize: "200px" },
      { type: "text", text: "Long text that starts inside an artboard ".repeat(3) },
    );
    const right = (extent: ReturnType<typeof paintedExtent>) => (extent?.box.x ?? 0) + (extent?.box.width ?? 0);
    expect(right(paintedExtent(wrapped.store, wrapped.id))).toBeGreaterThan(6056);
    const tracked = artboard(
      { left: "-6000px", width: "100px", height: "100px" },
      { position: "absolute", left: "50px", top: "0px", fontSize: "200px", whiteSpace: "nowrap", letterSpacing: "1em" },
      { type: "text", text: "W".repeat(20) },
    );
    expect(right(paintedExtent(tracked.store, tracked.id))).toBeGreaterThan(2005);
  });

  it("is unknown when placed text gives no size in pixels", () => {
    const { store, id } = artboard(
      {},
      { position: "absolute", left: "50px", top: "0px", fontSize: "2rem" },
      { type: "text", text: "Hello" },
    );
    expect(paintedExtent(store, id)).toBeNull();
  });

  it("is unknown while a layer that may land outside has no box", () => {
    const { store, id } = artboard({}, { transform: "translateX(-3000px)" });
    expect(paintedExtent(store, id)).toBeNull();
    const margin = artboard({}, { marginLeft: "-3000px" });
    expect(paintedExtent(margin.store, margin.id)).toBeNull();
  });

  it("keeps the reviewer's case live: the artboard is off screen, the layer it places is on screen", () => {
    const { store, id } = artboard({}, FAR_CHILD);
    const plan = planBoards({
      ids: [id],
      camera: { x: 0, y: 0, zoom: 1 },
      viewport: { width: 1000, height: 800 },
      boxOf: (board) => paintedExtent(store, board)?.box ?? null,
      active: new Set(),
      pictureOf: () => undefined,
      still: () => true,
      previous: null,
    });
    expect(plan.live.has(id)).toBe(true);
    // Its own box alone would have culled it.
    const culled = planBoards({
      ids: [id],
      camera: { x: 0, y: 0, zoom: 1 },
      viewport: { width: 1000, height: 800 },
      boxOf: (board) => store.rect(board),
      active: new Set(),
      pictureOf: () => undefined,
      still: () => true,
      previous: null,
    });
    expect(culled.live.has(id)).toBe(false);
  });
});

describe("when where an artboard paints is read again", () => {
  it("moves the layout's geometry when boxes are dropped without an edit (fonts, the preview, tokens)", () => {
    const { store } = artboard({}, FAR_CHILD);
    const before = store.layout.geometry;
    store.set({ preview: store.view.preview === "dark" ? "light" : "dark" });
    expect(store.layout.geometry).toBe(before + 1);
    store.set((view) => ({ layoutTick: view.layoutTick + 1 }));
    expect(store.layout.geometry).toBe(before + 2);
  });
});

describe("an artboard only the DOM can place, while the DOM lags the camera", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /**
   * The phone case: an artboard off to the side holding a turned layer, whose box only the DOM gives, and a canvas
   * whose DOM hasn't caught up with the camera yet. Mounting it puts fake elements in the store, at its true boxes.
   */
  function offscreenTurned() {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const pageId = store.doc.ensurePage();
    const [id] = store.doc.insertSpecs(
      [
        {
          type: "frame",
          name: "Main",
          styles: { left: "900px", top: "0px", width: "180px", height: "90px" },
          children: [
            {
              type: "rectangle",
              name: "Turned",
              styles: { position: "absolute", left: "20px", top: "20px", width: "60px", height: "30px" },
            },
          ],
        },
      ],
      { parentId: null, pageId },
    ) as [string];
    const [turned] = store.childIds(id) as [string];
    store.doc.setTransform([turned], { rotate: 10 });
    const element = (box: Rect) =>
      ({
        isConnected: true,
        offsetParent: {},
        getBoundingClientRect: () => ({ left: box.x, top: box.y, ...box }),
      }) as unknown as HTMLElement;
    store.viewport = element({ x: 0, y: 0, width: 390, height: 844 });
    const mount = (mounted: boolean) => {
      if (!mounted) return store.elements.clear();
      store.elements.set(id, element({ x: 900, y: 0, width: 180, height: 90 }));
      store.elements.set(turned, element({ x: 916, y: 13, width: 68, height: 44 }));
    };
    const runFrame = () => {
      for (const callback of frames.splice(0)) callback(0);
    };
    // A camera move: the DOM shows the old camera until the next frame.
    while (frames.length) runFrame();
    store.layout.domStale();
    return { store, id, mount, runFrame };
  }

  /** The plan read again after each render, as useSyncExternalStore does within one task, mounting what it says. */
  function renders(store: EditorStore, id: string, mount: (mounted: boolean) => void, extent: typeof planExtent) {
    let wakes = 0;
    const wake = () => wakes++;
    let previous: BoardPlan | null = null;
    const live: boolean[] = [];
    for (let render = 0; render < 6; render++) {
      const plan = planBoards({
        ids: [id],
        camera: { x: 0, y: 0, zoom: 1 },
        viewport: { width: 390, height: 844 },
        boxOf: (board) => extent(store, board, wake)?.box ?? null,
        active: new Set(),
        pictureOf: () => undefined,
        still: () => false,
        previous,
      });
      previous = plan;
      live.push(plan.live.has(id));
      mount(plan.live.has(id));
    }
    return { live, wakes: () => wakes };
  }

  it("keeps it mounted until the DOM has caught up, instead of mounting and unmounting it every render", () => {
    const { store, id, mount, runFrame } = offscreenTurned();
    // What the plan did before: a box read from the stale DOM, which isn't kept, decided the next render.
    const before = renders(store, id, mount, (s, board) => paintedExtent(s, board));
    expect(before.live).toEqual([true, false, true, false, true, false]);
    mount(false);
    const after = renders(store, id, mount, planExtent);
    expect(after.live).toEqual([true, true, true, true, true, true]);
    // The plan is read again once, on the frame the DOM catches up in.
    expect(after.wakes()).toBe(0);
    runFrame();
    expect(after.wakes()).toBe(1);
  });

  it("measures it once the DOM has caught up, keeps that box, and culls it for good", () => {
    const { store, id, mount, runFrame } = offscreenTurned();
    renders(store, id, mount, planExtent);
    runFrame();
    expect(store.layout.fresh(id)).toBe(true);
    const settled = renders(store, id, mount, planExtent);
    // Measured while mounted, then culled; the box it was culled on is kept, so it stays culled once unmounted.
    expect(settled.live).toEqual([false, false, false, false, false, false]);
    expect(planExtent(store, id, () => {})?.box).toEqual({ x: 900, y: 0, width: 180, height: 90 });
  });
});
