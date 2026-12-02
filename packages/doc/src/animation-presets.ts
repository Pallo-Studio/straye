import type { Animation } from "./animation";

// Animation presets: ready-made keyframes a layer's animation can name instead of shared keyframes of the file's own
// (animation.ts). Each compiles to a plain @keyframes rule under its id, so exported code never needs a runtime.
// Movement uses the individual transform properties (translate, rotate, scale), which the browser applies before
// the layer's own transform (transform.ts compiles that to `transform`), so a preset never wipes a layer's turn,
// tilt or flip. Entrances only set their first keyframe: the browser runs them to the layer's own values. flip3d and
// tilt3d turn about X and Y, which looks deep under a parent frame's perspective (its 3D section, transform.ts).

export type AnimationPreset = {
  id: string;
  label: string;
  description: string;
  /** The keyframes body, in the shape sanitizeKeyframes writes. */
  css: string;
  /** What a new animation of this preset starts with. */
  defaults: Omit<Animation, "name">;
};

const entrance = { duration: 600, easing: "easeOut", fillMode: "both", trigger: "load" } as const;
const loop = { iterations: "infinite", fillMode: "both", trigger: "load" } as const;

export const ANIMATION_PRESETS: readonly AnimationPreset[] = [
  {
    id: "fade",
    label: "Fade in",
    description: "Fades in from transparent.",
    css: "0% { opacity: 0; }",
    defaults: { ...entrance, duration: 500 },
  },
  {
    id: "slide-up",
    label: "Slide up",
    description: "Fades in while rising 24px into place.",
    css: "0% { opacity: 0; translate: 0 24px; }",
    defaults: entrance,
  },
  {
    id: "slide-down",
    label: "Slide down",
    description: "Fades in while dropping 24px into place.",
    css: "0% { opacity: 0; translate: 0 -24px; }",
    defaults: entrance,
  },
  {
    id: "slide-left",
    label: "Slide left",
    description: "Fades in while moving 24px left into place.",
    css: "0% { opacity: 0; translate: 24px 0; }",
    defaults: entrance,
  },
  {
    id: "slide-right",
    label: "Slide right",
    description: "Fades in while moving 24px right into place.",
    css: "0% { opacity: 0; translate: -24px 0; }",
    defaults: entrance,
  },
  {
    id: "scale",
    label: "Scale in",
    description: "Fades in while growing from 80%.",
    css: "0% { opacity: 0; scale: 0.8; }",
    defaults: { ...entrance, easing: "easeOutBack" },
  },
  {
    id: "spin",
    label: "Spin",
    description: "Turns a full circle, forever.",
    css: "0% { rotate: 0deg; } 100% { rotate: 360deg; }",
    defaults: { ...loop, duration: 1200, easing: "linear" },
  },
  {
    id: "float",
    label: "Float",
    description: "Bobs up and down 8px, forever.",
    css: "0%, 100% { translate: 0 0; } 50% { translate: 0 -8px; }",
    defaults: { ...loop, duration: 3000, easing: "easeInOut" },
  },
  {
    id: "pulse",
    label: "Pulse",
    description: "Swells to 105% and back, forever.",
    css: "0%, 100% { scale: 1; } 50% { scale: 1.05; }",
    defaults: { ...loop, duration: 1600, easing: "easeInOut" },
  },
  {
    id: "shake",
    label: "Shake",
    description: "Shakes side to side, once.",
    css: "0%, 100% { translate: 0 0; } 20%, 60% { translate: -6px 0; } 40%, 80% { translate: 6px 0; }",
    defaults: { duration: 500, easing: "easeInOut", fillMode: "both", trigger: "load" },
  },
  {
    id: "flip3d",
    label: "Flip 3D",
    description: "Flips in about its vertical axis, from its back. Deep under a parent frame's perspective.",
    css: "0% { rotate: y -180deg; }",
    defaults: { ...entrance, duration: 900, easing: "easeInOut" },
  },
  {
    id: "tilt3d",
    label: "Tilt 3D",
    description: "Tilts gently toward each side and back, forever. Deep under a parent frame's perspective.",
    css: "0%, 100% { rotate: 1 0 0 0deg; } 25% { rotate: 1 0 0 12deg; } 75% { rotate: 0 1 0 12deg; }",
    defaults: { ...loop, duration: 4000, easing: "easeInOut" },
  },
];

const BY_ID = new Map(ANIMATION_PRESETS.map((preset) => [preset.id, preset]));

export function animationPreset(id: string): AnimationPreset | undefined {
  return BY_ID.get(id);
}

/** A new animation playing a preset, with the preset's own timing. */
export function presetAnimation(id: string, overrides: Partial<Animation> = {}): Animation {
  const preset = BY_ID.get(id);
  if (!preset) throw new Error(`There is no animation preset "${id}".`);
  return { name: id, ...preset.defaults, ...overrides };
}
