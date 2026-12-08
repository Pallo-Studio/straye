import { describe, expect, it } from "vitest";
import type { Peer } from "../presence";
import {
  agentNames,
  clusterRects,
  EDGE,
  layoutWorkingTags,
  TAG_HEIGHT,
  titleBox,
  type WorkingFrame,
  type WorkingTag,
  workingLabels,
} from "./working-tags";

const agent = (clientId: number, nodeIds: string[], name = "Straye"): Peer => ({
  clientId,
  state: { user: { id: `agent:${clientId}`, name, color: "#6d5bd0", kind: "agent" }, working: { nodeIds } },
});

const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

const overlaps = (a: WorkingTag, b: WorkingTag) =>
  a.right - a.width < b.right &&
  b.right - b.width < a.right &&
  a.top < b.top + TAG_HEIGHT &&
  b.top < a.top + TAG_HEIGHT;

describe("working tag names", () => {
  it("numbers agents that share a name, in client id order, and leaves a lone name alone", () => {
    const names = agentNames([agent(30, ["a"]), agent(10, ["b"]), agent(20, ["c"]), agent(5, ["d"], "Codex")]);
    expect([...names].sort((a, b) => a[0] - b[0])).toEqual([
      [5, { name: "Codex" }],
      [10, { name: "Straye", number: 1 }],
      [20, { name: "Straye", number: 2 }],
      [30, { name: "Straye", number: 3 }],
    ]);
  });

  it("does not count an idle agent or a person when numbering", () => {
    const person = agent(1, ["a"]);
    person.state.user.kind = "person";
    expect([...agentNames([person, agent(2, []), agent(3, ["b"])])]).toEqual([[3, { name: "Straye" }]]);
  });

  it("says who is working in a sentence, and shortly for narrow frames", () => {
    const straye = (number?: number) => ({ name: "Straye", ...(number ? { number } : {}) });
    expect(workingLabels([straye()])).toEqual({ full: "Straye is working", short: "Straye" });
    expect(workingLabels([straye(2), straye(4)])).toEqual({
      full: "Straye 2 and 4 are working",
      short: "Straye 2 and 4",
    });
    expect(workingLabels([{ name: "Codex" }, straye(1), straye(3)]).full).toBe("Codex and Straye 1, 3 are working");
    expect(workingLabels([1, 2, 3, 4, 6].map(straye))).toEqual({
      full: "Straye 1–4 and 6 are working",
      short: "Straye 1–4 and 6",
    });
    const many = [1, 2, 3, 4, 5, 6, 7].map(straye);
    expect(workingLabels(many)).toEqual({ full: "7 agents are working", short: "7 agents" });
  });
});

describe("working tag layout", () => {
  it("clusters nested and adjacent frames and keeps distant ones apart", () => {
    const clusters = clusterRects([
      rect(0, 0, 400, 300),
      rect(20, 20, 100, 100),
      rect(410, 0, 200, 200),
      rect(2000, 0, 100, 100),
    ]);
    expect(clusters).toEqual([
      { bound: rect(0, 0, 610, 300), members: [0, 1, 2] },
      { bound: rect(2000, 0, 100, 100), members: [3] },
    ]);
  });

  it("gives a cluster of nested and adjacent frames one tag, not one per frame", () => {
    const frames: WorkingFrame[] = [
      { clientId: 1, rect: rect(100, 100, 400, 300) },
      { clientId: 1, rect: rect(120, 140, 200, 100) },
      { clientId: 1, rect: rect(510, 100, 300, 300) },
    ];
    const tags = layoutWorkingTags(frames, [agent(1, ["outer", "inner", "next"])]);
    expect(tags).toHaveLength(1);
    expect(tags[0]).toMatchObject({ label: "Straye is working", right: 810, top: 76 });
  });

  it("names every agent on shared frames in one tag instead of a pile of tags", () => {
    const peers = [agent(1, ["a"]), agent(2, ["a", "b"]), agent(3, ["b"])];
    const frames: WorkingFrame[] = [
      { clientId: 1, rect: rect(100, 200, 400, 300) },
      { clientId: 2, rect: rect(100, 200, 400, 300) },
      { clientId: 2, rect: rect(120, 240, 200, 100) },
      { clientId: 3, rect: rect(120, 240, 200, 100) },
    ];
    expect(layoutWorkingTags(frames, peers).map((tag) => tag.label)).toEqual(["Straye 1, 2 and 3 are working"]);
  });

  it("shortens the tag of frames too narrow for the sentence", () => {
    const peers = [agent(1, ["a"]), agent(2, ["a"])];
    const frames: WorkingFrame[] = [
      { clientId: 1, rect: rect(100, 200, 60, 40) },
      { clientId: 2, rect: rect(100, 200, 60, 40) },
    ];
    expect(layoutWorkingTags(frames, peers).map((tag) => tag.label)).toEqual(["Straye 1 and 2"]);
  });

  it("stacks the tags of separate clusters that would land on each other", () => {
    // A frame nested low in a big one is its own cluster only if far from the big one's edge: here two clusters,
    // the second's tag landing on the first's.
    const peers = [agent(1, ["a"]), agent(2, ["b"])];
    const frames: WorkingFrame[] = [
      { clientId: 1, rect: rect(100, 200, 300, 10) },
      { clientId: 2, rect: rect(200, 240, 200, 100) },
    ];
    const tags = layoutWorkingTags(frames, peers);
    expect(tags).toHaveLength(2);
    expect(overlaps(tags[0] as WorkingTag, tags[1] as WorkingTag)).toBe(false);
  });

  it("stacks downward when stacking up would leave the top of the canvas", () => {
    const peers = [agent(1, ["a"]), agent(2, ["b"])];
    const frames: WorkingFrame[] = [
      { clientId: 1, rect: rect(100, 30, 300, 100) },
      { clientId: 2, rect: rect(430, 40, 20, 20) },
    ];
    const [first, second] = layoutWorkingTags(frames, peers);
    expect(first).toMatchObject({ label: "Straye 1 is working", top: 6 });
    expect(second).toMatchObject({ label: "Straye 2", top: 16 + TAG_HEIGHT + 4 });
  });

  it("at low zoom, merges a row of small frames into one tag", () => {
    const frames: WorkingFrame[] = [0, 1, 2, 3].map((i) => ({ clientId: 1, rect: rect(100 + i * 50, 100, 40, 30) }));
    expect(layoutWorkingTags(frames, [agent(1, ["a", "b", "c", "d"])])).toHaveLength(1);
  });

  it("keeps clear of a frame's title, rising above it rather than covering it", () => {
    const frame = rect(100, 200, 140, 100);
    const title = titleBox(frame, "Artboard 3");
    const [tag] = layoutWorkingTags([{ clientId: 1, rect: frame }], [agent(1, ["a"])], [title]);
    expect(tag?.label).toBe("Straye is working");
    expect(tag?.top).toBe(200 - 24 - TAG_HEIGHT - 4);
    // A wide frame leaves the tag beside its title, where it was.
    const wide = rect(100, 200, 600, 100);
    const [beside] = layoutWorkingTags(
      [{ clientId: 1, rect: wide }],
      [agent(1, ["a"])],
      [titleBox(wide, "Artboard 3")],
    );
    expect(beside?.top).toBe(176);
  });

  it("pins a tag whose frame runs off the left of the canvas to the edge", () => {
    const [tag] = layoutWorkingTags([{ clientId: 1, rect: rect(-200, 100, 240, 100) }], [agent(1, ["a"])]);
    expect(tag?.pinned).toBe(true);
    expect((tag?.right ?? 0) - (tag?.width ?? 0)).toBe(EDGE);
  });
});
