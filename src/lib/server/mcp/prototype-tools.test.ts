import { CanvasDoc, combineAsVariants, createComponent, createInstance } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type RoomCall, runRoomTool } from "./room-tools";
import { TOOL_DEFINITIONS } from "./tool-definitions";
import { validateArgs } from "./validate";

// The prototyping tools against a real Y.Doc: what agents write, what they read back, and what is refused.

function setup() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: { userId: "agent:key1" } });
  const pageId = doc.ensurePage();
  const home = doc.createArtboard(pageId, { name: "Home", styles: { width: 1440, height: 2000 } });
  const about = doc.createArtboard(pageId, { name: "About" });
  const menu = doc.createArtboard(pageId, { name: "Menu", styles: { width: 300, height: 600 } });
  const [nav, hero] = doc.insertSpecs(
    [
      { type: "frame", name: "Nav", children: [{ type: "text", name: "About link", text: "About" }] },
      { type: "frame", name: "Hero" },
    ],
    { parentId: home },
  ) as [string, string];
  const [link] = doc.childIds(nav) as [string];
  return { doc, pageId, home, about, menu, nav, hero, link };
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

const click = (destinationId: string) => [
  { trigger: { type: "click" }, actions: [{ type: "navigate", destinationId, transition: { type: "dissolve" } }] },
];

describe("set_interactions", () => {
  it("links a layer to a frame and reads back where it goes", async () => {
    const { doc, link, about } = setup();
    const set = await run(doc, "set_interactions", {
      fileId: "file1",
      updates: [{ nodeId: link, interactions: click(about) }],
    });
    expect(set.isError).toBe(false);
    expect(set.outcome.wrote).toBe(true);
    expect(set.outcome.touched).toHaveLength(1);
    expect(set.json?.updated[0].interactions[0].actions[0]).toMatchObject({
      type: "navigate",
      destinationId: about,
      destinationName: "About",
      transition: { type: "dissolve", duration: 300, easing: "easeOut" },
    });
    const read = await run(doc, "get_interactions", { fileId: "file1", nodeIds: [link] });
    expect(read.json?.nodes[0].interactions[0].trigger).toEqual({ type: "click" });
  });

  it("appends, sets scroll, flows and devices, and clears them", async () => {
    const { doc, link, about, menu, home, nav } = setup();
    await run(doc, "set_interactions", { fileId: "file1", updates: [{ nodeId: link, interactions: click(about) }] });
    const appended = await run(doc, "set_interactions", {
      fileId: "file1",
      updates: [
        {
          nodeId: link,
          append: true,
          interactions: [
            {
              trigger: { type: "hover" },
              actions: [{ type: "openOverlay", destinationId: menu, overlay: { position: "topRight" } }],
            },
          ],
        },
        { nodeId: nav, scroll: { position: "fixed" } },
        { nodeId: home, flowStart: { name: "Website" }, presentation: { device: "desktop" } },
      ],
    });
    expect(appended.isError).toBe(false);
    expect(doc.node(link)?.interactions?.map((interaction) => interaction.trigger.type)).toEqual(["click", "hover"]);
    expect(doc.node(nav)?.scroll).toEqual({ position: "fixed" });
    expect(doc.node(home)?.flowStart).toEqual({ name: "Website" });
    expect(doc.node(home)?.presentation).toEqual({ device: "desktop" });
    await run(doc, "set_interactions", {
      fileId: "file1",
      updates: [
        { nodeId: link, interactions: [] },
        { nodeId: home, flowStart: null, presentation: null },
      ],
    });
    expect(doc.node(link)?.interactions).toBeUndefined();
    expect(doc.node(home)?.flowStart).toBeUndefined();
  });

  it("refuses bad destinations per layer and writes nothing for them", async () => {
    const { doc, link, hero, about, nav } = setup();
    const result = await run(doc, "set_interactions", {
      fileId: "file1",
      updates: [
        // The interaction is fine but the flow start isn't: none of the update lands.
        { nodeId: link, interactions: click(about), flowStart: { name: "Nope" } },
        { nodeId: nav, interactions: click(hero) },
        { nodeId: "missing", interactions: [] },
        { nodeId: about, presentation: { device: "iphone14" } },
      ],
    });
    expect(result.isError).toBe(false);
    expect(result.json?.errors.map((error: { nodeId: string }) => error.nodeId)).toEqual([link, nav, "missing"]);
    expect(result.json?.errors[0].error).toMatch(/top-level frames/);
    expect(result.json?.errors[1].error).toMatch(/goes to a top-level frame/);
    expect(doc.node(link)?.interactions).toBeUndefined();
    expect(doc.node(about)?.presentation).toEqual({ device: "iphone14" });
  });

  it("checks arguments against the schema before running", () => {
    const tool = TOOL_DEFINITIONS.find((definition) => definition.name === "set_interactions");
    expect(tool).toBeDefined();
    const bad = validateArgs(tool?.inputSchema ?? {}, {
      fileId: "f",
      updates: [{ nodeId: "a", interactions: [{ trigger: { type: "drag" }, actions: [{ type: "back" }] }] }],
    });
    expect(bad.length).toBeGreaterThan(0);
    const good = validateArgs(tool?.inputSchema ?? {}, {
      fileId: "f",
      updates: [{ nodeId: "a", interactions: [{ trigger: { type: "key", key: "k" }, actions: [{ type: "back" }] }] }],
    });
    expect(good).toEqual([]);
  });

  it("wires hover states through variants and shows what instances inherit", async () => {
    const { doc, pageId, home } = setup();
    const mains = doc.insertSpecs(
      ["State=Default", "State=Hover"].map((name, i) => ({
        type: "frame" as const,
        name,
        styles: { left: i * 200, top: 3000, padding: 8 },
      })),
      { parentId: null, pageId },
    ) as [string, string];
    for (const id of mains) createComponent(doc, [id]);
    combineAsVariants(doc, mains, { name: "Button" });
    const set = await run(doc, "set_interactions", {
      fileId: "file1",
      updates: [
        {
          nodeId: mains[0],
          interactions: [
            {
              trigger: { type: "hover" },
              actions: [{ type: "changeTo", variantId: mains[1], transition: { type: "smartAnimate", duration: 150 } }],
            },
          ],
        },
      ],
    });
    expect(set.isError).toBe(false);
    const instance = createInstance(doc, mains[0], { parentId: home });
    const read = await run(doc, "get_interactions", { fileId: "file1", nodeIds: [instance] });
    expect(read.json?.nodes[0].interactions[0]).toMatchObject({
      inherited: true,
      actions: [{ type: "changeTo", variantName: "State=Hover" }],
    });
  });
});

describe("list_flows and get_interactions", () => {
  it("lists flows with what they reach, and every frame's links in", async () => {
    const { doc, home, about, menu, link } = setup();
    await run(doc, "set_interactions", {
      fileId: "file1",
      updates: [
        { nodeId: link, interactions: click(about) },
        { nodeId: home, flowStart: { name: "Website", description: "Marketing site" } },
      ],
    });
    const flows = await run(doc, "list_flows", { fileId: "file1" });
    expect(flows.json?.count).toBe(1);
    expect(flows.json?.flows[0]).toMatchObject({ nodeId: home, name: "Website", description: "Marketing site" });
    expect(flows.json?.flows[0].reaches.map((frame: { name: string }) => frame.name)).toEqual(["Home", "About"]);
    expect(flows.json?.frames.find((frame: { nodeId: string }) => frame.nodeId === about).linksIn).toBe(1);
    expect(flows.json?.frames.find((frame: { nodeId: string }) => frame.nodeId === menu).linksIn).toBe(0);
    const page = await run(doc, "get_interactions", { fileId: "file1" });
    expect(page.json?.nodes.map((node: { name: string }) => node.name).sort()).toEqual(["About link", "Home"]);
  });

  it("says when a page doesn't exist", async () => {
    const { doc } = setup();
    const result = await run(doc, "list_flows", { fileId: "file1", pageId: "nope" });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/Page not found/);
  });
});
