import type { ToolDefinition } from "./tool-definitions";

// Component tools (packages/doc components.ts), in the same style as the core tools in tool-definitions.ts: snake_case
// names, a fileId on every call, batch-friendly arguments, JSON results. The core tools handle instances too:
// get_tree_summary and get_children list their layers (ids "<instanceId>;<layerId>"), update_styles and
// set_text_content on those layers write overrides, and write_html into an instance is refused with what to do.

const FILE_ID = { type: "string", description: "Which file to act on (its ID, as list_files or open_file give it)." };
const SCHEMA = "https://json-schema.org/draft/2020-12/schema";

export const COMPONENT_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "list_components",
    description:
      "List the components this file can use: its own main components (with their instance count) and those of the team libraries it has added.\n- componentId is what create_instance and set_instance_overrides take: a node ID for this file's components, \"<libraryFileId>:<nodeId>\" for a library's.\n- Variants in a component set are listed one by one, with their variant values and the set's variantProperties.\n- properties lists the component properties instances can set (text, boolean, instance swap) with the layers they drive.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        query: { type: "string", description: "Optional. Only components whose name or description contains this." },
        includeLibraries: {
          type: "boolean",
          description: "Optional. False lists this file's own components only. Defaults to true.",
        },
        fileId: FILE_ID,
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "create_component",
    description:
      "Make a main component from existing layers, like Ctrl Alt K in the editor.\n- A single frame becomes the component in place and keeps its ID.\n- Anything else (several layers, a text, an image, an instance) is wrapped in a new frame that hugs it, which becomes the component; wrapped is true in the result.\n- Components can't go inside other components.\n- Then place copies with create_instance: every instance draws the main live, so editing the main (write_html, update_styles, set_text_content on its layers) changes them all.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        nodeIds: {
          type: "array",
          items: { type: "string" },
          description: "The layers to make the component from. Several layers must share a parent.",
        },
        name: { type: "string", description: "Optional name for the component. Defaults to the layer's name." },
        description: { type: "string", description: "Optional. When to use it, shown to people and agents." },
        fileId: FILE_ID,
      },
      required: ["nodeIds", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "create_instance",
    description:
      "Place an instance of a component. It draws the main's layers live, so it follows every edit to the main; change this one with set_instance_overrides.\n- parentId is a frame, or a page root (root_node_<pageId>) for the canvas. Omit it for the page the user is viewing.\n- In a flex frame the instance joins the flow at index (the end by default); elsewhere it is placed at x and y, relative to the parent (or the canvas, where it defaults to an empty spot).\n- detached: true inserts the component's layers as plain, editable layers instead of an instance.\n- Instances can't go inside their own main.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        componentId: { type: "string", description: "The component, from list_components." },
        parentId: { type: "string", description: "Optional. The frame or page root to put it in." },
        index: { type: "number", description: "Optional. Position among a flex parent's children." },
        x: { type: "number", description: "Optional. Left, in px, when placed." },
        y: { type: "number", description: "Optional. Top, in px, when placed." },
        name: { type: "string", description: "Optional layer name. Defaults to the component's name." },
        detached: { type: "boolean", description: "Optional. True inserts plain layers instead of an instance." },
        fileId: FILE_ID,
      },
      required: ["componentId", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "set_instance_overrides",
    description:
      "Change one instance without touching its main: its variant, its component properties, and overrides on any of its layers (text, visibility, name, styles, or which component a nested instance shows). Overrides are kept by the main's layer IDs, so they survive edits to the main and accepted library updates.\n- overrides[].nodeId is the layer: its ID inside the instance (\"<instanceId>;<layerId>\", as get_tree_summary lists it) or the main's layer ID. Omit it for the instance itself.\n- styles work like update_styles; null or \"\" removes a style the main sets.\n- reset (top level) clears every override first; overrides[].reset clears one layer's.\n- variant switches to the variant with those values, keeping overrides on layers that match by name.\n- update_styles and set_text_content on an instance's layers write the same overrides.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        instanceId: { type: "string", description: "The instance (a nested instance's ID works too)." },
        reset: { type: "boolean", description: "Optional. Clear every override before applying these." },
        variant: {
          type: "object",
          additionalProperties: { type: "string" },
          description: 'Optional. Variant values to switch to, e.g. {"Size": "Large"}.',
        },
        properties: {
          type: "object",
          additionalProperties: { anyOf: [{ type: "string" }, { type: "boolean" }] },
          description:
            'Optional. Component property values by name: text properties take a string, booleans true or false, instance swap properties a componentId. e.g. {"Label": "Buy now", "Show icon": false}',
        },
        overrides: {
          type: "array",
          items: {
            type: "object",
            properties: {
              nodeId: { type: "string", description: "The layer. Omit for the instance itself." },
              text: { type: "string", description: "New text for a text layer." },
              hidden: { type: "boolean", description: "Hide or show the layer." },
              name: { type: "string", description: "A new layer name in this instance." },
              styles: {
                type: "object",
                propertyNames: { type: "string" },
                additionalProperties: { anyOf: [{ type: "string" }, { type: "number" }, { type: "null" }] },
                description: "Styles to override, camelCase, like update_styles.",
              },
              swapComponentId: {
                type: "string",
                description: "For a nested instance: the component to show in its place.",
              },
              reset: { type: "boolean", description: "Clear this layer's overrides first." },
            },
            additionalProperties: false,
          },
          description: "Optional. Overrides to apply, layer by layer.",
        },
        fileId: FILE_ID,
      },
      required: ["instanceId", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "set_slots",
    description:
      "Make frames inside a main component slots, or plain frames again. A slot's children are only its default: each instance can put its own layers there instead, and keeps them when the main changes.\n- To fill a slot in an instance, write_html (insert-children) or create_instance with the slot's ID inside the instance as the target: \"<instanceId>;<slotId>\", as get_tree_summary lists it with [slot]. move_nodes moves existing layers in and out.\n- set_instance_overrides with { nodeId: <slot>, reset: true } empties it again, back to the default.\n- name is the slot's prop in code: \"Children\" becomes React children, anything else a named prop. Defaults to the frame's name.\n- list_components lists each component's slots.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        updates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              nodeId: { type: "string", description: "A frame inside a main component." },
              isSlot: {
                type: "boolean",
                description: "Optional. False makes it a plain frame again. Defaults to true.",
              },
              name: { type: "string", description: "Optional slot name." },
            },
            required: ["nodeId"],
            additionalProperties: false,
          },
          description: "The frames to change.",
        },
        fileId: FILE_ID,
      },
      required: ["updates", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "detach_instance",
    description:
      "Detach instances, like Ctrl Alt B in the editor: each becomes a plain frame holding copies of the layers it showed, overrides applied, and keeps its ID. Nested instances inside stay instances. Detach an outer instance before one nested in it.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        nodeIds: { type: "array", items: { type: "string" }, description: "The instances to detach." },
        fileId: FILE_ID,
      },
      required: ["nodeIds", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
];
