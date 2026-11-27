import { describe, expect, it } from "vitest";
import { pdfOrder, printTimeout } from "./browser";
import { imagePdf, printSheets } from "./pdf";

describe("imagePdf", () => {
  it("writes one page per picture with a cross-reference table that points at each object", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const bytes = imagePdf([
      { jpeg, pixelWidth: 200, pixelHeight: 100, width: 100, height: 50 },
      { jpeg, pixelWidth: 20, pixelHeight: 20, width: 10, height: 10 },
    ]);
    const text = new TextDecoder("latin1").decode(bytes);
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    expect(text).toContain("/Count 2");
    expect(text).toContain("/MediaBox [0 0 75 37.5]");
    const xref = Number(/startxref\n(\d+)/.exec(text)?.[1]);
    expect(text.slice(xref, xref + 4)).toBe("xref");
    const offsets = Array.from(text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm), (m) => Number(m[1]));
    offsets.forEach((offset, i) => {
      expect(text.slice(offset, offset + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
    });
  });
});

describe("pdfOrder", () => {
  it("orders pages in rows by top edge, then left to right", () => {
    const at = (id: string, x: number, y: number) => ({ id, rect: { x, y, width: 100, height: 100 } });
    const ordered = pdfOrder([at("c", 0, 500), at("b", 300, 10), at("a", 0, 0)]);
    expect(ordered.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  });
});

describe("printSheets", () => {
  it("sizes each page to its node and shifts the copy so the node sits at the top left", () => {
    const [first, second] = printSheets([
      { id: "a", rect: { x: 0, y: 0, width: 1440, height: 988 } },
      { id: "b", rect: { x: 1520, y: 0, width: 1440, height: 1024 } },
    ]);
    expect(first?.pageRule).toBe("@page p0 { size: 1440px 988px; margin: 0; }");
    expect(second?.pageRule).toBe("@page p1 { size: 1440px 1024px; margin: 0; }");
    expect(second?.sheetStyle).toContain("page: p1;");
    expect(second?.sheetStyle).toContain("width: 1440px; height: 1024px;");
    expect(second?.copyStyle).toBe("position: absolute; left: -1520px; top: 0px;");
    expect([first?.nodeId, second?.nodeId]).toEqual(["a", "b"]);
  });

  it("contains each sheet strictly, so the other artboards in its copy can't widen the printed layout", () => {
    // Without it Chromium printed two side by side 1440 artboards at two thirds of their size (prod, 2026-10-01).
    for (const sheet of printSheets([{ id: "a", rect: { x: 0, y: 0, width: 480, height: 320 } }]))
      expect(sheet.sheetStyle).toContain("contain: strict;");
  });
});

describe("printTimeout", () => {
  it("gives a combined PDF more time the more pages it has, within a cap", () => {
    expect(printTimeout(1)).toBe(12_000);
    expect(printTimeout(11)).toBe(17_000);
    expect(printTimeout(500)).toBe(30_000);
  });
});
