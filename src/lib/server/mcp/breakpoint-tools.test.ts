import { CanvasDoc } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type RoomCall, runRoomTool } from "./room-tools";

// The breakpoint tools, get_jsx's responsive option, and grid through write_html, against a real Y.Doc.

function setup() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: { userId: "agent:key1" } });
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId, {
    name: "Landing",
    styles: { width: 1440, height: "fit-content", left: 0, top: 0 },
  });
  return { doc, pageId, board };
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
  } catch {
    json = null;
  }
  // biome-ignore lint/suspicious/noExplicitAny: test results are read loosely, field by field.
  return { text, json: json as Record<string, any> | null, isError: !!outcome.result?.isError };
}

async function landing(doc: CanvasDoc, board: string) {
  const written = await run(doc, "write_html", {
    targetNodeId: board,
    mode: "insert-children",
    html: `<div layer-name="Cards" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px">
      <div layer-name="Card" style="grid-column: span 2; height: 200px">Wide</div>
      <div layer-name="Card" style="height: 200px">One</div>
    </div>`,
  });
  const [cards, wide] = ((written.json?.createdNodes ?? []) as { id: string }[]).map((node) => node.id) as [
    string,
    string,
  ];
  return { cards, wide };
}

describe("breakpoint tools", () => {
  it("write_html keeps grid, and create_breakpoint adds linked frames that list_breakpoints describes", async () => {
    const { doc, board } = setup();
    const { cards, wide } = await landing(doc, board);
    expect(doc.node(cards)?.styles).toMatchObject({
      display: "grid",
      gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    });
    expect(doc.node(wide)?.styles.gridColumn).toBe("span 2");

    const tablet = await run(doc, "create_breakpoint", { nodeId: board, width: 768 });
    expect(tablet.isError).toBe(false);
    expect(tablet.json).toMatchObject({ name: "Tablet", width: 768, baseId: board, media: "(width < 1200px)" });
    const phone = await run(doc, "create_breakpoint", { nodeId: tablet.json?.breakpointId, width: 390 });
    expect(phone.json).toMatchObject({ name: "Phone", media: "(width < 768px)" });

    const listed = await run(doc, "list_breakpoints", { nodeId: `${phone.json?.breakpointId};${wide}` });
    expect(listed.json?.frames.map((frame: { width: number }) => frame.width)).toEqual([1440, 768, 390]);

    const again = await run(doc, "create_breakpoint", { nodeId: board, width: 768 });
    expect(again.isError).toBe(true);
    expect(again.text).toContain("already starts at 768 px");
    expect(listed.json?.frames.map((frame: { range: string }) => frame.range)).toEqual([
      "1200 and up",
      "768 to 1199",
      "Up to 767",
    ]);
    // Ranges are editable on the base and on a breakpoint, and code follows them.
    const ranged = await run(doc, "set_breakpoint_overrides", { breakpointId: board, from: 1280 });
    expect(ranged.isError).toBe(false);
    const moved = await run(doc, "set_breakpoint_overrides", { breakpointId: tablet.json?.breakpointId, from: 800 });
    expect(moved.json?.applied).toEqual(["from"]);
    const after = await run(doc, "list_breakpoints", { nodeId: board });
    expect(after.json?.frames.map((frame: { media: string | null }) => frame.media)).toEqual([
      null,
      "(width < 1280px)",
      "(width < 800px)",
    ]);
    const wider = await run(doc, "create_breakpoint", { nodeId: board, width: 1920, from: 1600 });
    expect(wider.json).toMatchObject({ from: 1600, media: "(width >= 1600px)", range: "1600 and up" });
  });

  it("set_breakpoint_overrides changes styles, text and visibility per breakpoint, and resets them", async () => {
    const { doc, board } = setup();
    const { cards, wide } = await landing(doc, board);
    const phone = (await run(doc, "create_breakpoint", { nodeId: board, width: 390 })).json?.breakpointId as string;
    const set = await run(doc, "set_breakpoint_overrides", {
      breakpointId: phone,
      overrides: [
        { nodeId: cards, styles: { gridTemplateColumns: "minmax(0, 1fr)" } },
        { nodeId: `${phone};${wide}`, styles: { gridColumn: "auto" }, text: "Narrow" },
        { styles: { padding: 16 } },
      ],
    });
    expect(set.isError).toBe(false);
    expect(doc.node(`${phone};${cards}`)?.styles.gridTemplateColumns).toBe("minmax(0, 1fr)");
    expect(doc.node(`${phone};${wide}`)?.text).toBe("Narrow");
    expect(doc.node(phone)?.styles.padding).toBe("16px");
    expect(doc.node(cards)?.styles.gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
    expect(set.json?.overrides).toContainEqual({
      layer: cards,
      field: "styles.gridTemplateColumns",
      value: "minmax(0, 1fr)",
    });

    // The core tools write overrides on a breakpoint's layers too.
    await run(doc, "update_styles", { updates: [{ nodeIds: [`${phone};${wide}`], styles: { height: 120 } }] });
    expect(doc.node(`${phone};${wide}`)?.styles.height).toBe("120px");
    expect(doc.node(wide)?.styles.height).toBe("200px");

    await run(doc, "set_breakpoint_overrides", {
      breakpointId: phone,
      overrides: [{ nodeId: wide, text: null, hidden: true }],
    });
    expect(doc.node(`${phone};${wide}`)?.text).toBe("Wide");
    expect(doc.node(`${phone};${wide}`)?.hidden).toBe(true);

    const refused = await run(doc, "write_html", {
      targetNodeId: `${phone};${cards}`,
      mode: "insert-children",
      html: "<div>New</div>",
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("base design");

    await run(doc, "set_breakpoint_overrides", { breakpointId: phone, reset: true });
    expect(doc.rawNode(phone)?.breakpoint?.overrides).toEqual({});
  });

  it("get_jsx writes one responsive component on request", async () => {
    const { doc, board } = setup();
    const { cards } = await landing(doc, board);
    const phone = (await run(doc, "create_breakpoint", { nodeId: board, width: 390 })).json?.breakpointId as string;
    await run(doc, "set_breakpoint_overrides", {
      breakpointId: phone,
      overrides: [{ nodeId: cards, styles: { gridTemplateColumns: "minmax(0, 1fr)" } }],
    });
    const plain = await run(doc, "get_jsx", { nodeId: board });
    expect(plain.text).not.toContain("max-");
    const tailwind = await run(doc, "get_jsx", { nodeId: phone, responsive: true });
    expect(tailwind.text).toContain("export default function Landing()");
    expect(tailwind.text).toContain("grid-cols-3 max-[1200px]:grid-cols-[minmax(0,1fr)]");
    const inline = await run(doc, "get_jsx", { nodeId: board, responsive: true, format: "inline-styles" });
    expect(inline.text).toContain("@media (width < 1200px)");
    expect(inline.text).toContain("<style>{styles}</style>");
  });
});
