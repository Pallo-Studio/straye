import { CanvasDoc } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type RoomCall, runRoomTool } from "./room-tools";

// The component tools, and the core tools on instances, against a real Y.Doc.

function setup() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: { userId: "agent:key1" } });
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId, { name: "Board", styles: { width: 600, height: 400 } });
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
  return { outcome, text, json: json as Record<string, any> | null, isError: !!outcome.result?.isError };
}

async function button(doc: CanvasDoc, board: string) {
  const written = await run(doc, "write_html", {
    targetNodeId: board,
    mode: "insert-children",
    html: '<div layer-name="Button" style="display:flex;gap:8px;padding:12px;background:#296FF0"><div layer-name="Label" style="color:#fff">Get started</div></div>',
  });
  const created = (written.json?.createdNodes ?? []) as { id: string }[];
  const [main, label] = created.map((node) => node.id) as [string, string];
  return { main, label };
}

describe("component tools", () => {
  it("makes a component, lists it and places instances an agent can override", async () => {
    const { doc, board } = setup();
    const { main, label } = await button(doc, board);
    const made = await run(doc, "create_component", { nodeIds: [main], description: "Primary action" });
    expect(made.json).toMatchObject({ componentId: main, name: "Button", component: "Component", wrapped: false });
    expect(made.outcome.wrote).toBe(true);

    const listed = await run(doc, "list_components", {});
    expect(listed.json?.components).toEqual([
      expect.objectContaining({ componentId: main, name: "Button", description: "Primary action", instanceCount: 0 }),
    ]);

    const placed = await run(doc, "create_instance", { componentId: main, parentId: board });
    const inst = placed.json?.id as string;
    expect(placed.json).toMatchObject({ component: "Instance", componentId: main, childIds: [`${inst};${label}`] });

    const set = await run(doc, "set_instance_overrides", {
      instanceId: inst,
      overrides: [
        { nodeId: label, text: "Buy now", styles: { color: "#000" } },
        { styles: { backgroundColor: "#111" } },
      ],
    });
    expect(set.isError).toBe(false);
    expect(set.json?.overrides).toEqual({ [label]: { text: "Buy now", styles: { color: "#000" } } });
    expect(doc.node(`${inst};${label}`)).toMatchObject({ text: "Buy now", styles: { color: "#000" } });
    expect(doc.node(inst)?.styles.backgroundColor).toBe("#111");
  });

  it("lets the core tools read and override instances, and refuses write_html into one with a way out", async () => {
    const { doc, board } = setup();
    const { main, label } = await button(doc, board);
    await run(doc, "create_component", { nodeIds: [main] });
    const inst = (await run(doc, "create_instance", { componentId: main, parentId: board })).json?.id as string;
    const layer = `${inst};${label}`;

    const tree = await run(doc, "get_tree_summary", { nodeId: inst });
    expect(tree.json?.summary).toContain(`Instance "Button" (${inst})`);
    expect(tree.json?.summary).toContain(`Text "Label" (${layer})`);

    const info = await run(doc, "get_node_info", { nodeId: inst });
    expect(info.json).toMatchObject({ component: "Instance", componentId: main, componentName: "Button" });

    await run(doc, "update_styles", { updates: [{ nodeIds: [layer], styles: { fontSize: 20 } }] });
    await run(doc, "set_text_content", { updates: [{ nodeId: layer, textContent: "Hello" }] });
    expect(doc.rawNode(inst)?.instance?.overrides[label]).toEqual({ text: "Hello", styles: { fontSize: "20px" } });
    expect(doc.node(label)?.text).toBe("Get started");

    const refused = await run(doc, "write_html", { targetNodeId: inst, mode: "insert-children", html: "<div>x</div>" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/is an instance of "Button".*set_instance_overrides.*detach_instance/);
    const inside = await run(doc, "write_html", { targetNodeId: layer, mode: "replace", html: "<div>x</div>" });
    expect(inside.text).toMatch(/is a layer inside an instance of "Button"/);
    const deleted = await run(doc, "delete_nodes", { nodeIds: [layer] });
    expect(deleted.text).toMatch(/Hide it with set_instance_overrides/);

    const jsx = await run(doc, "get_jsx", { nodeId: board, format: "inline-styles" });
    expect(jsx.text).toContain("function Button(");
    expect(jsx.text).toContain('<Button label="Hello" labelFontSize="20px" />');
  });

  it("lets agents make slots, fill them with write_html, and see them in summaries and code", async () => {
    const { doc, board } = setup();
    const written = await run(doc, "write_html", {
      targetNodeId: board,
      mode: "insert-children",
      html: '<div layer-name="Card" style="display:flex;flex-direction:column"><div layer-name="Title">Plan</div><div layer-name="Body" style="display:flex"><div layer-name="Hint">Default</div></div></div>',
    });
    const [main, , body] = ((written.json?.createdNodes ?? []) as { id: string }[]).map((node) => node.id) as [
      string,
      string,
      string,
    ];
    await run(doc, "create_component", { nodeIds: [main] });
    const slots = await run(doc, "set_slots", { updates: [{ nodeId: body, name: "Children" }] });
    expect(slots.json?.updates).toEqual([{ nodeId: body, slot: { name: "Children" } }]);
    const listed = await run(doc, "list_components", {});
    expect(listed.json?.components[0].slots).toEqual([{ id: body, name: "Children" }]);
    const inst = (await run(doc, "create_instance", { componentId: main, parentId: board })).json?.id as string;
    const filled = await run(doc, "write_html", {
      targetNodeId: `${inst};${body}`,
      mode: "insert-children",
      html: '<div layer-name="Price">$24</div>',
    });
    expect(filled.isError).toBe(false);
    const tree = await run(doc, "get_tree_summary", { nodeId: inst });
    expect(tree.json?.summary).toContain(`Frame "Body" (${inst};${body}) ?×? [slot]`);
    expect(tree.json?.summary).toContain('"$24"');
    const jsx = await run(doc, "get_jsx", { nodeId: inst, format: "inline-styles" });
    expect(jsx.text).toContain("function Card({ children, style }: CardProps)");
    expect(jsx.text).toContain("$24");
    const cleared = await run(doc, "set_instance_overrides", {
      instanceId: inst,
      overrides: [{ nodeId: body, reset: true }],
    });
    expect(cleared.isError).toBe(false);
    expect((await run(doc, "get_tree_summary", { nodeId: inst })).json?.summary).toContain('"Default"');
  });

  it("detaches instances and switches variants by name", async () => {
    const { doc, board } = setup();
    const { main } = await button(doc, board);
    await run(doc, "create_component", { nodeIds: [main] });
    const inst = (await run(doc, "create_instance", { componentId: main, parentId: board })).json?.id as string;
    const detached = await run(doc, "detach_instance", { nodeIds: [inst, "nope"] });
    expect(detached.json?.detached).toEqual([{ nodeId: inst, childIds: doc.rawChildIds(inst) }]);
    expect(detached.json?.errors).toHaveLength(1);
    expect(doc.node(inst)?.instance).toBeUndefined();

    const bad = await run(doc, "set_instance_overrides", { instanceId: inst, variant: { Size: "Large" } });
    expect(bad.text).toMatch(/is not an instance/);
    const missing = await run(doc, "create_instance", { componentId: "nothing" });
    expect(missing.text).toMatch(/Component not found/);
  });
});
