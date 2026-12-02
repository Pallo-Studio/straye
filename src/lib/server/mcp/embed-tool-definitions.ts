import { RIVE_ALIGNMENTS, RIVE_FITS } from "@straye/doc";
import type { ToolDefinition } from "./tool-definitions";

// Tools for Rive embeds (packages/doc embed.ts), in the style of the core tools: snake_case, a fileId on every
// call, JSON results.

const FILE_ID = { type: "string", description: "Which file to act on (its ID, as list_files or open_file give it)." };
const SCHEMA = "https://json-schema.org/draft/2020-12/schema";

const INPUTS = {
  type: "object",
  additionalProperties: { type: ["number", "boolean", "null"] },
  description:
    'Starting values for the state machine\'s number and boolean inputs, by name, like {"volume":60,"isPlaying":true}. Triggers have none: fire them from a prototype (set_interactions, setEmbedInput).',
};

export const EMBED_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "place_rive",
    description:
      "Put a Rive animation (.riv) on the canvas: a new frame the size of its artboard, or on an existing frame or rectangle (nodeId), where it draws behind the layer's content and plays live.\n- The file: give one of file (the .riv as base64 or a data: URL), asset (one already uploaded to this file: its asset URL or key, as place_rive answers it) or url (an https URL, fetched once and kept with the file). Up to 20 MB, counted against the workspace's storage. A tool call's arguments reach the server as one Convex Node action argument, which takes at most 5 MiB, so base64 in file only works for a .riv of about 3.5 MB or less: put a larger one at an https url, or upload it in the editor and give it as asset.\n- artboard and stateMachine name what plays (the file's first by default); animation plays a timeline instead. fit and alignment place the artboard in the layer. inputs gives the state machine's inputs their starting values. posterTime (ms) is the moment screenshots, exports and thumbnails show (1000 by default).\n- Answers with the layer, the embed as stored and, where the deployment can read the file, its artboards, state machines and inputs. Wire the inputs and the file's events to a prototype with set_interactions (setEmbedInput action, embedEvent trigger). Rive's editor has an MCP of its own for building the .riv; export it from there and place it here.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        file: {
          type: "string",
          description:
            "The .riv file as base64, or a data: URL. About 3.5 MB at most (the call's 5 MiB argument limit); use url or asset for larger files.",
        },
        asset: {
          type: "string",
          description: "A .riv already uploaded to this file: its asset URL or key (assets/<fileId>/<id>.riv).",
        },
        url: { type: "string", description: "An https URL of a .riv to fetch and keep with the file." },
        nodeId: {
          type: "string",
          description: "Optional. A frame or rectangle to put the embed on. Leave out to make a new frame.",
        },
        parentId: {
          type: "string",
          description:
            "Optional, for a new frame: the frame it goes in (or a page's root node ID). Leave out for a new top-level frame on the page.",
        },
        pageId: { type: "string", description: "Optional. The page for a new top-level frame." },
        name: { type: "string", description: "Optional. The new frame's name (the file's name by default)." },
        width: {
          type: "number",
          exclusiveMinimum: 0,
          description: "Optional. The new frame's width; the artboard's by default.",
        },
        height: {
          type: "number",
          exclusiveMinimum: 0,
          description: "Optional. The new frame's height; the artboard's by default.",
        },
        artboard: { type: "string" },
        stateMachine: { type: "string" },
        animation: { type: "string" },
        fit: { type: "string", enum: [...RIVE_FITS], description: "Defaults to contain." },
        alignment: { type: "string", enum: [...RIVE_ALIGNMENTS], description: "Defaults to center." },
        inputs: INPUTS,
        posterTime: { type: "number", minimum: 0, maximum: 600000 },
        fileId: FILE_ID,
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "set_embed_inputs",
    description:
      "Set the starting values of a Rive embed's state machine inputs on layers (place_rive), merged into what each has: a number or boolean per input name, null to go back to the file's own value. replace: true sets the list whole. The canvas plays the change at once, and screenshots show it. Answers with each layer's inputs after the change.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        nodeIds: { type: "array", items: { type: "string" }, minItems: 1, description: "Layers with a Rive embed." },
        inputs: INPUTS,
        replace: { type: "boolean", description: "Optional. Replace the starting values instead of merging." },
        fileId: FILE_ID,
      },
      required: ["nodeIds", "inputs", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
];
