// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

// The live-scene cap in the player (spline-player.ts), while the runtime is still downloading the first time: a
// scene the plan drops before its runtime arrives must not start once it does.

const runtime = vi.hoisted(() => {
  let arrive: (module: unknown) => void = () => {};
  const download = new Promise((resolve) => {
    arrive = resolve;
  });
  class Application {
    isStopped = false;
    addEventListener() {}
    async load() {}
    setZoom() {}
    play() {}
    stop() {}
    dispose() {}
  }
  return { arrive: () => arrive({ Application }), download };
});
const watchers = vi.hoisted(() => new Map<Element, (visible: boolean) => void>());

vi.mock("./spline-runtime", () => ({
  loadSplineRuntime: () => runtime.download,
  prepareSplineCanvas: () => {},
  readSplineContents: () => ({ variables: {}, events: [] }),
  splineOptions: () => ({}),
}));
vi.mock("../motion/clock", () => ({
  motionClock: {
    playing: true,
    subscribe: () => () => {},
    watch: (element: Element, listener: (visible: boolean) => void) => {
      watchers.set(element, listener);
      return () => watchers.delete(element);
    },
  },
}));

const { splinePlayer } = await import("./spline-player");

describe("the Spline player's live-scene cap", () => {
  it("holds at four while the runtime is still downloading", async () => {
    const mounted = [1, 2, 3, 4, 5].map((n) => {
      const box = document.createElement("div");
      const handle = splinePlayer.mount(box, document.createElement("div"), `node${n}`);
      handle.update({ kind: "spline", scene: `https://a.test/${n}.splinecode` });
      watchers.get(box)?.(true);
      return handle;
    });
    // Five on screen and four places: a click on the fifth takes the last one's place before any runtime is in.
    mounted[4]?.play();
    runtime.arrive();
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Live scenes only: the capped layer's poster is a still, made off screen one at a time.
    expect(splinePlayer.stats).toMatchObject({ live: 4, capped: 1 });
    for (const handle of mounted) handle.dispose();
  });
});
