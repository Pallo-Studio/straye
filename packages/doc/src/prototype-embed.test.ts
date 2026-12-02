import { describe, expect, it } from "vitest";
import { CanvasDoc, Refusal } from "./doc";
import { normalizeEmbed } from "./embed";
import { toJsx } from "./export";
import { setInteractions } from "./prototype";
import {
  cleanAction,
  cleanTrigger,
  type Interaction,
  interactionTargets,
  renameTargets,
  triggerKey,
  triggerLabel,
} from "./prototype-model";

// The prototype's side of Rive embeds (embed.ts): the embedEvent trigger, an event the embed reports by name, and the
// setEmbedInput action, which sets or fires one of its state machine inputs.

const ASSET = "https://convex.test/assets/assets/file1/0123456789abcdef01234567.riv";

function site() {
  const doc = new CanvasDoc();
  const pageId = doc.ensurePage();
  const home = doc.createArtboard(pageId, { name: "Home", styles: { width: 800, height: 600 } });
  const done = doc.createArtboard(pageId, { name: "Done", styles: { width: 800, height: 600 } });
  const [player, button] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Player",
        styles: { width: 500, height: 500 },
        embed: normalizeEmbed({ asset: ASSET, stateMachine: "State Machine 1" }),
      },
      { type: "frame", name: "Play", styles: { width: 120, height: 40 } },
    ],
    { parentId: home },
  ) as [string, string];
  return { doc, pageId, home, done, player, button };
}

const instant = { type: "instant", duration: 0, easing: "linear" } as const;

describe("the embedEvent trigger", () => {
  it("names the event, and is told apart from other events", () => {
    expect(cleanTrigger({ type: "embedEvent", name: "playbackEvent" })).toEqual({
      type: "embedEvent",
      name: "playbackEvent",
    });
    expect(() => cleanTrigger({ type: "embedEvent" })).toThrow(/needs the event's name/);
    expect(triggerKey({ type: "embedEvent", name: "a" })).not.toBe(triggerKey({ type: "embedEvent", name: "b" }));
    expect(triggerLabel({ type: "embedEvent", name: "playbackEvent" })).toBe("On playbackEvent");
  });

  it("goes only on the layer holding the embed", () => {
    const { doc, player, button, done } = site();
    const navigate = { type: "navigate", destinationId: done, transition: instant };
    const [interaction] = setInteractions(doc, player, [
      { trigger: { type: "embedEvent", name: "playbackEvent" }, actions: [navigate] },
    ]);
    expect(interaction?.trigger).toEqual({ type: "embedEvent", name: "playbackEvent" });
    expect(doc.node(player)?.interactions).toHaveLength(1);
    expect(() =>
      setInteractions(doc, button, [{ trigger: { type: "embedEvent", name: "playbackEvent" }, actions: [navigate] }]),
    ).toThrow(Refusal);
  });
});

describe("the setEmbedInput action", () => {
  it("sets a number or boolean, or fires a trigger with no value", () => {
    expect(cleanAction({ type: "setEmbedInput", targetId: "p", input: "volume", value: "60" })).toEqual({
      type: "setEmbedInput",
      targetId: "p",
      input: "volume",
      value: 60,
    });
    expect(cleanAction({ type: "setEmbedInput", targetId: "p", input: "isPlaying", value: "true" })).toMatchObject({
      value: true,
    });
    expect(cleanAction({ type: "setEmbedInput", targetId: "p", input: "nextTrackTrig" })).toEqual({
      type: "setEmbedInput",
      targetId: "p",
      input: "nextTrackTrig",
    });
    expect(() => cleanAction({ type: "setEmbedInput", input: "volume" })).toThrow(/needs a targetId/);
    expect(() => cleanAction({ type: "setEmbedInput", targetId: "p" })).toThrow(/needs the input's name/);
    // Text is a Spline variable's value; a Rive target refuses it (setInteractions, below).
    expect(cleanAction({ type: "setEmbedInput", targetId: "p", input: "x", value: "loud" })).toMatchObject({
      value: "loud",
    });
    expect(() => cleanAction({ type: "setEmbedInput", targetId: "p", input: "x", value: { a: 1 } })).toThrow(
      /number, true or false, or text/,
    );
  });

  it("targets a layer with an embed in the same top-level frame", () => {
    const { doc, pageId, player, button, home } = site();
    const set = (targetId: string) =>
      setInteractions(doc, button, [
        { trigger: { type: "click" }, actions: [{ type: "setEmbedInput", targetId, input: "isPlaying", value: true }] },
      ]);
    expect(set(player)[0]?.actions[0]).toEqual({
      type: "setEmbedInput",
      targetId: player,
      input: "isPlaying",
      value: true,
    });
    expect(() => set(home)).toThrow(/has no embed/);
    expect(() => set("nope")).toThrow(/No node nope/);
    const elsewhere = doc.createArtboard(pageId, { name: "Elsewhere" });
    const [other] = doc.insertSpecs([{ type: "frame", name: "Other", embed: normalizeEmbed({ asset: ASSET }) }], {
      parentId: elsewhere,
    }) as [string];
    expect(() => set(other)).toThrow(/same top-level frame/);
  });

  it("follows its target when the frame is copied, and counts it among the interaction's targets", () => {
    const { doc, player, button, home } = site();
    setInteractions(doc, button, [
      { trigger: { type: "click" }, actions: [{ type: "setEmbedInput", targetId: player, input: "nextTrackTrig" }] },
    ]);
    const interactions = doc.node(button)?.interactions as Interaction[];
    expect(interactionTargets(interactions)).toEqual([player]);
    const renamed = renameTargets(interactions, (id) => (id === player ? "copy" : id));
    expect(renamed[0]?.actions[0]).toMatchObject({ targetId: "copy" });
    const copy = doc.duplicateNodes([home]).ids[0] as string;
    const [copiedPlayer, copiedButton] = doc.childIds(copy) as [string, string];
    expect(doc.node(copiedButton)?.interactions?.[0]?.actions[0]).toMatchObject({ targetId: copiedPlayer });
  });

  it("is noted in copied code, which can't play it", () => {
    const { doc, player, button, home } = site();
    setInteractions(doc, button, [
      {
        trigger: { type: "click" },
        actions: [{ type: "setEmbedInput", targetId: player, input: "isPlaying", value: true }],
      },
    ]);
    expect(toJsx(doc, [home])).toContain("Play: on click, set embed input isPlaying on Player");
  });
});
