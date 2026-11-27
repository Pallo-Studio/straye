import type { ToolDefinition } from "./tool-definitions";

// Tools for responsive breakpoints (packages/doc breakpoints.ts). A page design (a top-level frame,
// the base) can have breakpoints: frames drawing its layers live at other widths, each storing only what differs.
// The core tools work on them too: get_tree_summary lists a breakpoint's layers (ids "<breakpointId>;<layerId>"),
// and update_styles, set_text_content and hiding on those layers write the breakpoint's overrides.

const FILE_ID = { type: "string", description: "Which file to act on (its ID, as list_files or open_file give it)." };
const SCHEMA = "https://json-schema.org/draft/2020-12/schema";

export const BREAKPOINT_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "list_breakpoints",
    description:
      "List a responsive design's frames: its base and every breakpoint, widest range first, with the width each is designed at, its range (from, minWidth and maxWidth: the screen widths it applies to), the media query its overrides get in code, and how many overrides it stores.\n- nodeId can be the base, a breakpoint, or any layer in either.\n- A frame's range starts at its from width and runs up to the next frame's from; the narrowest covers every screen below it. By default the base applies from 1200 up, a tablet from 768, a phone below 768. Narrower breakpoints inherit the overrides of the ones between them and the base.\n- withOverrides lists each breakpoint's overrides by base layer ID and field.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        nodeId: { type: "string", description: "The base design, one of its breakpoints, or a layer in them." },
        withOverrides: { type: "boolean", description: "Optional. Include every override each breakpoint stores." },
        fileId: FILE_ID,
      },
      required: ["nodeId", "fileId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "create_breakpoint",
    description:
      "Add a breakpoint to a page design: a top-level frame that draws the design's layers live at another width, next to the design's other frames. Editing the base (write_html, update_styles, set_text_content on its layers) changes every breakpoint; change one breakpoint with set_breakpoint_overrides, or update_styles on its layers.\n- nodeId is the base design (a top-level frame) or one of its breakpoints.\n- width is the width it is designed at (the frame on the canvas); from is the narrowest screen it applies to. Presets set both: 1024 Laptop from 1024, 768 Tablet from 768, 390 Phone from 0 (everything below the next frame). Any other width starts its range at its own width unless from says otherwise. Two frames of one design can't start at the same width.\n- Layers inside a breakpoint keep the base's structure: add, move or delete layers on the base.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        nodeId: { type: "string", description: "The base design, or one of its breakpoints." },
        width: { type: "number", minimum: 120, maximum: 7680, description: "The width it is designed at, in px." },
        name: { type: "string", description: "Optional name. Defaults to the preset's (Tablet for 768)." },
        from: {
          type: "number",
          minimum: 0,
          maximum: 7680,
          description:
            "Optional. The narrowest screen width it applies to, in px. Defaults to the preset's, or its width.",
        },
        fileId: FILE_ID,
      },
      required: ["nodeId", "width", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "set_breakpoint_overrides",
    description:
      "Change a breakpoint without touching its base design: styles (any CSS, grid tracks and placement included), text and visibility of any layer, and the breakpoint frame's own width, name and styles. Overrides are kept by the base's layer IDs, so they survive edits to the base, and narrower breakpoints inherit them.\n- overrides[].nodeId is the layer: the base's layer ID, or its ID inside the breakpoint (\"<breakpointId>;<layerId>\"). Omit it for the breakpoint frame itself.\n- styles work like update_styles; null or \"\" removes an override, so the layer shows what it inherits again.\n- text: a string sets the words; null goes back to the inherited words. hidden: true hides the layer at this breakpoint (and narrower ones), false shows it, null goes back to inherited.\n- reset (top level) clears every override first; overrides[].reset clears one layer's.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        breakpointId: {
          type: "string",
          description: "The breakpoint frame, from list_breakpoints (or the base design, with from only).",
        },
        reset: { type: "boolean", description: "Optional. Clear every override before applying these." },
        width: {
          type: "number",
          minimum: 120,
          maximum: 7680,
          description: "Optional. A new width to design it at, in px. Its range stays.",
        },
        from: {
          type: "number",
          minimum: 0,
          maximum: 7680,
          description:
            "Optional. Where its range starts: the narrowest screen width it applies to, in px. On the base design's ID, this is the only thing it takes.",
        },
        name: { type: "string", description: "Optional. A new name for the breakpoint." },
        overrides: {
          type: "array",
          items: {
            type: "object",
            properties: {
              nodeId: { type: "string", description: "The layer. Omit for the breakpoint frame itself." },
              styles: {
                type: "object",
                propertyNames: { type: "string" },
                additionalProperties: { anyOf: [{ type: "string" }, { type: "number" }, { type: "null" }] },
                description: "Styles to override, camelCase, like update_styles.",
              },
              text: { anyOf: [{ type: "string" }, { type: "null" }], description: "New words for a text layer." },
              hidden: { anyOf: [{ type: "boolean" }, { type: "null" }], description: "Hide or show the layer." },
              reset: { type: "boolean", description: "Clear this layer's overrides first." },
            },
            additionalProperties: false,
          },
          description: "Optional. Overrides to apply, layer by layer.",
        },
        fileId: FILE_ID,
      },
      required: ["breakpointId", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
];
