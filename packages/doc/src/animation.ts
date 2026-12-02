import { ANIMATION_PRESETS, animationPreset } from "./animation-presets";
import { splitTopLevel } from "./css";
import { isKeyframesName, type KeyframesEntry, keyframesRule } from "./keyframes";
import { EASINGS, type Easing } from "./prototype-model";
import type { Styles } from "./types";

// A layer's animations (node.animation): CSS animations that play shared keyframes (keyframes.ts) or a preset
// (animation-presets.ts). They compile to the animation longhands wherever the layer renders: on the canvas and the
// server's render page (render.ts renderStyle), and in exported code (export.ts). A later timeline edits the same
// model, so keyframes stay structured (steps of offsets and declarations) rather than free text.
//   load       plays when the layer appears.
//   hover      plays while the pointer is over the layer, from the start each time.
//   inView     plays each time the layer scrolls into view.
//   prototype  holds still on the canvas and plays when the prototype shows the layer's screen.
// On the canvas, a trigger other than load gates its animation through a custom property the canvas sets on the
// layer (--straye-hover and the like, see MOTION_RULES), so one layer can hold animations with different triggers.
// Stills (exports, thumbnails, screenshots) seek every animation to its poster time: the end state unless set.

export const ANIMATION_TRIGGERS = ["load", "hover", "inView", "prototype"] as const;
export type AnimationTrigger = (typeof ANIMATION_TRIGGERS)[number];
export const ANIMATION_DIRECTIONS = ["normal", "reverse", "alternate", "alternate-reverse"] as const;
export type AnimationDirection = (typeof ANIMATION_DIRECTIONS)[number];
export const ANIMATION_FILL_MODES = ["none", "forwards", "backwards", "both"] as const;
export type AnimationFillMode = (typeof ANIMATION_FILL_MODES)[number];

export type Animation = {
  /** Shared keyframes in the file (keyframes.ts) or a preset id (animation-presets.ts); the file's own win. */
  name: string;
  /** Milliseconds per iteration. */
  duration: number;
  /** Milliseconds before it starts. */
  delay?: number;
  /** A prototype easing id (prototype-model.ts EASINGS), or CSS: cubic-bezier(), steps(), linear or var(--token). */
  easing?: string;
  /** How many times it runs: a count (fractions allowed) or "infinite". Absent: once. */
  iterations?: number | "infinite";
  direction?: AnimationDirection;
  fillMode?: AnimationFillMode;
  trigger?: AnimationTrigger;
  /** Milliseconds into the animation that stills show. Absent: its end state. */
  posterTime?: number;
};

export const ANIMATION_DEFAULTS = {
  duration: 600,
  delay: 0,
  easing: "easeOut",
  iterations: 1,
  direction: "normal",
  fillMode: "both",
  trigger: "load",
} as const;

const MAX_ANIMATIONS = 8;
const MAX_MS = 600_000;

/** A trigger's custom property on the canvas, or null for load, which always plays. */
export function triggerProperty(trigger: AnimationTrigger | undefined): string | null {
  if (!trigger || trigger === "load") return null;
  return trigger === "inView" ? "--straye-inview" : `--straye-${trigger}`;
}

const CUBIC = /^cubic-bezier\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)$/;
const STEPS = /^steps\(\s*\d{1,4}\s*(,\s*(jump-start|jump-end|jump-none|jump-both|start|end)\s*)?\)$/;
const CSS_EASINGS = new Set(["linear", "ease", "ease-in", "ease-out", "ease-in-out", "step-start", "step-end"]);

/** Whether an easing can be stored: a prototype easing id, a CSS keyword, cubic-bezier(), steps() or a token. */
export function isAnimationEasing(easing: string): boolean {
  if (Object.hasOwn(EASINGS, easing) || CSS_EASINGS.has(easing)) return true;
  if (/^var\(--[A-Za-z0-9_-]+\)$/.test(easing)) return true;
  if (STEPS.test(easing)) return true;
  const cubic = CUBIC.exec(easing);
  if (!cubic) return false;
  const [x1, , x2] = [Number(cubic[1]), Number(cubic[2]), Number(cubic[3]), Number(cubic[4])];
  return cubic.slice(1).every((part) => Number.isFinite(Number(part))) && x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1;
}

/** An easing as CSS. */
export function easingCss(easing: string | undefined): string {
  const value = easing ?? ANIMATION_DEFAULTS.easing;
  if (Object.hasOwn(EASINGS, value)) return EASINGS[value as Easing];
  return isAnimationEasing(value) ? value : EASINGS.easeOut;
}

const ms = (value: unknown, what: string, min = 0): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > MAX_MS)
    throw new Error(`${what} must be a number of milliseconds from ${min} to ${MAX_MS}.`);
  return Math.round(value * 1000) / 1000;
};

function oneOf<T extends string>(value: unknown, options: readonly T[], what: string): T {
  if (typeof value === "string" && (options as readonly string[]).includes(value)) return value as T;
  throw new Error(`${what} must be one of ${options.join(", ")}.`);
}

/**
 * One animation from loose input (MCP, paste, the inspector), checked field by field. Throws with what is wrong.
 * A preset name fills in the preset's timing for anything not given.
 */
export function normalizeAnimation(input: unknown): Animation {
  if (!input || typeof input !== "object") throw new Error("An animation must be an object with a name.");
  const raw = input as Record<string, unknown>;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!isKeyframesName(name))
    throw new Error(`"${name}" isn't a keyframes name or a preset (list_animation_presets lists the presets).`);
  const preset = animationPreset(name)?.defaults;
  const pick = (key: keyof Animation) => (raw[key] !== undefined ? raw[key] : preset?.[key as keyof typeof preset]);
  const out: Animation = {
    name,
    duration: ms(pick("duration") ?? ANIMATION_DEFAULTS.duration, "duration", 1),
  };
  const delay = pick("delay");
  if (delay !== undefined && delay !== 0) out.delay = ms(delay, "delay");
  const easing = pick("easing");
  if (easing !== undefined) {
    if (typeof easing !== "string" || !isAnimationEasing(easing.trim()))
      throw new Error(
        `easing must be one of ${Object.keys(EASINGS).join(", ")}, a CSS easing keyword, cubic-bezier(x1, y1, x2, y2) with x from 0 to 1, steps(n) or var(--token).`,
      );
    out.easing = easing.trim();
  }
  const iterations = pick("iterations");
  if (iterations !== undefined && iterations !== 1) {
    if (iterations === "infinite") out.iterations = "infinite";
    else if (typeof iterations === "number" && Number.isFinite(iterations) && iterations > 0 && iterations <= 1000)
      out.iterations = iterations;
    else throw new Error('iterations must be a number above 0 (up to 1000) or "infinite".');
  }
  const direction = pick("direction");
  if (direction !== undefined && direction !== "normal")
    out.direction = oneOf(direction, ANIMATION_DIRECTIONS, "direction");
  const fillMode = pick("fillMode");
  if (fillMode !== undefined) out.fillMode = oneOf(fillMode, ANIMATION_FILL_MODES, "fillMode");
  const trigger = pick("trigger");
  if (trigger !== undefined && trigger !== "load") out.trigger = oneOf(trigger, ANIMATION_TRIGGERS, "trigger");
  const poster = raw.posterTime;
  if (poster !== undefined && poster !== null) out.posterTime = ms(poster, "posterTime");
  return out;
}

/** A list of animations from loose input, each checked; at most MAX_ANIMATIONS. */
export function normalizeAnimations(input: unknown): Animation[] {
  if (!Array.isArray(input)) throw new Error("animations must be a list.");
  if (input.length > MAX_ANIMATIONS) throw new Error(`A layer plays at most ${MAX_ANIMATIONS} animations.`);
  return input.map((entry, i) => {
    try {
      return normalizeAnimation(entry);
    } catch (error) {
      throw new Error(`Animation ${i + 1}: ${(error as Error).message}`);
    }
  });
}

/** Animations as stored (the doc, an override), read defensively: anything malformed is dropped. */
export function readAnimations(value: unknown): Animation[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: Animation[] = [];
  for (const entry of value.slice(0, MAX_ANIMATIONS)) {
    try {
      out.push(normalizeAnimation(entry));
    } catch {
      // A malformed entry (an old client, a hand-written doc) is left out rather than breaking the layer.
    }
  }
  return out;
}

export const copyAnimations = (animations: Animation[]): Animation[] => animations.map((entry) => ({ ...entry }));

/** The field each animation longhand tunes (the shorthand and animationName replace the list instead). */
const LONGHAND_FIELDS: Record<string, keyof Animation> = {
  animationDuration: "duration",
  animationDelay: "delay",
  animationTimingFunction: "easing",
  animationIterationCount: "iterations",
  animationDirection: "direction",
  animationFillMode: "fillMode",
};

/**
 * The animations with the fields those longhands tune set back to their defaults, entry by entry: what a fresh
 * animation of the same name would have (a preset's own timing, else ANIMATION_DEFAULTS). Every other field stays.
 */
export function resetAnimationLonghands(animations: Animation[], props: Iterable<string>): Animation[] {
  const fields = [...props].map((prop) => LONGHAND_FIELDS[prop]).filter((field) => !!field) as (keyof Animation)[];
  if (!fields.length) return copyAnimations(animations);
  return animations.map((entry) => {
    let fresh: Animation;
    try {
      fresh = normalizeAnimation({ name: entry.name });
    } catch {
      return { ...entry };
    }
    const out: Record<string, unknown> = { ...entry };
    for (const field of fields) {
      if (fresh[field] === undefined) delete out[field];
      else out[field] = fresh[field];
    }
    return out as Animation;
  });
}

/** Milliseconds from an animation's start to its end state: delay plus every iteration (one, for infinite). */
export function animationEnd(animation: Animation): number {
  const iterations = animation.iterations === "infinite" ? 1 : (animation.iterations ?? 1);
  return (animation.delay ?? 0) + animation.duration * iterations;
}

/** The time a still of this animation shows: its poster time, or its end state. */
export function posterTime(animation: Animation): number {
  return animation.posterTime ?? animationEnd(animation);
}

const msCss = (value: number) => `${Math.round(value * 1000) / 1000}ms`;

/** The animation longhands for code: one comma-separated entry per animation. Empty for none. */
export function animationLonghands(animations: Animation[] | undefined): Styles {
  if (!animations?.length) return {};
  const list = (fn: (animation: Animation) => string) => animations.map(fn).join(", ");
  return {
    animationName: list((a) => a.name),
    animationDuration: list((a) => msCss(a.duration)),
    animationDelay: list((a) => msCss(a.delay ?? 0)),
    animationTimingFunction: list((a) => easingCss(a.easing)),
    animationIterationCount: list((a) => String(a.iterations ?? 1)),
    animationDirection: list((a) => a.direction ?? "normal"),
    animationFillMode: list((a) => a.fillMode ?? ANIMATION_DEFAULTS.fillMode),
  };
}

/** One animation as the `animation` shorthand, for code that wants it on one line (Tailwind's animate-[...]). */
export function animationShorthand(animation: Animation): string {
  return [
    animation.name,
    msCss(animation.duration),
    easingCss(animation.easing),
    msCss(animation.delay ?? 0),
    String(animation.iterations ?? 1),
    animation.direction ?? "normal",
    animation.fillMode ?? ANIMATION_DEFAULTS.fillMode,
  ].join(" ");
}

/**
 * The animation longhands as the canvas and the render page draw them: triggers other than load gate their entry's
 * play state on the canvas's custom property (MOTION_RULES), and --straye-poster lists each entry's poster time in
 * ms ("end" for its end state), which stills seek to (freezeAnimations).
 */
export function canvasAnimationStyles(animations: Animation[] | undefined): Styles {
  if (!animations?.length) return {};
  return {
    ...animationLonghands(animations),
    animationPlayState: animations
      .map((animation) => {
        const property = triggerProperty(animation.trigger);
        return property ? `var(${property}, paused)` : "running";
      })
      .join(", "),
    "--straye-poster": animations.map((a) => (a.posterTime === undefined ? "end" : String(a.posterTime))).join(", "),
  };
}

const ANIMATION_STYLE = /^animation([A-Z]|$)/;

/** Whether a style key is one of the animation properties (the shorthand or a longhand). */
export const isAnimationStyle = (prop: string) => ANIMATION_STYLE.test(prop);

/** A style map with its animation properties replaced by the layer's animations, when it has any. */
export function withAnimationStyles(styles: Styles, animations: Animation[] | undefined, canvas: boolean): Styles {
  if (!animations?.length) return styles;
  const out: Styles = {};
  for (const [prop, value] of Object.entries(styles)) if (!isAnimationStyle(prop)) out[prop] = value;
  return { ...out, ...(canvas ? canvasAnimationStyles(animations) : animationLonghands(animations)) };
}

/**
 * The rules the canvas and the render page put next to the keyframes: the trigger properties don't inherit (a
 * hovered frame's children aren't hovered), a trigger switched on plays its animations, and anything under a
 * paused artboard, or the whole canvas while motion is paused, holds its frame.
 */
export const MOTION_RULES = [
  ...ANIMATION_TRIGGERS.filter((trigger) => trigger !== "load").map(
    (trigger) => `@property ${triggerProperty(trigger)} { syntax: "*"; inherits: false; }`,
  ),
  ...ANIMATION_TRIGGERS.filter((trigger) => trigger !== "load").map(
    (trigger) => `[data-anim-on~="${trigger.toLowerCase()}"] { ${triggerProperty(trigger)}: running; }`,
  ),
  "[data-motion-paused] [data-node-id], [data-node-id][data-motion-paused] { animation-play-state: paused !important; }",
].join("\n");

/**
 * The @keyframes rules for a file: its shared keyframes, then the presets its own don't shadow. `names` limits them
 * to those (code export writes only what it uses). Every body is sanitized again on the way out (keyframes.ts).
 */
export function keyframesCss(keyframes: Iterable<[string, KeyframesEntry]>, names?: Iterable<string>): string {
  const wanted = names ? new Set(names) : null;
  const rules: string[] = [];
  const own = new Set<string>();
  for (const [name, entry] of keyframes) {
    own.add(name);
    if (wanted && !wanted.has(name)) continue;
    const rule = keyframesRule(name, entry.css);
    if (rule) rules.push(rule);
  }
  for (const preset of ANIMATION_PRESETS) {
    if (own.has(preset.id) || (wanted && !wanted.has(preset.id))) continue;
    rules.push(keyframesRule(preset.id, preset.css));
  }
  return rules.join("\n");
}

/** The keyframes body an animation plays: the file's own by its name, else the preset's. */
export function keyframesBody(
  name: string,
  keyframes: { get(name: string): KeyframesEntry | undefined },
): string | null {
  return keyframes.get(name)?.css ?? animationPreset(name)?.css ?? null;
}

// ---- Reading animation CSS (paste, write_html) ----

const TIME = /^(-?[\d.]+)(ms|s)$/i;
const DIRECTIONS = new Set<string>(ANIMATION_DIRECTIONS);
const FILLS = new Set<string>(ANIMATION_FILL_MODES);
const PLAY_STATES = new Set(["running", "paused"]);

/** Prototype easing ids for the CSS a browser would write, so pasted easings read as the inspector's names. */
const EASING_IDS = new Map<string, string>(Object.entries(EASINGS).map(([id, css]) => [css.replace(/\s+/g, ""), id]));

function readTime(token: string): number | null {
  const match = TIME.exec(token);
  if (!match) return null;
  const value = Number(match[1]) * ((match[2] as string).toLowerCase() === "s" ? 1000 : 1);
  return Number.isFinite(value) ? value : null;
}

function readEasing(token: string): string | null {
  const compact = token.replace(/\s+/g, "");
  const id = EASING_IDS.get(compact);
  if (id) return id;
  if (CSS_EASINGS.has(token)) return token;
  const normalized = token
    .replace(/\s*,\s*/g, ", ")
    .replace(/\(\s*/g, "(")
    .replace(/\s*\)/g, ")");
  return isAnimationEasing(normalized) ? normalized : null;
}

/** One entry of the `animation` shorthand into an animation (without a trigger), or null when it names nothing. */
function readShorthandEntry(entry: string): Partial<Animation> | null {
  const out: Partial<Animation> = {};
  const times: number[] = [];
  for (const token of splitTopLevel(entry.trim(), " ").filter(Boolean)) {
    const time = readTime(token);
    if (time !== null) {
      times.push(time);
      continue;
    }
    const easing = readEasing(token);
    if (easing && !out.easing) {
      out.easing = easing;
      continue;
    }
    if (token === "infinite") out.iterations = "infinite";
    else if (/^[\d.]+$/.test(token)) out.iterations = Number(token);
    else if (DIRECTIONS.has(token) && !out.direction) out.direction = token as AnimationDirection;
    else if (FILLS.has(token) && !out.fillMode && token !== "none") out.fillMode = token as AnimationFillMode;
    else if (PLAY_STATES.has(token)) continue;
    else if (!out.name) out.name = token.replace(/^["']|["']$/g, "");
  }
  if (times[0] !== undefined) out.duration = times[0];
  if (times[1] !== undefined) out.delay = times[1];
  if (!out.name || out.name === "none") return null;
  return out;
}

/**
 * Animation CSS in a style map (the `animation` shorthand and its longhands, as paste and write_html read them) as
 * animations, with the styles left once they are taken out. Entries that don't make a valid animation are dropped,
 * and so are the properties: an animation is either a field or nothing.
 */
export function liftAnimationStyles(styles: Styles, base?: Animation[]): { styles: Styles; animations: Animation[] } {
  const keys = Object.keys(styles).filter(isAnimationStyle);
  if (!keys.length) return { styles, animations: [] };
  const rest: Styles = {};
  for (const [prop, value] of Object.entries(styles)) if (!isAnimationStyle(prop)) rest[prop] = value;
  // With no shorthand and no names, longhands tune `base` (the list a layer plays), entry by entry, as CSS reads them
  // against the animation-name a layer already has.
  const tuning = !!base && !styles.animation && !styles.animationName;
  const entries: Partial<Animation>[] = tuning
    ? copyAnimations(base)
    : (styles.animation ? splitTopLevel(styles.animation, ",") : [])
        .map(readShorthandEntry)
        .filter((entry): entry is Partial<Animation> => !!entry);
  const longhand = (prop: string) =>
    styles[prop] ? splitTopLevel(styles[prop] as string, ",").map((s) => s.trim()) : null;
  const names = longhand("animationName");
  if (names)
    for (const [i, name] of names.entries()) entries[i] = { ...entries[i], name: name.replace(/^["']|["']$/g, "") };
  const apply = (prop: string, set: (entry: Partial<Animation>, value: string) => void) => {
    const values = longhand(prop);
    if (!values) return;
    // Lists shorter than the names repeat, as CSS does.
    for (const [i, entry] of entries.entries()) set(entry, values[i % values.length] as string);
  };
  apply("animationDuration", (entry, value) => {
    const time = readTime(value);
    if (time !== null) entry.duration = time;
  });
  apply("animationDelay", (entry, value) => {
    const time = readTime(value);
    if (time !== null) entry.delay = time;
  });
  apply("animationTimingFunction", (entry, value) => {
    const easing = readEasing(value);
    if (easing) entry.easing = easing;
  });
  apply("animationIterationCount", (entry, value) => {
    entry.iterations = value === "infinite" ? "infinite" : Number(value);
  });
  apply("animationDirection", (entry, value) => {
    if (DIRECTIONS.has(value)) entry.direction = value as AnimationDirection;
  });
  apply("animationFillMode", (entry, value) => {
    if (FILLS.has(value)) entry.fillMode = value as AnimationFillMode;
  });
  const animations: Animation[] = [];
  for (const [i, entry] of entries.entries()) {
    if (!entry.name || entry.name === "none") continue;
    try {
      animations.push(normalizeAnimation({ ...entry, duration: entry.duration || undefined }));
    } catch {
      // Not a name a layer can play (a CSS keyword, a bad value): left out, or left as it was when tuning.
      if (tuning && base?.[i]) animations.push({ ...base[i] });
    }
    if (animations.length >= MAX_ANIMATIONS) break;
  }
  return { styles: rest, animations };
}
