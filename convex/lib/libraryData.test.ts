import type { NodeData } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { countComponents } from "./libraryData";

const node = (id: string, extra: Partial<NodeData> = {}) =>
  ({ id, type: "frame", name: id, styles: {}, parentId: null, ...extra }) as NodeData;

describe("library component counts", () => {
  it("counts a set of variants once, like the Publish dialog and Assets do", () => {
    const nodes = [
      node("set", { componentSet: {} }),
      ...["a", "b", "c", "d"].map((id) => node(id, { parentId: "set", component: {} })),
      node("card", { component: {} }),
      node("label", { parentId: "card", type: "text" }),
      node("hero", { component: {} }),
    ];
    expect(countComponents(nodes)).toBe(3);
  });
});
