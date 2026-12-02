// @vitest-environment happy-dom
import { CanvasDoc, normalizeEmbed, setInteractions } from "@straye/doc";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { rivePlayer } from "../../embeds/rive-player";
import { PlayerEngine } from "./engine";

// The player's side of Rive embeds: a click's setEmbedInput reaches the layer's canvas on screen (through the shared
// Rive player, which plays it), and an event the embed reports runs the layer's embedEvent interactions.

afterEach(() => {
  vi.restoreAllMocks();
});

function file() {
  const ydoc = new Y.Doc();
  const doc = new CanvasDoc(ydoc);
  const pageId = doc.ensurePage();
  const home = doc.createArtboard(pageId, { name: "Home", styles: { width: 800, height: 600 } });
  const done = doc.createArtboard(pageId, { name: "Done", styles: { width: 800, height: 600 } });
  const [player, button] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Player",
        embed: normalizeEmbed({ asset: "https://x.test/a.riv", stateMachine: "State Machine 1" }),
      },
      { type: "frame", name: "Play" },
    ],
    { parentId: home },
  ) as [string, string];
  setInteractions(doc, button, [
    {
      trigger: { type: "click" },
      actions: [{ type: "setEmbedInput", targetId: player, input: "isPlaying", value: true }],
    },
  ]);
  setInteractions(doc, player, [
    {
      trigger: { type: "embedEvent", name: "playbackEvent" },
      actions: [{ type: "navigate", destinationId: done, transition: { type: "instant" } }],
    },
  ]);
  return { ydoc, pageId, home, done, player, button };
}

/** The screen as the stage draws it: the player's layer with its embed canvas. */
function screen(player: string) {
  const container = document.createElement("div");
  container.innerHTML = `<div data-node-id="${player}"><canvas data-embed-layer></canvas></div>`;
  return { container, canvas: container.querySelector("canvas") as HTMLCanvasElement };
}

describe("embeds in the player", () => {
  it("set an input of the embed on screen when a click runs setEmbedInput, or fire a trigger", () => {
    const { ydoc, pageId, home, player, button } = file();
    const engine = new PlayerEngine(ydoc, pageId, home);
    const { container, canvas } = screen(player);
    engine.host = { container: () => container, snapshot: () => new Map(), scale: () => 1, viewport: () => null };
    const set = vi.spyOn(rivePlayer, "setInput").mockReturnValue(true);
    expect(engine.click([button], null)).toBe(true);
    expect(set).toHaveBeenCalledWith(canvas, "isPlaying", true);
    expect(engine.setEmbedInput(player, "nextTrackTrig")).toBe(true);
    expect(set).toHaveBeenLastCalledWith(canvas, "nextTrackTrig", undefined);
    // Nothing to set on a layer with no embed showing.
    expect(engine.setEmbedInput(button, "isPlaying", true)).toBe(false);
    engine.dispose();
  });

  it("run the layer's embedEvent interactions when its embed reports that event", () => {
    const { ydoc, pageId, home, done, player } = file();
    const engine = new PlayerEngine(ydoc, pageId, home);
    expect(engine.embedEvent(player, "volumeAdjusted", null)).toBe(false);
    expect(engine.view.screen.frameId).toBe(home);
    expect(engine.embedEvent(player, "playbackEvent", null)).toBe(true);
    expect(engine.view.screen.frameId).toBe(done);
    engine.dispose();
  });
});
