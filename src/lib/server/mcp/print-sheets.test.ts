// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { layOutPrintSheets, printSheets } from "./pdf";

const rect = (x: number) => ({ x, y: 0, width: 100, height: 100 });

describe("layOutPrintSheets", () => {
  it("gives each printed page a copy of only the artboard its node is in", () => {
    globalThis.CSS ??= { escape: (value: string) => value } as unknown as typeof CSS;
    document.body.innerHTML = `<div id="world">${["a", "b", "c"]
      .map((id) => `<div data-node-id="${id}"><div data-node-id="${id}-child"></div></div>`)
      .join("")}</div>`;
    layOutPrintSheets(
      printSheets([
        { id: "a", rect: rect(0) },
        { id: "b-child", rect: rect(100) },
        { id: "missing", rect: rect(200) },
      ]),
    );
    expect(document.getElementById("world")).toBeNull();
    const copies = Array.from(document.querySelectorAll(".world"));
    expect(copies).toHaveLength(3);
    const tops = (copy: Element) => Array.from(copy.children, (child) => child.getAttribute("data-node-id"));
    expect(tops(copies[0] as Element)).toEqual(["a"]);
    // A nested node prints from its artboard.
    expect(tops(copies[1] as Element)).toEqual(["b"]);
    // A node that isn't on the page keeps the whole drawing, as before.
    expect(tops(copies[2] as Element)).toEqual(["a", "b", "c"]);
  });
});
