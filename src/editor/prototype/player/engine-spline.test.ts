// @vitest-environment happy-dom
import { CanvasDoc, normalizeEmbed, setInteractions } from "@straye/doc";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { rivePlayer } from "../../embeds/rive-player";
import { splinePlayer } from "../../embeds/spline-player";
import { PlayerEngine } from "./engine";

// The player's side of Spline embeds: a click's setEmbedInput sets a variable on the scene on screen or emits one of
// its events (through the shared Spline player, which plays it), and the scene's events run embedEvent triggers.

afterEach(() => {
  vi.restoreAllMocks();
});

function file() {
  const ydoc = new Y.Doc();
  const doc = new CanvasDoc(ydoc);
  const pageId = doc.ensurePage();
  const home = doc.createArtboard(pageId, { name: "Home", styles: { width: 800, height: 600 } });
  const done = doc.createArtboard(pageId, { name: "Done", styles: { width: 800, height: 600 } });
  const [scene, button] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Scene",
        embed: normalizeEmbed({ kind: "spline", scene: "https://x.test/scene.splinecode" }),
      },
      { type: "frame", name: "Grow" },
    ],
    { parentId: home },
  ) as [string, string];
  setInteractions(doc, button, [
    {
      trigger: { type: "click" },
      actions: [
        { type: "setEmbedInput", targetId: scene, input: "cubeScale", value: 3 },
        { type: "setEmbedInput", targetId: scene, input: "title", value: "Hello" },
      ],
    },
  ]);
  setInteractions(doc, scene, [
    {
      trigger: { type: "embedEvent", name: "mouseDown:Cube" },
      actions: [{ type: "navigate", destinationId: done, transition: { type: "instant" } }],
    },
  ]);
  return { ydoc, pageId, home, done, scene, button };
}

describe("Spline embeds in the player", () => {
  it("set the scene's variables on screen when a click runs setEmbedInput, or emit its events", () => {
    const { ydoc, pageId, home, scene, button } = file();
    const engine = new PlayerEngine(ydoc, pageId, home);
    const container = document.createElement("div");
    container.innerHTML = `<div data-node-id="${scene}"><div data-embed-layer data-embed-kind="spline"></div></div>`;
    const box = container.querySelector("[data-embed-layer]") as HTMLElement;
    engine.host = { container: () => container, snapshot: () => new Map(), scale: () => 1, viewport: () => null };
    const set = vi.spyOn(splinePlayer, "setInput").mockReturnValue(true);
    const rive = vi.spyOn(rivePlayer, "setInput");
    expect(engine.click([button], null)).toBe(true);
    expect(set).toHaveBeenNthCalledWith(1, box, "cubeScale", 3);
    expect(set).toHaveBeenNthCalledWith(2, box, "title", "Hello");
    expect(engine.setEmbedInput(scene, "mouseDown:Cube")).toBe(true);
    expect(set).toHaveBeenLastCalledWith(box, "mouseDown:Cube", undefined);
    expect(rive).not.toHaveBeenCalled();
    engine.dispose();
  });

  it("run embedEvent interactions for the scene's event on that object", () => {
    const { ydoc, pageId, home, done, scene } = file();
    const engine = new PlayerEngine(ydoc, pageId, home);
    expect(engine.embedEvent(scene, "mouseDown", null)).toBe(false);
    expect(engine.embedEvent(scene, "mouseDown:Sphere", null)).toBe(false);
    expect(engine.embedEvent(scene, "mouseDown:Cube", null)).toBe(true);
    expect(engine.view.screen.frameId).toBe(done);
    engine.dispose();
  });
});
