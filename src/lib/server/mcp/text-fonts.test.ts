import { readFileSync } from "node:fs";
import { CanvasDoc, paths } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type RoomCall, runRoomTool } from "./room-tools";
import { type FontSources, outlineTextInWorker } from "./text-fonts";

// Text outlined in the Worker, with Geist (a variable font, as the editor loads it) read from node_modules as a
// team upload, and no network: any Google request fails the test.

const geist = readFileSync(
  new URL("../../../../node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2", import.meta.url),
);
const sources: FontSources = {
  teamFonts: [
    { family: "Geist", weight: 400, style: "normal", url: "/assets/fonts/team/aaaaaaaaaaaaaaaaaaaaaaaa.woff2" },
  ],
  readAsset: async (key) =>
    key === "fonts/team/aaaaaaaaaaaaaaaaaaaaaaaa.woff2"
      ? geist.buffer.slice(geist.byteOffset, geist.byteOffset + geist.byteLength)
      : null,
  fetch: (async () => {
    throw new Error("no network in tests");
  }) as unknown as typeof fetch,
};

function setup() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  const pageId = doc.ensurePage();
  const board = doc.createNode(
    { type: "frame", name: "Board", styles: { left: 0, top: 0, width: 400, height: 300, fontFamily: "Geist" } },
    { parentId: null, pageId },
  );
  return { doc, board };
}

describe("outline text in the Worker", () => {
  it("lays a line out with the font's advances and metrics, in the layer's colour", async () => {
    const { doc, board } = setup();
    const text = doc.createNode(
      { type: "text", text: "Hi", styles: { position: "absolute", left: 10, top: 10, fontSize: 40, color: "#ff0000" } },
      { parentId: board },
    );
    const outline = await outlineTextInWorker(doc, text, sources);
    expect(outline.fill).toBe("#ff0000");
    const bounds = paths.pathBounds(paths.parsePath(outline.d));
    // H and i: two glyphs (the i has its dot), all inside the box the text takes.
    expect(paths.parsePath(outline.d).length).toBe(3);
    const box = bounds as paths.Box;
    expect(box.x).toBeGreaterThan(0);
    expect(box.x + box.width).toBeLessThanOrEqual(outline.box.width);
    expect(box.y + box.height).toBeLessThan(outline.box.height);
    // Geist's normal line height at 40 px (ascent, descent and line gap from the font).
    expect(outline.box.height).toBeGreaterThan(40);
    expect(outline.box.height).toBeLessThan(60);
  });

  it("wraps at the box's width, keeps line breaks, and aligns lines", async () => {
    const { doc, board } = setup();
    const one = doc.createNode(
      { type: "text", text: "Wide words", styles: { position: "absolute", fontSize: 20, lineHeight: "30px" } },
      { parentId: board },
    );
    const wrapped = doc.createNode(
      {
        type: "text",
        text: "Wide words\nnext",
        styles: { position: "absolute", fontSize: 20, lineHeight: "30px", width: 60, textAlign: "center" },
      },
      { parentId: board },
    );
    const single = await outlineTextInWorker(doc, one, sources);
    expect(single.box.height).toBe(30);
    const many = await outlineTextInWorker(doc, wrapped, sources);
    // "Wide" and "words" don't fit on one 60 px line; the break in the text starts a third.
    expect(many.box).toMatchObject({ width: 60, height: 90 });
    const lines = paths.parsePath(many.d).map((subpath) => paths.pathBounds([subpath]) as paths.Box);
    const third = lines.filter((box) => box.y > 60);
    const thirdLeft = Math.min(...third.map((box) => box.x));
    const thirdRight = Math.max(...third.map((box) => box.x + box.width));
    // Centred: the same room either side.
    expect(Math.abs(thirdLeft - (60 - thirdRight))).toBeLessThan(2.5);
  });

  it("draws a variable WOFF2 upload at the weight asked for", async () => {
    const { doc, board } = setup();
    const stem = async (weight: number) => {
      const id = doc.createNode(
        { type: "text", text: "l", styles: { position: "absolute", fontSize: 200, fontWeight: weight } },
        { parentId: board },
      );
      const outline = await outlineTextInWorker(doc, id, sources);
      return (paths.pathBounds(paths.parsePath(outline.d)) as paths.Box).width;
    };
    const regular = await stem(400);
    const bold = await stem(800);
    // Geist's l at 200 px: a thin stem at 400, a much thicker one at 800.
    expect(regular).toBeGreaterThan(10);
    expect(bold).toBeGreaterThan(regular * 1.4);
  });

  it("reads an upload by its URL where the asset origins aren't known (the local MCP server)", async () => {
    // An origin no env var names, as the CLI sees a hosted deployment's font URLs.
    const url = "https://assets.example.test/fonts/team/bbbbbbbbbbbbbbbbbbbbbbbb.woff2";
    const read: string[] = [];
    const byUrl: FontSources = {
      teamFonts: [{ family: "Geist", weight: 400, style: "normal", url }],
      readUrl: async (asked) => {
        read.push(asked);
        return asked === url ? geist.buffer.slice(geist.byteOffset, geist.byteOffset + geist.byteLength) : null;
      },
      fetch: sources.fetch,
    };
    const { doc, board } = setup();
    const id = doc.createNode(
      { type: "text", text: "Custom", styles: { position: "absolute", fontSize: 40 } },
      { parentId: board },
    );
    const outline = await outlineTextInWorker(doc, id, byUrl);
    expect(read).toEqual([url]);
    expect(outline.d.length).toBeGreaterThan(20);
  });

  it("says which characters its font can't draw", async () => {
    const { doc, board } = setup();
    const text = doc.createNode(
      { type: "text", text: "Snow ☃", styles: { position: "absolute" } },
      { parentId: board },
    );
    await expect(outlineTextInWorker(doc, text, sources)).rejects.toThrow(/no glyph for "☃"/);
  });
});

describe("boolean_nodes with text", () => {
  const call = (args: Record<string, unknown>): RoomCall => ({
    tool: "boolean_nodes",
    args,
    file: { id: "file1", name: "Demo" },
    focus: null,
    origin: "https://canvas.test",
  });

  it("outlines text from its font and combines it", async () => {
    const { doc, board } = setup();
    const plate = doc.createNode(
      {
        type: "rectangle",
        styles: { position: "absolute", left: 0, top: 0, width: 200, height: 80, backgroundColor: "#111111" },
      },
      { parentId: board },
    );
    const word = doc.createNode(
      { type: "text", text: "GO", styles: { position: "absolute", left: 20, top: 10, fontSize: 48 } },
      { parentId: board },
    );
    const outcome = await runRoomTool(doc, call({ nodeIds: [plate, word], operation: "subtract" }), {
      outlineText: (d, id) => outlineTextInWorker(d, id, sources),
    });
    expect(outcome.result?.isError).toBeFalsy();
    const [group] = doc.childIds(board);
    const node = doc.requireNode(group as string);
    expect(node.boolean?.op).toBe("subtract");
    const children = doc.childIds(node.id).map((id) => doc.requireNode(id));
    expect(children.map((child) => child.type)).toEqual(["rectangle", "svg"]);
    expect(doc.has(word)).toBe(false);
    // The letters are holes in the plate: G and O both cut out, O with its counter left standing.
    expect(paths.parsePath(node.svg?.match(/ d="([^"]*)"/)?.[1] ?? "").length).toBeGreaterThan(2);
  });

  it("outlines formatted runs in their own sizes and colours, a path per colour", async () => {
    const { doc, board } = setup();
    const plain = doc.createNode(
      { type: "text", text: "Go now", styles: { position: "absolute", fontSize: 20, color: "#111111" } },
      { parentId: board },
    );
    const rich = doc.createNode(
      {
        type: "text",
        runs: [{ text: "Go " }, { text: "now", styles: { color: "#ff0000", fontSize: "40px" } }],
        styles: { position: "absolute", fontSize: 20, color: "#111111" },
      },
      { parentId: board },
    );
    const one = await outlineTextInWorker(doc, plain, sources);
    const two = await outlineTextInWorker(doc, rich, sources);
    expect(one.layers).toBeUndefined();
    expect(two.layers?.map((layer) => layer.fill)).toEqual(["#111111", "#ff0000"]);
    // The larger run makes the line wider and taller than the plain one.
    expect(two.box.width).toBeGreaterThan(one.box.width);
    expect(two.box.height).toBeGreaterThan(one.box.height);
    const red = paths.pathBounds(paths.parsePath(two.layers?.[1]?.d ?? "")) as paths.Box;
    expect(red.height).toBeGreaterThan(20);
  });

  it("outlines list items indented behind their markers", async () => {
    const { doc, board } = setup();
    const plain = doc.createNode(
      { type: "text", text: "Go\nNow", styles: { position: "absolute", fontSize: 20 } },
      { parentId: board },
    );
    const listed = doc.createNode(
      {
        type: "text",
        runs: [
          { text: "Go" },
          { text: "\n", block: { list: "ordered" } },
          { text: "Now" },
          { text: "", block: { list: "ordered" } },
        ],
        styles: { position: "absolute", fontSize: 20 },
      },
      { parentId: board },
    );
    const one = await outlineTextInWorker(doc, plain, sources);
    const two = await outlineTextInWorker(doc, listed, sources);
    // The markers ("1." and "2.") add glyphs, and the words move right by the marker's box (1.5em).
    expect(paths.parsePath(two.d).length).toBeGreaterThan(paths.parsePath(one.d).length + 3);
    expect(two.box.width).toBeGreaterThanOrEqual(one.box.width + 29);
    expect(two.box.height).toBeCloseTo(one.box.height, 0);
  });

  it("refuses text when the Worker can't load fonts, before changing anything", async () => {
    const { doc, board } = setup();
    const plate = doc.createNode(
      { type: "rectangle", styles: { position: "absolute", width: 10, height: 10 } },
      { parentId: board },
    );
    const word = doc.createNode({ type: "text", text: "A", styles: { position: "absolute" } }, { parentId: board });
    const outcome = await runRoomTool(doc, call({ nodeIds: [plate, word], operation: "union" }));
    expect(outcome.result?.isError).toBe(true);
    expect(doc.has(word)).toBe(true);
  });
});
