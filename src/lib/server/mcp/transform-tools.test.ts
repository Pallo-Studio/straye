import { CanvasDoc, nodeStyles } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type RoomCall, runRoomTool } from "./room-tools";

// 3D over MCP (@straye/doc transform.ts): set_transform_3d, update_styles' transform and scene3d, write_html's CSS 3D,
// and what get_node_info and get_computed_styles report, checked in the doc's data.

function setup() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: { userId: "agent:key1" } });
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId, { name: "Board", styles: { width: 400, height: 300 } });
  return { doc, board };
}

async function run(doc: CanvasDoc, tool: string, args: Record<string, unknown>) {
  const call: RoomCall = {
    tool,
    args,
    file: { id: "file1", name: "Demo" },
    focus: null,
    origin: "https://canvas.test",
  };
  const outcome = await runRoomTool(doc, call);
  const body = outcome.result?.content[0];
  const text = body?.type === "text" ? body.text : "";
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text);
  } catch {}
  // biome-ignore lint/suspicious/noExplicitAny: test results are read loosely.
  return { text, json: json as Record<string, any> | null, isError: !!outcome.result?.isError };
}

describe("set_transform_3d", () => {
  it("sets fields and a frame's camera, and answers with them", async () => {
    const { doc, board } = setup();
    const [card] = doc.writeHtml('<div style="width: 120px; height: 160px"></div>', { parentId: board });
    const { json, isError } = await run(doc, "set_transform_3d", {
      nodeIds: [card],
      transform: { rotateY: 35, backface: "hidden" },
    });
    expect(isError).toBe(false);
    expect(json?.updates).toEqual([{ nodeId: card, transform: { rotateY: 35, backface: "hidden" }, scene3d: {} }]);
    await run(doc, "set_transform_3d", { nodeIds: [board], scene3d: { perspective: 900, mode: "preserve" } });
    expect(doc.requireNode(board).scene3d).toEqual({ perspective: 900, mode: "preserve" });
    // Relative adds to what the layer has.
    await run(doc, "set_transform_3d", { nodeIds: [card], transform: { rotateY: 10, depth: 20 }, relative: true });
    expect(doc.requireNode(card as string).transform).toEqual({ rotateY: 45, depth: 20, backface: "hidden" });
  });

  it("refuses unknown fields and a camera on a layer that isn't a frame", async () => {
    const { doc, board } = setup();
    const [rect] = doc.writeHtml('<div style="width: 10px; height: 10px"></div>', { parentId: board });
    doc.updateStyles(rect as string, { backgroundColor: "red" });
    const bad = await run(doc, "set_transform_3d", { nodeIds: [rect], transform: { spin: 1 } });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/Unknown transform field: spin/);
    const text = doc.writeHtml("<p>Hi</p>", { parentId: board });
    const camera = await run(doc, "set_transform_3d", { nodeIds: text, scene3d: { perspective: 100 } });
    expect(camera.json?.errors?.[0]?.error).toMatch(/Only frames take scene3d/);
  });
});

describe("update_styles with 3D", () => {
  it("takes transform as CSS or as JSON fields, and scene3d as JSON", async () => {
    const { doc, board } = setup();
    const [face] = doc.writeHtml('<div style="width: 50px; height: 50px"></div>', { parentId: board });
    await run(doc, "update_styles", {
      updates: [{ nodeIds: [face], styles: { transform: "rotateX(20deg) translateZ(4px)" } }],
    });
    // A depth and a turn about X don't commute, so the order matters: translateZ came after, so it stays raw.
    expect(nodeStyles(doc.requireNode(face as string)).transform).toBe("rotateX(20deg) translateZ(4px)");
    await run(doc, "update_styles", {
      updates: [{ nodeIds: [face], styles: { transform: "translateZ(4px) rotateX(20deg)" } }],
    });
    expect(doc.requireNode(face as string).transform).toEqual({ depth: 4, rotateX: 20 });
    expect(doc.requireNode(face as string).styles.transform).toBeUndefined();
    await run(doc, "update_styles", {
      updates: [{ nodeIds: [face], styles: { transform: '{"rotateY":-30,"depth":null}' } }],
    });
    expect(doc.requireNode(face as string).transform).toEqual({ rotateX: 20, rotateY: -30 });
    await run(doc, "update_styles", {
      updates: [{ nodeIds: [board], styles: { scene3d: '{"perspective":700,"perspectiveOrigin":[0.5,0.2]}' } }],
    });
    expect(doc.requireNode(board).scene3d).toEqual({ perspective: 700, perspectiveOrigin: [0.5, 0.2] });
    const bad = await run(doc, "update_styles", { updates: [{ nodeIds: [board], styles: { scene3d: "{nope" } }] });
    expect(bad.isError).toBe(true);
  });
});

describe("write_html with CSS 3D", () => {
  it("parses transforms, origins, backfaces and a frame's perspective into the fields", async () => {
    const { doc, board } = setup();
    const { json } = await run(doc, "write_html", {
      targetNodeId: board,
      mode: "insert-children",
      html: `<div style="width: 200px; height: 200px; perspective: 800px; transform-style: preserve-3d">
        <div style="width: 100px; height: 100px; transform: rotateY(180deg); backface-visibility: hidden; transform-origin: left top"></div>
      </div>`,
    });
    const [scene, face] = ((json?.createdNodes ?? []) as { id: string }[]).map((entry) => entry.id);
    expect(doc.requireNode(scene as string).scene3d).toEqual({ perspective: 800, mode: "preserve" });
    expect(doc.requireNode(face as string).transform).toEqual({ rotateY: 180, backface: "hidden", origin: [0, 0] });

    const info = await run(doc, "get_node_info", { nodeId: face });
    expect(info.json?.transform).toEqual({ rotateY: 180, backface: "hidden", origin: [0, 0] });
    const computed = await run(doc, "get_computed_styles", { nodeIds: [face, scene] });
    expect(computed.json?.styles[face as string]).toMatchObject({
      transform: "rotateY(180deg)",
      transformOrigin: "0% 0%",
      backfaceVisibility: "hidden",
      transform3d: JSON.stringify({ rotateY: 180, origin: [0, 0], backface: "hidden" }),
    });
    expect(computed.json?.styles[scene as string]).toMatchObject({
      perspective: "800px",
      transformStyle: "preserve-3d",
    });
  });
});
