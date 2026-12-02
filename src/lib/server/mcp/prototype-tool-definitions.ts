import {
  ACTION_TYPES,
  DEVICE_IDS,
  DIRECTIONS,
  EASING_NAMES,
  OVERFLOWS,
  OVERLAY_POSITIONS,
  SCROLL_POSITIONS,
  TRANSITION_TYPES,
  TRIGGER_TYPES,
} from "@straye/doc";
import type { ToolDefinition } from "./tool-definitions";

// Prototyping tools (packages/doc prototype-model.ts), in the same style as the core tools in tool-definitions.ts:
// snake_case names, a fileId on every call, batch-friendly arguments, JSON
// results. The schemas here are checked before a call runs (validate.ts); the doc then checks what a schema can't
// (that destinations exist, are frames on the same page, and that variants belong to the instance's set).

const FILE_ID = { type: "string", description: "Which file to act on (its ID, as list_files or open_file give it)." };
const SCHEMA = "https://json-schema.org/draft/2020-12/schema";

const TRIGGER = {
  type: "object",
  description:
    'What starts the interaction. click; hover and press are "while hovering" and "while pressing" (undone when the pointer leaves or lifts); afterDelay needs delay (ms, on top-level frames and overlays); key needs key (a KeyboardEvent key: "ArrowRight", "k", "Escape"); embedEvent needs name: an event the layer\'s own embed reports, by its name in the Rive file (place_rive), or a Spline scene\'s event (place_spline) as "mouseDown" on any object or "mouseDown:Cube" on one.',
  properties: {
    type: { type: "string", enum: [...TRIGGER_TYPES] },
    delay: { type: "number", minimum: 0, maximum: 600000 },
    key: { type: "string", minLength: 1, maxLength: 20 },
    name: { type: "string", minLength: 1, maxLength: 200 },
  },
  required: ["type"],
  additionalProperties: false,
};

const TRANSITION = {
  type: "object",
  description:
    "How the change animates. Defaults to instant. smartAnimate tweens layers with the same name path in both states (position, size, colour, opacity, radius). moveIn, moveOut, push, slideIn and slideOut take a direction: the way the new screen travels (left comes in from the right).",
  properties: {
    type: { type: "string", enum: [...TRANSITION_TYPES] },
    direction: { type: "string", enum: [...DIRECTIONS] },
    duration: { type: "number", minimum: 0, maximum: 10000, description: "Milliseconds. Defaults to 300." },
    easing: { type: "string", enum: [...EASING_NAMES], description: "Defaults to easeOut." },
  },
  additionalProperties: false,
};

const OVERLAY = {
  type: "object",
  description:
    "openOverlay only: where the overlay opens (manual places it at offset from the trigger's top left), a background colour over the screen behind it, and whether clicking outside closes it (default true).",
  properties: {
    position: { type: "string", enum: [...OVERLAY_POSITIONS] },
    offset: {
      type: "object",
      properties: { x: { type: "number" }, y: { type: "number" } },
      additionalProperties: false,
    },
    background: { type: "string", description: 'A CSS colour, like "rgb(0 0 0 / 40%)".' },
    closeOnOutside: { type: "boolean" },
  },
  additionalProperties: false,
};

const ACTION = {
  type: "object",
  description:
    "What happens. navigate, openOverlay and swapOverlay take destinationId: a top-level frame on the same page. scrollTo takes destinationId: a layer in the same top-level frame. back returns to the previous screen (or closes the top overlay); closeOverlay closes the top overlay. openUrl takes url (https, http, mailto or tel) and newTab. changeTo takes variantId: another variant of the instance's component set (see list_components); it works on instances and on the variants themselves. setEmbedInput takes targetId (a layer with a Rive or Spline embed, in the same top-level frame), input and value. For Rive, input is a state machine input's name and value a number or boolean; leave value out to fire a trigger input. For Spline, input is a variable's name and value a number, boolean or text; or input is an event on an object, \"mouseDown:Cube\", with no value, to emit it.",
  properties: {
    type: { type: "string", enum: [...ACTION_TYPES] },
    destinationId: { type: "string" },
    variantId: { type: "string" },
    targetId: { type: "string" },
    input: { type: "string", minLength: 1, maxLength: 200 },
    value: { type: ["number", "boolean", "string"], maxLength: 2000 },
    url: { type: "string", maxLength: 2000 },
    newTab: { type: "boolean" },
    preserveScroll: { type: "boolean" },
    transition: TRANSITION,
    overlay: OVERLAY,
  },
  required: ["type"],
  additionalProperties: false,
};

const INTERACTION = {
  type: "object",
  properties: {
    id: { type: "string", description: "Optional. Kept when it is a short word; made up otherwise." },
    trigger: TRIGGER,
    actions: { type: "array", items: ACTION, minItems: 1, maxItems: 10 },
  },
  required: ["trigger", "actions"],
  additionalProperties: false,
};

export const PROTOTYPE_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "set_interactions",
    description:
      "Make layers interactive for present mode and shared prototypes, like the Prototype tab in the editor. Each update targets one layer and can set any of:\n- interactions: the layer's whole interaction list (an empty list removes them), or added to what it has with append: true. On an instance they replace its main's for the same trigger; layers inside an instance take their main's and can't be set.\n- scroll: how the layer behaves while its frame scrolls (position fixed or sticky) and whether a frame scrolls its own overflow (overflow vertical, horizontal or both). null clears it.\n- flowStart: on a top-level frame, makes it a named starting point ({ name, description }); null removes it.\n- presentation: on a top-level frame, the device it is shown in and the backdrop colour around it; null clears it.\nHover and pressed states: give a variant (or an instance) a hover interaction that changes to the Hover variant, with a short smartAnimate. Every update is checked first and nothing is written for an update that fails; its error says why.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        updates: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              nodeId: { type: "string" },
              interactions: { type: "array", items: INTERACTION, maxItems: 50 },
              append: { type: "boolean", description: "Optional. Adds the interactions to the layer's own instead." },
              scroll: {
                anyOf: [
                  {
                    type: "object",
                    properties: {
                      position: { type: "string", enum: [...SCROLL_POSITIONS] },
                      overflow: { type: "string", enum: [...OVERFLOWS] },
                    },
                    additionalProperties: false,
                  },
                  { type: "null" },
                ],
              },
              flowStart: {
                anyOf: [
                  {
                    type: "object",
                    properties: {
                      name: { type: "string", maxLength: 60 },
                      description: { type: "string", maxLength: 500 },
                    },
                    additionalProperties: false,
                  },
                  { type: "null" },
                ],
              },
              presentation: {
                anyOf: [
                  {
                    type: "object",
                    properties: {
                      device: { type: "string", enum: [...DEVICE_IDS] },
                      background: { type: "string" },
                    },
                    additionalProperties: false,
                  },
                  { type: "null" },
                ],
              },
            },
            required: ["nodeId"],
            additionalProperties: false,
          },
        },
        fileId: FILE_ID,
      },
      required: ["updates", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "get_interactions",
    description:
      "Read what layers do in present mode: their interactions (with the names of the frames and layers they go to), scroll behaviour, and for top-level frames their flow starting point and presentation settings.\n- Pass nodeIds for specific layers, or omit them for every interactive layer on a page (pageId, or the page the user is viewing).\n- inherited is true for interactions an instance takes from its main component.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        nodeIds: { type: "array", items: { type: "string" }, description: "Optional. The layers to read." },
        pageId: { type: "string", description: "Optional. The page to read when nodeIds is omitted." },
        fileId: FILE_ID,
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_flows",
    description:
      "List the prototype's flows: the top-level frames marked as starting points, in reading order, with the frames each one can reach by navigating or opening overlays.\n- Pass pageId for one page; omit it for every page.\n- frames lists every top-level frame on those pages with how many layers link to it, so dead ends and unreachable screens stand out.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        pageId: { type: "string", description: "Optional. Only flows on this page." },
        fileId: FILE_ID,
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];
