import type { ToolDefinition } from "./tool-definitions";

// Tools for CSS animation on the canvas (packages/doc animation.ts, keyframes.ts, animation-presets.ts), in the style
// of the core tools: snake_case, a fileId on every call, JSON results.

const FILE_ID = { type: "string", description: "Which file to act on (its ID, as list_files or open_file give it)." };
const SCHEMA = "https://json-schema.org/draft/2020-12/schema";

const ANIMATION = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "Shared keyframes in the file (set_keyframes) or a preset id (list_animation_presets).",
    },
    duration: { type: "number", description: "Milliseconds per run. A preset's own when left out." },
    delay: { type: "number", description: "Milliseconds before it starts." },
    easing: {
      type: "string",
      description:
        "linear, easeIn, easeOut, easeInOut, easeInBack, easeOutBack, easeInOutBack, a CSS keyword (ease, ease-in-out), cubic-bezier(x1, y1, x2, y2), steps(n) or var(--token).",
    },
    iterations: {
      anyOf: [
        { type: "number", exclusiveMinimum: 0 },
        { type: "string", const: "infinite" },
      ],
      description: 'How many runs: a number (1 by default) or "infinite".',
    },
    direction: { type: "string", enum: ["normal", "reverse", "alternate", "alternate-reverse"] },
    fillMode: { type: "string", enum: ["none", "forwards", "backwards", "both"] },
    trigger: {
      type: "string",
      enum: ["load", "hover", "inView", "prototype"],
      description:
        "load (default) plays when the layer appears; hover while the pointer is over it; inView each time it scrolls into view; prototype when the prototype shows its screen.",
    },
    posterTime: {
      type: ["number", "null"],
      description:
        "Milliseconds into the animation that stills (screenshots, exports, thumbnails) show. Default: its end state.",
    },
  },
  required: ["name"],
  additionalProperties: false,
};

export const ANIMATION_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "list_animation_presets",
    description:
      "The animation presets set_animation can play by id (fade, slide-up, spin, flip3d and the rest), each with its keyframes and default timing. Presets move with the translate, rotate and scale properties, so they keep a layer's own transform; flip3d and tilt3d look deep under a parent frame's perspective (set_transform_3d scene3d).",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: { fileId: FILE_ID },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "set_keyframes",
    description:
      "Create, replace, rename or delete the file's shared keyframes, which any layer's animation can play by name (set_animation).\n- css: the keyframes body, like \"from { opacity: 0; translate: 0 20px } to { opacity: 1; translate: 0 0 }\", or a whole @keyframes rule. null deletes them.\n- Steps are from, to or percentages. Values may use colours, lengths, transforms, filters, gradients, calc() and var(--token); url() only to this file's uploaded assets. @import, other rules, escapes, comments and anything that could leave the block are refused, with why.\n- To move a layer without wiping its own transform, animate translate, rotate and scale rather than transform.\n- rename gives them a new name and moves every animation that plays them along, on every page.\n- Answers with the keyframes as stored (sanitized and normalized).",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        name: { type: "string", description: "The keyframes name: letters, digits, - and _, starting with a letter." },
        css: {
          type: ["string", "null"],
          description: "The keyframes body or a whole @keyframes rule; null deletes them. Leave out to only rename.",
        },
        rename: { type: "string", description: "Optional. A new name for them." },
        fileId: FILE_ID,
      },
      required: ["name", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "set_animation",
    description:
      "Set the CSS animations layers play, replacing what each had. Give animations (a list), or a preset id with optional timing (the same fields as one animation). An empty list or null removes them; inside an instance that keeps its main's off.\n- Each animation names shared keyframes (set_keyframes) or a preset (list_animation_presets), with duration, delay, easing, iterations, direction, fillMode, trigger (load, hover, inView or prototype) and posterTime.\n- They play on the canvas. get_screenshot shows each at its poster time (its end state unless posterTime is set) or at the time you give it; export with type \"video\" (mp4, webm or gif) records them playing.\n- Answers with each layer's animations after the change.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        nodeIds: { type: "array", items: { type: "string" }, description: "The layers to animate." },
        animations: {
          anyOf: [{ type: "array", items: ANIMATION, maxItems: 8 }, { type: "null" }],
          description: "The animations, in order. [] or null removes them.",
        },
        preset: {
          type: "string",
          description: "A preset id to play instead of a list, with any of the timing fields below.",
        },
        duration: ANIMATION.properties.duration,
        delay: ANIMATION.properties.delay,
        easing: ANIMATION.properties.easing,
        iterations: ANIMATION.properties.iterations,
        direction: ANIMATION.properties.direction,
        fillMode: ANIMATION.properties.fillMode,
        trigger: ANIMATION.properties.trigger,
        posterTime: ANIMATION.properties.posterTime,
        fileId: FILE_ID,
      },
      required: ["nodeIds", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
];
