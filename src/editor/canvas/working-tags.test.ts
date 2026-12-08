import { describe, expect, it } from "vitest";
import type { Peer } from "../presence";
import { agentLabels, clusterRects, EDGE, layoutWorkingTags, TAG_HEIGHT, type WorkingFrame } from "./working-tags";

const agent = (clientId: number, nodeIds: string[], name = "Straye"): Peer => ({
  clientId,
  state: { user: { id: `agent:${clientId}`, name, color: "#6d5bd0", kind: "agent" }, working: { nodeIds } },
});

const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

const overlaps = (a: { right: number; top: number; width: number }, b: { right: number; top: number; width: number }) =>
  a.right - a.width < b.right &&
  b.right - b.width < a.right &&
  a.top < b.top + TAG_HEIGHT &&
  b.top < a.top + TAG_HEIGHT;

describe("working tags", () => {
  it("numbers agents that share a name, in client id order, and leaves a lone name alone", () => {
    const labels = agentLabels([agent(30, ["a"]), agent(10, ["b"]), agent(20, ["c"]), agent(5, ["d"], "Codex")]);
    expect([...labels].sort((a, b) => a[0] - b[0])).toEqual([
      [5, "Codex"],
      [10, "Straye 1"],
      [20, "Straye 2"],
      [30, "Straye 3"],
    ]);
  });

  it("does not count an idle agent or a person when numbering", () => {
    const person = agent(1, ["a"]);
    person.state.user.kind = "person";
    expect([...agentLabels([person, agent(2, []), agent(3, ["b"])])]).toEqual([[3, "Straye"]]);
  });

  it("clusters nested and adjacent frames and keeps distant ones apart", () => {
    const bounds = clusterRects([
      rect(0, 0, 400, 300),
      rect(20, 20, 100, 100),
      rect(410, 0, 200, 200),
      rect(2000, 0, 100, 100),
    ]);
    expect(bounds).toEqual([rect(0, 0, 610, 300), rect(2000, 0, 100, 100)]);
  });

  it("gives one agent one tag for a cluster of nested and adjacent frames, not one per frame", () => {
    const peers = [agent(1, ["outer", "inner", "next"])];
    const frames: WorkingFrame[] = [
      { clientId: 1, rect: rect(100, 100, 400, 300) },
      { clientId: 1, rect: rect(120, 140, 200, 100) },
      { clientId: 1, rect: rect(510, 100, 300, 300) },
    ];
    const tags = layoutWorkingTags(frames, peers);
    expect(tags).toHaveLength(1);
    expect(tags[0]).toMatchObject({ label: "Straye is working", right: 810, top: 76 });
  });

  it("stacks the tags of several agents on the same frames instead of piling them up", () => {
    const peers = [agent(1, ["a"]), agent(2, ["a", "b"]), agent(3, ["b"]), agent(4, ["c"])];
    const frames: WorkingFrame[] = [
      { clientId: 1, rect: rect(100, 200, 400, 300) },
      { clientId: 2, rect: rect(100, 200, 400, 300) },
      { clientId: 2, rect: rect(120, 240, 200, 100) },
      { clientId: 3, rect: rect(120, 240, 200, 100) },
      { clientId: 4, rect: rect(320, 200, 180, 300) },
    ];
    const tags = layoutWorkingTags(frames, peers);
    expect(tags.map((tag) => tag.label).sort()).toEqual([
      "Straye 1 is working",
      "Straye 2 is working",
      "Straye 3 is working",
      "Straye 4 is working",
    ]);
    for (const [i, a] of tags.entries()) {
      for (const b of tags.slice(i + 1)) expect(overlaps(a, b), `${a.label} over ${b.label}`).toBe(false);
    }
    expect(Math.min(...tags.map((tag) => tag.top))).toBeGreaterThanOrEqual(0);
  });

  it("stacks downward when stacking up would leave the top of the canvas", () => {
    const peers = [agent(1, ["a"]), agent(2, ["a"])];
    const frames: WorkingFrame[] = [
      { clientId: 1, rect: rect(100, 30, 400, 300) },
      { clientId: 2, rect: rect(100, 30, 400, 300) },
    ];
    const [first, second] = layoutWorkingTags(frames, peers);
    expect(first?.top).toBe(6);
    expect(second?.top).toBe(6 + TAG_HEIGHT + 2);
  });

  it("at low zoom, merges a row of small frames into one tag per agent", () => {
    const peers = [agent(1, ["a", "b", "c", "d"])];
    const frames: WorkingFrame[] = [0, 1, 2, 3].map((i) => ({ clientId: 1, rect: rect(100 + i * 50, 100, 40, 30) }));
    expect(layoutWorkingTags(frames, peers)).toHaveLength(1);
  });
});

describe("working tags at the canvas edge", () => {
  it("pins a tag whose frame runs off the left of the canvas to the edge", () => {
    const [tag] = layoutWorkingTags([{ clientId: 1, rect: rect(-200, 100, 240, 100) }], [agent(1, ["a"])]);
    expect(tag?.pinned).toBe(true);
    expect((tag?.right ?? 0) - (tag?.width ?? 0)).toBe(EDGE);
  });
});
