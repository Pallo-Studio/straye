import {
  type Animation,
  type AnimationTrigger,
  animationShorthand,
  easingCss,
  isAnimationStyle,
  keyframesBody,
} from "./animation";
import { kebabToCamel } from "./css";
import type { CanvasDoc } from "./doc";
import { unmodifiedIcon } from "./icon";
import { sanitizeKeyframes } from "./keyframes";
import type { NodeData, Styles } from "./types";

// Layers' animations (animation.ts) in exported code, as the code export setting asks:
//   css     the default. Keyframes go in a stylesheet with only the ones the code plays. A layer that plays on load
//           keeps the animation longhands in its styles (Tailwind: an animate-[...] class). A layer with a hover or
//           in-view trigger gets a class whose rules start its animations: :hover for hover, and an in-view class a
//           small IntersectionObserver snippet adds, standing in for the canvas's controller. Code has no
//           prototype, so animations set to play from the prototype play on load.
//   motion  JSX only. A layer's animations become a motion element (Motion, "motion/react") with keyframe arrays and
//           transitions: animate for load, whileHover for hover, whileInView for in view. What Motion can't say
//           (tokens, steps() easing, transform functions, a fractional iteration count) stays CSS for that layer, with
//           a comment saying why.
// Generators call styles() and decorate() for each layer through PrototypeCode (prototype-code.ts), and put header(),
// css() and script() where their code keeps such things.

export const ANIMATION_OUTPUTS = ["css", "motion"] as const;
export type AnimationOutput = (typeof ANIMATION_OUTPUTS)[number];

type Format = "inline" | "tailwind" | "html";

type Plan =
  | { kind: "inline"; comment?: string }
  | { kind: "tailwind"; className: string; comment?: string }
  | { kind: "class"; className: string; inView: boolean; comment?: string }
  | { kind: "motion"; props: string };

/** Easings as Motion takes them: a cubic-bezier array, or "linear". */
const CSS_CURVES: Record<string, number[] | "linear"> = {
  linear: "linear",
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
};

/** Values the browser starts from when a layer doesn't set the property, for keyframes that leave an end out. */
const MOTION_REST: Record<string, number> = {
  opacity: 1,
  x: 0,
  y: 0,
  z: 0,
  rotate: 0,
  rotateX: 0,
  rotateY: 0,
  scale: 1,
  scaleX: 1,
  scaleY: 1,
};

/** Motion values: numbers where Motion takes them, CSS text otherwise. */
type MotionValue = number | string;

class CantSay extends Error {}

const round = (value: number) => Math.round(value * 10000) / 10000;

/** A length as Motion takes it: px as a bare number, anything else as CSS text. */
function length(token: string): MotionValue {
  if (token === "0") return 0;
  const px = /^(-?[\d.]+)px$/.exec(token);
  return px ? round(Number(px[1])) : token;
}

function angle(token: string): number {
  const match = /^(-?[\d.]+)(deg|turn|rad)?$/.exec(token);
  if (!match) throw new CantSay(`it turns by ${token}`);
  const n = Number(match[1]);
  return round(match[2] === "turn" ? n * 360 : match[2] === "rad" ? (n * 180) / Math.PI : n);
}

/** One rotate value as the axis it turns about and its angle; throws for a tilted axis. */
function readRotate(value: string): { axis: "rotate" | "rotateX" | "rotateY"; deg: number } {
  const tokens = value.trim().split(/\s+/);
  if (value === "none") return { axis: "rotate", deg: 0 };
  if (tokens.length === 1) return { axis: "rotate", deg: angle(tokens[0] as string) };
  if (tokens.length === 2) {
    const axis = { x: "rotateX", y: "rotateY", z: "rotate" }[tokens[0] as string] as
      | "rotate"
      | "rotateX"
      | "rotateY"
      | undefined;
    if (!axis) throw new CantSay(`it turns about ${tokens[0]}`);
    return { axis, deg: angle(tokens[1] as string) };
  }
  if (tokens.length === 4) {
    const [x, y, z] = tokens.slice(0, 3).map(Number) as [number, number, number];
    const deg = angle(tokens[3] as string);
    const axes = [x, y, z].filter((n) => n !== 0);
    if (axes.length === 1) {
      const sign = Math.sign((axes[0] as number) || 1);
      return { axis: x ? "rotateX" : y ? "rotateY" : "rotate", deg: round(sign * deg) };
    }
    if (axes.length === 0) return { axis: "rotate", deg: 0 };
  }
  throw new CantSay("it turns about a tilted axis");
}

/** One keyframe declaration as Motion values (a CSS property can be several: translate is x, y and z). */
function motionValues(prop: string, value: string): [string, MotionValue][] {
  if (/var\(/.test(value)) throw new CantSay(`${prop} uses a token (var())`);
  if (/calc\(|min\(|max\(|clamp\(/.test(value)) throw new CantSay(`${prop} is worked out with calc()`);
  if (prop === "opacity") {
    const n = /%$/.test(value) ? Number.parseFloat(value) / 100 : Number(value);
    if (!Number.isFinite(n)) throw new CantSay(`opacity is ${value}`);
    return [["opacity", round(n)]];
  }
  if (prop === "translate") {
    if (value === "none")
      return [
        ["x", 0],
        ["y", 0],
      ];
    const tokens = value.split(/\s+/);
    if (tokens.length > 3) throw new CantSay(`translate is ${value}`);
    return tokens.map((token, i) => [["x", "y", "z"][i] as string, length(token)]);
  }
  if (prop === "scale") {
    if (value === "none") return [["scale", 1]];
    const tokens = value
      .split(/\s+/)
      .map((token) => (/%$/.test(token) ? Number.parseFloat(token) / 100 : Number(token)));
    if (tokens.some((n) => !Number.isFinite(n)) || tokens.length > 2) throw new CantSay(`scale is ${value}`);
    if (tokens.length === 1) return [["scale", round(tokens[0] as number)]];
    return [
      ["scaleX", round(tokens[0] as number)],
      ["scaleY", round(tokens[1] as number)],
    ];
  }
  if (prop === "transform") throw new CantSay("its keyframes use transform functions");
  if (prop.startsWith("--")) throw new CantSay(`its keyframes set ${prop}`);
  if (prop === "animation-timing-function") throw new CantSay("its keyframes set their own easing");
  return [[kebabToCamel(prop), value]];
}

type Track = { values: MotionValue[]; times: number[] };

/** A keyframes body as Motion tracks, one per value, with both ends filled from the layer or the CSS default. */
function motionTracks(css: string, node: NodeData): Map<string, Track> {
  const { steps } = sanitizeKeyframes(css);
  const points = new Map<string, Map<number, MotionValue>>();
  const set = (prop: string, offset: number, value: MotionValue) => {
    const track = points.get(prop) ?? new Map<number, MotionValue>();
    track.set(offset, value);
    points.set(prop, track);
  };
  // Rotations about different axes, step by step: each step's turn is about one axis and none about the others.
  const rotations: { offset: number; axis: string; deg: number }[] = [];
  for (const step of steps)
    for (const [prop, value] of step.declarations) {
      if (prop === "rotate") {
        const { axis, deg } = readRotate(value);
        for (const offset of step.offsets) rotations.push({ offset, axis, deg });
        continue;
      }
      for (const [name, motion] of motionValues(prop, value))
        for (const offset of step.offsets) set(name, offset, motion);
    }
  const axes = new Set(rotations.map((rotation) => rotation.axis));
  for (const { offset, axis, deg } of rotations) for (const other of axes) set(other, offset, other === axis ? deg : 0);
  const out = new Map<string, Track>();
  for (const [prop, track] of points) {
    for (const end of [0, 100]) {
      if (track.has(end)) continue;
      const own = node.styles[prop];
      const rest: MotionValue | undefined =
        own === undefined ? MOTION_REST[prop] : prop in MOTION_REST && Number.isFinite(Number(own)) ? Number(own) : own;
      if (rest === undefined) throw new CantSay(`its keyframes leave ${prop} to the layer, which doesn't set it`);
      track.set(end, rest);
    }
    const offsets = [...track.keys()].sort((a, b) => a - b);
    out.set(prop, {
      values: offsets.map((offset) => track.get(offset) as MotionValue),
      times: offsets.map((o) => o / 100),
    });
  }
  if (!out.size) throw new CantSay("its keyframes are empty");
  return out;
}

function motionEase(easing: string | undefined): number[] | "linear" {
  const css = easingCss(easing);
  const known = CSS_CURVES[css];
  if (known) return known;
  const cubic = /^cubic-bezier\(([^)]*)\)$/.exec(css);
  if (cubic) return (cubic[1] as string).split(",").map((part) => round(Number(part.trim())));
  throw new CantSay(css.startsWith("var(") ? "its easing is a token (var())" : `Motion has no ${css} easing`);
}

/** JS source for a value: numbers bare, text quoted, arrays and objects with spaces as Prettier writes them. */
function js(value: unknown): string {
  if (typeof value === "number") return value === Number.POSITIVE_INFINITY ? "Infinity" : String(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(js).join(", ")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (!entries.length) return "{}";
    return `{ ${entries.map(([key, v]) => `${/^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key)}: ${js(v)}`).join(", ")} }`;
  }
  return "undefined";
}

const evenly = (times: number[]) => times.every((time, i) => Math.abs(time - i / (times.length - 1)) < 1e-6);

/** One trigger's animations as a Motion target with its transitions, and where they start from. */
function motionTarget(
  doc: CanvasDoc,
  node: NodeData,
  list: Animation[],
): { target: Record<string, unknown>; initial: Record<string, MotionValue> } {
  const target: Record<string, unknown> = {};
  const transitions: Record<string, Record<string, unknown>> = {};
  const initial: Record<string, MotionValue> = {};
  for (const animation of list) {
    const css = keyframesBody(animation.name, doc.keyframesMap);
    if (css === null) throw new CantSay(`there are no keyframes named ${animation.name}`);
    const tracks = motionTracks(css, node);
    const iterations = animation.iterations ?? 1;
    if (iterations !== "infinite" && !Number.isInteger(iterations))
      throw new CantSay("it runs a fractional number of times");
    const direction = animation.direction ?? "normal";
    const reversed = direction === "reverse" || direction === "alternate-reverse";
    const fill = animation.fillMode ?? "both";
    const transition: Record<string, unknown> = {
      duration: round(animation.duration / 1000),
      ...(animation.delay ? { delay: round(animation.delay / 1000) } : {}),
      ease: motionEase(animation.easing),
      ...(iterations === "infinite"
        ? { repeat: Number.POSITIVE_INFINITY }
        : iterations > 1
          ? { repeat: iterations - 1 }
          : {}),
      ...(direction.startsWith("alternate") ? { repeatType: "reverse" } : {}),
    };
    for (const [prop, track] of tracks) {
      // A value the keyframes never move (translate's x in a slide up) isn't animated at all.
      if (track.values.every((value) => String(value) === String(track.values[0]))) continue;
      if (prop in target) throw new CantSay(`two of its animations move ${prop}`);
      const values = reversed ? [...track.values].reverse() : track.values;
      const times = reversed ? track.times.map((time) => round(1 - time)).reverse() : track.times;
      // Motion holds the last value; CSS without a forwards fill goes back to the layer's own.
      if (iterations !== "infinite" && !(fill === "forwards" || fill === "both")) {
        const last = values[values.length - 1];
        const own = node.styles[prop] ?? MOTION_REST[prop];
        if (own === undefined || String(last) !== String(own))
          throw new CantSay("it lets go of its last frame (no forwards fill)");
      }
      target[prop] = values;
      transitions[prop] = evenly(times) ? transition : { ...transition, times };
      if (fill === "backwards" || fill === "both") initial[prop] = values[0] as MotionValue;
    }
  }
  const shared = Object.values(transitions);
  const one = shared.every((transition) => js(transition) === js(shared[0]));
  target.transition = one ? shared[0] : transitions;
  return { target, initial };
}

/** A class's rule for one combination of triggers being on. */
function stateRule(selector: string, list: Animation[], hover: boolean, inView: boolean): string | null {
  const entries = list.filter((animation) => hover || animation.trigger !== "hover");
  if (!entries.length) return null;
  const states = entries.map((animation) => (animation.trigger === "inView" && !inView ? "paused" : "running"));
  const play = states.every((state) => state === "running") ? "" : ` animation-play-state: ${states.join(", ")};`;
  return `${selector} { animation: ${entries.map(animationShorthand).join(", ")};${play} }`;
}

/** The snippet that adds the in-view class to layers as they scroll into view, standing in for the canvas. */
const IN_VIEW_SCRIPT = `const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("in-view");
      observer.unobserve(entry.target);
    }
  },
  { threshold: 0.2 },
);
for (const element of document.querySelectorAll("[data-animate-in-view]")) observer.observe(element);`;

/** The first tag of an element string: its indent and name. */
const OPEN = /^(\s*)<([A-Za-z][\w.-]*)/;

export class AnimationCode {
  private plans = new Map<string, Plan>();
  private names = new Set<string>();
  private rules: string[] = [];
  private count = 0;
  private inView = false;
  private prototype = false;
  private motionUsed = false;

  constructor(
    private readonly doc: CanvasDoc,
    private readonly format: Format,
    readonly output: AnimationOutput = "css",
  ) {}

  /** Notes keyframes some code plays outside a layer's own list (an instance's override passed as a prop). */
  use(list: Animation[] | undefined): void {
    for (const animation of list ?? []) {
      this.names.add(animation.name);
      if (animation.trigger === "prototype") this.prototype = true;
    }
  }

  /** A layer's styles for its element: animation longhands kept only where they play inline. */
  styles(node: NodeData, styles: Styles): Styles {
    if (!node.animation?.length) return styles;
    const plan = this.plan(node);
    if (plan.kind === "inline") return styles;
    const out: Styles = {};
    for (const [prop, value] of Object.entries(styles)) if (!isAnimationStyle(prop)) out[prop] = value;
    return out;
  }

  /** A layer's element with its class, its in-view marker, or as a motion element. */
  decorate(element: string, node: NodeData, options: { usage?: boolean } = {}): string {
    if (!node.animation?.length || options.usage) return element;
    const plan = this.plan(node);
    const html = this.format === "html";
    let out = element;
    if (plan.kind === "motion") return motionize(out, plan.props);
    if ("comment" in plan && plan.comment && !html)
      out = out.replace(OPEN, (_, pad: string, tag: string) => `${pad}<${tag} /* ${plan.comment} */`);
    if (plan.kind === "tailwind") out = addClass(out, plan.className, html);
    if (plan.kind === "class") {
      out = addClass(out, plan.className, html);
      if (plan.inView)
        out = out.replace(
          OPEN,
          (_, pad: string, tag: string) => `${pad}<${tag} data-animate-in-view${html ? "" : '=""'}`,
        );
    }
    return out;
  }

  private plan(node: NodeData): Plan {
    const known = this.plans.get(node.id);
    if (known) return known;
    const list = node.animation ?? [];
    let comment: string | undefined;
    let plan: Plan | null = null;
    if (this.output === "motion" && this.format !== "html") {
      try {
        if (unmodifiedIcon(node)) throw new CantSay("an icon component can't be a motion element");
        plan = { kind: "motion", props: this.motionProps(node, list) };
        this.motionUsed = true;
      } catch (error) {
        if (!(error instanceof CantSay)) throw error;
        comment = `Motion can't play this (${error.message.replace(/\*\//g, "")}), so it animates with CSS`;
      }
    }
    if (!plan) {
      this.use(list);
      const gated = list.some((animation) => animation.trigger === "hover" || animation.trigger === "inView");
      if (gated) plan = this.classPlan(list, comment);
      else if (this.format === "tailwind")
        plan = {
          kind: "tailwind",
          className: `animate-[${list.map((animation) => tailwindValue(animationShorthand(animation))).join(",")}]`,
          ...(comment ? { comment } : {}),
        };
      else plan = { kind: "inline", ...(comment ? { comment } : {}) };
    }
    this.plans.set(node.id, plan);
    return plan;
  }

  private classPlan(list: Animation[], comment?: string): Plan {
    const className = `anim-${++this.count}`;
    const hover = list.some((animation) => animation.trigger === "hover");
    const inView = list.some((animation) => animation.trigger === "inView");
    if (inView) this.inView = true;
    const html = this.format === "html";
    const rules = [
      stateRule(`.${className}`, list, false, false),
      hover ? stateRule(`.${className}:hover${html ? `, .${className}:focus-visible` : ""}`, list, true, false) : null,
      inView ? stateRule(`.${className}.in-view`, list, false, true) : null,
      hover && inView ? stateRule(`.${className}.in-view:hover`, list, true, true) : null,
    ];
    for (const rule of rules) if (rule) this.rules.push(rule);
    return { kind: "class", className, inView, ...(comment ? { comment } : {}) };
  }

  private motionProps(node: NodeData, list: Animation[]): string {
    const groups = new Map<AnimationTrigger, Animation[]>();
    for (const animation of list) {
      const trigger = animation.trigger === "prototype" || !animation.trigger ? "load" : animation.trigger;
      groups.set(trigger, [...(groups.get(trigger) ?? []), animation]);
    }
    const props: string[] = [];
    const initial: Record<string, MotionValue> = {};
    const load = groups.get("load");
    const inView = groups.get("inView");
    const hover = groups.get("hover");
    const loadTarget = load ? motionTarget(this.doc, node, load) : null;
    const viewTarget = inView ? motionTarget(this.doc, node, inView) : null;
    const hoverTarget = hover ? motionTarget(this.doc, node, hover) : null;
    Object.assign(initial, viewTarget?.initial, loadTarget?.initial);
    if (Object.keys(initial).length) props.push(`initial={${js(initial)}}`);
    if (loadTarget) props.push(`animate={${js(loadTarget.target)}}`);
    if (viewTarget) props.push(`whileInView={${js(viewTarget.target)}}`, "viewport={{ once: false }}");
    if (hoverTarget) props.push(`whileHover={${js(hoverTarget.target)}}`);
    return props.join(" ");
  }

  /** Whether any layer's code needs the stylesheet (keyframes, trigger rules). */
  private get needsCss(): boolean {
    return this.names.size > 0 || this.rules.length > 0;
  }

  /** The stylesheet the code's CSS animations need: only the keyframes they play, then the trigger rules. */
  css(): string {
    if (!this.needsCss) return "";
    const parts = [this.doc.keyframesCss(this.names), ...this.rules];
    if (this.prototype) parts.unshift("/* Animations set to play from the prototype play on load here. */");
    return parts.filter(Boolean).join("\n");
  }

  /** The in-view snippet as a script that runs itself, when a layer needs it. */
  script(): string {
    return this.inView && this.needsCss ? `(() => {\n${indentLines(IN_VIEW_SCRIPT)}\n})();` : "";
  }

  /** What goes above JSX: Motion's import, and the stylesheet and snippet as constants to render once. */
  header(): string {
    const parts: string[] = [];
    if (this.motionUsed) parts.push('import { motion } from "motion/react";');
    const css = this.css();
    if (css && this.format === "tailwind")
      parts.push(
        `/* ---- animations.css ----\n   The keyframes the animate-[...] and anim-* classes play. Put it next to your Tailwind CSS.\n\n${css}\n*/`,
      );
    else if (css)
      parts.push(
        `// Animations. Render <style>{animationStyles}</style> once on the page.\nconst animationStyles = \`\n${css
          .replace(/[`\\]/g, "\\$&")
          .split("\n")
          .map((line) => `  ${line}`)
          .join("\n")}\n\`;`,
      );
    if (this.script())
      parts.push(
        `// In-view animations start once their layer scrolls into view. Run this once the page is on screen (in a useEffect).\nconst watchInView = () => {\n${indentLines(IN_VIEW_SCRIPT)}\n};`,
      );
    return parts.join("\n\n");
  }

  /** HTML's block for the code: the stylesheet and the in-view snippet, or "" when nothing animates. */
  htmlBlock(): string {
    const css = this.css();
    if (!css) return "";
    const script = this.script();
    return `<style>\n${css.replace(/<\//g, "<\\/")}\n</style>${script ? `\n<script>\n${script}\n</script>` : ""}`;
  }
}

const indentLines = (text: string) => text.replace(/^/gm, "  ");

/** A Tailwind arbitrary value: spaces as underscores, underscores kept, no spaces after commas. */
function tailwindValue(value: string): string {
  return value.replace(/,\s+/g, ",").replace(/_/g, "\\_").replace(/\s+/g, "_");
}

/** Adds a class to the first tag, merging with a class or className it already has. */
function addClass(element: string, name: string, html: boolean): string {
  const attr = html ? "class" : "className";
  const close = element.search(/\/?>/);
  const head = close === -1 ? element : element.slice(0, close);
  const existing = new RegExp(`\\s${attr}="([^"]*)"`).exec(head);
  if (existing) return element.replace(existing[0], ` ${attr}="${existing[1]} ${name}"`);
  // Written as is: a JSX string attribute keeps backslashes (animate-[my\\_name]) as they are.
  return element.replace(OPEN, (_, pad: string, tag: string) => `${pad}<${tag} ${attr}="${name}"`);
}

/**
 * An element as a motion element with these props. A link that takes no room of its own (prototype-code.ts wraps
 * some elements in one) passes them to the element inside it.
 */
function motionize(element: string, props: string): string {
  const close = element.indexOf(">");
  const head = element.slice(0, close + 1);
  const match = OPEN.exec(element);
  if (!match) return element;
  const tag = match[2] as string;
  if (tag === "a" && /display: "contents"/.test(head) && !/\/>$/.test(head)) {
    const end = element.lastIndexOf("</a>");
    const inner = element.slice(close + 1, end);
    const lead = /^\s*\n?/.exec(inner)?.[0] ?? "";
    return `${head}${lead}${motionize(inner.slice(lead.length), props)}${element.slice(end)}`;
  }
  if (!/^[a-z]/.test(tag)) return element;
  let out = element.replace(OPEN, (_, pad: string) => `${pad}<motion.${tag} ${props}`);
  const closing = new RegExp(`</${tag}>(\\s*)$`);
  if (closing.test(out)) out = out.replace(closing, `</motion.${tag}>$1`);
  return out;
}
