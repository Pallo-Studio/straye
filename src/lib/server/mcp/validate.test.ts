import { describe, expect, it } from "vitest";
import { TOOL_DEFINITIONS } from "./tool-definitions";
import { invalidArgsMessage, validateArgs } from "./validate";

const schemaOf = (name: string) => TOOL_DEFINITIONS.find((tool) => tool.name === name)?.inputSchema;
const F = "jd71bcq9e9fmh41wbpzegtr74h8fenpj";

// One real call per tool, as the production test and a Claude design session made them: none may be refused.
const VALID: [string, Record<string, unknown>][] = [
  ["open_file", { fileId: F }],
  ["list_files", { limit: 10 }],
  ["create_file", { name: "MCP test" }],
  ["create_page", { fileId: F, name: "Coverage" }],
  ["rename_pages", { fileId: F, updates: [{ pageId: "lyft1bbdkneu", name: "Coverage scratch" }] }],
  ["get_basic_info", { fileId: F }],
  ["get_selection", {}],
  ["get_node_info", { fileId: F, nodeId: "uqgirl0iv8ke" }],
  ["get_children", { fileId: F, nodeId: "7usz065c8qm2" }],
  ["get_screenshot", { fileId: F, nodeId: "7usz065c8qm2", scale: 2, time: 400 }],
  ["get_jsx", { fileId: F, nodeId: "7usz065c8qm2", format: "inline-styles" }],
  ["get_tree_summary", { fileId: F, nodeId: "7usz065c8qm2", depth: 3 }],
  ["get_computed_styles", { fileId: F, nodeIds: ["uqgirl0iv8ke", "7usz065c8qm2"] }],
  ["get_fill_image", { fileId: F, nodeId: "b2kqmtz9w63g" }],
  ["find_nodes", { fileId: F, filters: [{ styleName: "backgroundColor", styleValue: "--color-accent" }] }],
  ["find_nodes", { fileId: F, textValue: "Overview" }],
  ["list_comment_threads", { fileId: F, status: "all" }],
  ["get_comment_thread", { fileId: F, commentThreadId: "none" }],
  ["list_comment_thread_authors", { fileId: F }],
  ["set_comment_thread_status", { fileId: F, commentThreadId: "none", status: "resolved" }],
  ["get_font_family_info", { familyNames: ["Geist", "Geist Mono"] }],
  ["get_guide", { topic: "straye-guide" }],
  ["export", { fileId: F, nodes: { "7usz065c8qm2": [{ format: "png", scale: "1x" }], "2rc20iwgcsqt": [] } }],
  ["export", { fileId: F, nodes: "nodes-with-exports-only" }],
  ["export_combined_pdf", { fileId: F, nodeIds: ["7usz065c8qm2", "2rc20iwgcsqt"] }],
  ["write_html", { fileId: F, targetNodeId: "1ll5bwkucn2i", mode: "insert-children", html: "<div>Probe</div>" }],
  [
    "create_artboard",
    { fileId: F, pageId: "lyft1bbdkneu", name: "Board", styles: { width: "480px", height: "320px", gap: "12px" } },
  ],
  ["delete_nodes", { fileId: F, nodeIds: ["zxwsnsxh6nc1"] }],
  ["set_text_content", { fileId: F, updates: [{ nodeId: "3x7141ga673t", textContent: "Probe copy" }] }],
  ["rename_nodes", { fileId: F, updates: [{ nodeId: "zxwsnsxh6nc1", name: "Probe copy" }] }],
  [
    "update_styles",
    { fileId: F, updates: [{ nodeIds: ["7usz065c8qm2"], styles: { height: "fit-content", opacity: 0.7 } }] },
  ],
  ["duplicate_nodes", { fileId: F, nodes: [{ id: "mm0752u1f89l" }] }],
  ["boolean_nodes", { fileId: F, nodeIds: ["mm0752u1f89l", "zxwsnsxh6nc1"], operation: "subtract", name: "Cutout" }],
  [
    "move_nodes",
    {
      fileId: F,
      moves: [
        { nodeId: "zxwsnsxh6nc1", before: "mm0752u1f89l" },
        { nodeId: "a", parentId: "root" },
      ],
    },
  ],
  ["finish_working_on_nodes", { fileId: F }],
  ["get_tokens", { fileId: F, format: "css" }],
  ["create_tokens", { fileId: F, tokens: [{ type: "fontWeight", name: "--font-weight-strong", value: 500 }] }],
  ["set_tokens", { fileId: F, tokens: [{ name: "--color-coverage-probe", delete: true }] }],
  ["list_components", { fileId: F, query: "button" }],
  ["create_component", { fileId: F, nodeIds: ["uqgirl0iv8ke"], name: "Button", description: "Primary action" }],
  ["create_instance", { fileId: F, componentId: "uqgirl0iv8ke", parentId: "7usz065c8qm2", index: 0 }],
  [
    "set_instance_overrides",
    {
      fileId: F,
      instanceId: "k2b1xq0m9a7c",
      variant: { Size: "Large" },
      properties: { Label: "Buy", "Show icon": false },
      overrides: [{ nodeId: "uqgirl0iv8ke", styles: { backgroundColor: "#000", padding: null }, hidden: false }],
    },
  ],
  [
    "set_slots",
    {
      fileId: F,
      updates: [
        { nodeId: "uqgirl0iv8ke", name: "Content" },
        { nodeId: "k2b1xq0m9a7c", isSlot: false },
      ],
    },
  ],
  ["detach_instance", { fileId: F, nodeIds: ["k2b1xq0m9a7c"] }],
  [
    "set_interactions",
    {
      fileId: F,
      updates: [
        {
          nodeId: "k2b1xq0m9a7c",
          interactions: [
            {
              trigger: { type: "click" },
              actions: [
                {
                  type: "openOverlay",
                  destinationId: "a1",
                  transition: { type: "moveIn", direction: "left", duration: 300, easing: "easeOut" },
                  overlay: { position: "topRight", background: "rgb(0 0 0 / 40%)", closeOnOutside: true },
                },
              ],
            },
          ],
          scroll: { position: "fixed" },
          flowStart: null,
          presentation: { device: "iphone14", background: "#1D1D1D" },
        },
      ],
    },
  ],
  ["get_interactions", { fileId: F, pageId: "p1" }],
  ["list_flows", { fileId: F }],
  ["get_jsx", { fileId: F, nodeId: "7usz065c8qm2", format: "tailwind", responsive: true }],
  ["list_breakpoints", { fileId: F, nodeId: "7usz065c8qm2", withOverrides: true }],
  ["create_breakpoint", { fileId: F, nodeId: "7usz065c8qm2", width: 390, name: "Phone", from: 0 }],
  [
    "set_breakpoint_overrides",
    {
      fileId: F,
      breakpointId: "p4h0ne8bk2q1",
      width: 375,
      from: 0,
      overrides: [
        { nodeId: "uqgirl0iv8ke", styles: { fontSize: 32, gridTemplateColumns: "minmax(0, 1fr)", color: null } },
        { nodeId: "zxwsnsxh6nc1", hidden: true, text: null },
        { styles: { padding: "24px" } },
      ],
    },
  ],
  ["search_icons", { query: "arrow right", set: "lucide", limit: 10, offset: 0, includeSvg: true }],
  [
    "insert_icon",
    {
      fileId: F,
      name: "arrow-right",
      set: "hugeicons",
      parentId: "7usz065c8qm2",
      index: 1,
      size: 20,
      strokeWidth: 1.5,
      color: "var(--color-primary)",
      layerName: "Next",
    },
  ],
  // SEO, semantic HTML and accessibility (seo-tool-definitions.ts).
  ["get_page_seo", { fileId: F, nodeId: "7usz065c8qm2" }],
  [
    "set_page_seo",
    {
      fileId: F,
      nodeId: "7usz065c8qm2",
      seo: { title: "Pricing, plans for every stage", robots: "index", socialImage: { url: "https://x.test/og.png" } },
      addJsonLdPresets: ["Organization"],
    },
  ],
  ["set_semantics", { fileId: F, updates: [{ nodeIds: ["uqgirl0iv8ke"], semantics: { tag: "a", href: "/pricing" } }] }],
  [
    "set_transform_3d",
    {
      fileId: F,
      nodeIds: ["uqgirl0iv8ke"],
      transform: { rotateY: 30, origin: [0, 0.5], backface: "hidden", flipX: null },
      scene3d: { perspective: 800, mode: "preserve" },
      relative: false,
    },
  ],
  ["audit_page", { fileId: F, nodeId: "7usz065c8qm2", minSeverity: "warning" }],
  ["list_animation_presets", { fileId: F }],
  ["set_keyframes", { fileId: F, name: "rise", css: "from { opacity: 0; translate: 0 20px }", rename: "lift" }],
  [
    "set_animation",
    {
      fileId: F,
      nodeIds: ["uqgirl0iv8ke"],
      animations: [
        { name: "rise", duration: 600, delay: 100, easing: "easeOut", iterations: 2, fillMode: "both" },
        { name: "pulse", iterations: "infinite", trigger: "hover", posterTime: null, direction: "alternate" },
      ],
    },
  ],
  ["set_animation", { fileId: F, nodeIds: ["uqgirl0iv8ke"], preset: "flip3d", duration: 900, trigger: "inView" }],
  [
    "place_rive",
    {
      fileId: F,
      url: "https://example.com/player.riv",
      parentId: "uqgirl0iv8ke",
      artboard: "V2",
      stateMachine: "State Machine 1",
      fit: "cover",
      alignment: "topLeft",
      inputs: { volume: 60, isPlaying: true, knob: null },
      posterTime: 1500,
      width: 500,
      height: 500,
    },
  ],
  ["place_rive", { fileId: F, asset: "assets/f1/0123456789abcdef01234567.riv", nodeId: "uqgirl0iv8ke" }],
  ["set_embed_inputs", { fileId: F, nodeIds: ["uqgirl0iv8ke"], inputs: { volume: 10 }, replace: true }],
  [
    "place_spline",
    {
      fileId: F,
      url: "https://prod.spline.design/6Wq1Q7YGyM-iab9i/scene.splinecode",
      parentId: "uqgirl0iv8ke",
      name: "Hero scene",
      variables: { cubeScale: 3, title: "Hello", on: true, gone: null },
      zoom: 1.5,
      posterTime: 1200,
      width: 640,
      height: 480,
    },
  ],
  ["place_spline", { fileId: F, asset: "assets/f1/0123456789abcdef01234567.splinecode", nodeId: "uqgirl0iv8ke" }],
  ["set_embed_inputs", { fileId: F, nodeIds: ["uqgirl0iv8ke"], inputs: { title: "Hello", count: 2 } }],
];

describe("tool argument validation", () => {
  it("accepts a real call to every tool", () => {
    const covered = new Set(VALID.map(([name]) => name));
    expect(TOOL_DEFINITIONS.filter((tool) => !covered.has(tool.name)).map((tool) => tool.name)).toEqual([]);
    for (const [name, args] of VALID) expect([name, validateArgs(schemaOf(name), args)]).toEqual([name, []]);
  });

  it("checks the icon tools' arguments", () => {
    expect(validateArgs(schemaOf("search_icons"), { query: "x", set: "material", limit: 500 })).toEqual([
      expect.objectContaining({ path: ["set"] }),
      expect.objectContaining({ path: ["limit"] }),
    ]);
    expect(validateArgs(schemaOf("insert_icon"), { fileId: F, size: 2 })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: ["name"] }),
        expect.objectContaining({ path: ["size"] }),
      ]),
    );
  });

  it("refuses a create_tokens call whose token name isn't a CSS custom property, whole", () => {
    const issues = validateArgs(schemaOf("create_tokens"), {
      fileId: F,
      tokens: [
        { type: "color", name: "--probe-ok", value: "#000" },
        { type: "color", name: "bad name", value: "#000" },
      ],
    });
    expect(issues).toEqual([expect.objectContaining({ code: "invalid_format", path: ["tokens", 1, "name"] })]);
    expect(invalidArgsMessage("create_tokens", issues)).toMatch(/^Invalid arguments for tool create_tokens: \[/);
    expect(validateArgs(schemaOf("set_tokens"), { fileId: F, tokens: [{ name: "--a", newName: "b" }] })).toEqual([
      expect.objectContaining({ code: "invalid_format", path: ["tokens", 0, "newName"] }),
    ]);
  });

  it("names missing, mistyped, out of range and unknown arguments by path", () => {
    expect(validateArgs(schemaOf("get_node_info"), { fileId: F })).toEqual([
      expect.objectContaining({ code: "invalid_type", path: ["nodeId"] }),
    ]);
    expect(validateArgs(schemaOf("get_tokens"), { fileId: F, format: "scss", extra: 1 })).toEqual([
      expect.objectContaining({ code: "invalid_value", path: ["format"] }),
      expect.objectContaining({ code: "unrecognized_keys", path: [] }),
    ]);
    expect(validateArgs(schemaOf("list_files"), { limit: 0 })).toEqual([
      expect.objectContaining({ code: "too_small", path: ["limit"] }),
    ]);
    expect(validateArgs(schemaOf("export"), { fileId: F, nodes: { n: [{ format: "png", scale: "two" }] } })).toEqual([
      expect.objectContaining({ code: "invalid_format", path: ["nodes", "n", 0, "scale"] }),
    ]);
  });
});

describe("breakpoint tool schemas", () => {
  it("refuses widths out of range and unknown fields", () => {
    expect(validateArgs(schemaOf("create_breakpoint"), { fileId: F, nodeId: "a", width: 40 })).toHaveLength(1);
    expect(validateArgs(schemaOf("create_breakpoint"), { fileId: F, nodeId: "a" })).toHaveLength(1);
    expect(
      validateArgs(schemaOf("set_breakpoint_overrides"), {
        fileId: F,
        breakpointId: "b",
        overrides: [{ nodeId: "x", visible: false }],
      }),
    ).toHaveLength(1);
    expect(
      validateArgs(schemaOf("set_breakpoint_overrides"), { fileId: F, breakpointId: "b", overrides: [{ text: 4 }] }),
    ).toHaveLength(1);
  });
});
