import { EASINGS } from "./prototype-model";

// Shared keyframes: named @keyframes bodies a file keeps on its shell (doc.ts keyframesMap), which layers' animations
// play by name (animation.ts). Keyframe text is one of the few places where text written by a person or an agent goes
// straight into a <style> element, on the canvas, on the server's render page and in exported code, so this module
// is the security boundary for it. Text is never passed through: it is read into steps of offsets and declarations,
// each part checked against what a keyframe may hold, and written out again from what was kept.
//   - Selectors are from, to or a percentage from 0 to 100.
//   - Properties are plain CSS names (custom properties too). behavior, -moz-binding and the like are refused.
//   - Values may only call functions on an allowlist. url() may only point at this deployment's assets (or hold an
//     inline raster picture). Backslashes, at signs, angle brackets, braces, semicolons, comments and unbalanced
//     quotes or brackets are refused, so nothing can end the block, the rule or the <style> element early, hide a
//     name behind an escape, or bring in a rule like @import.

/** One step of a keyframes rule: where it sits (0 to 100, one or more) and what it sets there, in order. */
export type KeyframeStep = { offsets: number[]; declarations: [string, string][] };

export type KeyframesEntry = { css: string };

/** What a sanitizer pass kept, as text and as steps, and why it left anything out. */
export type SanitizedKeyframes = { css: string; steps: KeyframeStep[]; errors: string[] };

const MAX_LENGTH = 20_000;
const MAX_STEPS = 100;
const MAX_DECLARATIONS = 60;

/** Functions a keyframe value may call. url() is checked on top (assets only). */
const FUNCTIONS = new Set([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
  "color-mix",
  "light-dark",
  "var",
  "calc",
  "min",
  "max",
  "clamp",
  "round",
  "abs",
  "sign",
  "mod",
  "rem",
  "sin",
  "cos",
  "tan",
  "sqrt",
  "pow",
  "translate",
  "translatex",
  "translatey",
  "translatez",
  "translate3d",
  "rotate",
  "rotatex",
  "rotatey",
  "rotatez",
  "rotate3d",
  "scale",
  "scalex",
  "scaley",
  "scalez",
  "scale3d",
  "skew",
  "skewx",
  "skewy",
  "matrix",
  "matrix3d",
  "perspective",
  "cubic-bezier",
  "steps",
  "linear",
  "linear-gradient",
  "radial-gradient",
  "conic-gradient",
  "repeating-linear-gradient",
  "repeating-radial-gradient",
  "repeating-conic-gradient",
  "blur",
  "brightness",
  "contrast",
  "drop-shadow",
  "grayscale",
  "hue-rotate",
  "invert",
  "opacity",
  "saturate",
  "sepia",
  "inset",
  "circle",
  "ellipse",
  "polygon",
  "rect",
  "xywh",
  "path",
  "fit-content",
  "minmax",
  "repeat",
  "url",
]);

/** Properties a keyframe may never set: ones that ran script in old browsers, or say what an element is. */
const DENIED_PROPERTIES = new Set(["behavior", "-moz-binding", "-ms-behavior", "content", "display", "position"]);

/**
 * Keyframe names CSS reads as something else: animation-name's keywords (none, inherit and the like), the words the
 * animation shorthand reads as timing, direction, fill or play state, and the prototype easing ids an animation's
 * easing may name (animation.ts). Checked lowercased.
 */
const RESERVED_NAMES = new Set([
  "none",
  "initial",
  "inherit",
  "unset",
  "revert",
  "revert-layer",
  "default",
  "linear",
  "ease",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "step-start",
  "step-end",
  "infinite",
  "normal",
  "reverse",
  "alternate",
  "alternate-reverse",
  "forwards",
  "backwards",
  "both",
  "running",
  "paused",
  ...Object.keys(EASINGS).map((id) => id.toLowerCase()),
]);

const RASTER_DATA = /^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=]+$/i;

/**
 * Where url() in keyframes may point, beyond inline raster pictures: this deployment's asset bases (absolute, like
 * "https://assets.example.com", or the site's "/assets" path). Set once by the editor and the server from their env;
 * with none set, only inline pictures and same-origin "/assets/" paths pass.
 */
let assetBases: string[] = [];

export function setKeyframeAssetBases(bases: string[]): void {
  assetBases = bases.map((base) => base.trim().replace(/\/+$/, "")).filter(Boolean);
}

/** Whether url() may load this: an inline raster picture, or one of this deployment's assets. */
export function keyframeAssetAllowed(url: string): boolean {
  if (RASTER_DATA.test(url)) return true;
  // Asset keys are letters, digits, -, _ and dots (convex/lib/assets.ts ASSET_KEY), so a path never needs a percent
  // escape. One is refused outright: the URL parser reads %2e%2e as .., and a server may decode %252e%252e twice.
  if (url.includes("%") || url.includes("..") || url.includes("\\")) return false;
  if (/^\/assets\/[\w./-]+$/.test(url)) return resolvesUnder(url, "/assets/");
  return assetBases.some((base) => url.startsWith(`${base}/`) && resolvesUnder(url, `${base}/`));
}

/** Whether a URL, once the URL parser has resolved its dot segments, still sits under a prefix. */
function resolvesUnder(url: string, prefix: string): boolean {
  const origin = "https://straye.invalid";
  try {
    const at = (text: string) => new URL(text, origin).href;
    return at(url).startsWith(at(prefix));
  } catch {
    return false;
  }
}

/** Whether a name may name shared keyframes: a CSS identifier, not one CSS reads as a keyword. */
export function isKeyframesName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(name) && !RESERVED_NAMES.has(name.toLowerCase());
}

/** Why a keyframes name can't be used, or null when it can. */
export function keyframesNameProblem(name: string): string | null {
  if (!name) return "A keyframes name can't be empty.";
  if (RESERVED_NAMES.has(name.toLowerCase())) return `"${name}" is a CSS keyword, so it can't name keyframes.`;
  if (!isKeyframesName(name))
    return `"${name}" isn't a keyframes name: use letters, digits, - and _, starting with a letter or _, up to 64 characters.`;
  return null;
}

/** Checks one value: allowed functions only, url() to assets only, nothing that could end the block or the rule. */
function valueProblem(value: string): string | null {
  if (!value) return "it is empty";
  // An inline picture's url() is the one place a semicolon may stand (data:image/png;base64,...).
  const scan = value.replace(
    /url\(\s*(["']?)data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=]+\1\s*\)/gi,
    "url()",
  );
  if (/[\\@<>{};]/.test(scan)) return "it holds a character keyframes may not (\\, @, <, >, {, } or ;)";
  for (const char of value) {
    const code = char.charCodeAt(0);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a) || code === 0x7f) return "it holds a control character";
  }
  if (/\/\*|\*\//.test(value)) return "it holds a comment";
  if (/javascript:|vbscript:|expression\s*\(/i.test(value)) return "it looks like script";
  // Quotes and brackets must close inside the value, or the browser would read past its end.
  let depth = 0;
  let quote: string | null = null;
  for (const char of value) {
    if (quote) {
      if (char === quote) quote = null;
      else if (char === "\n" || char === "\r") return "a string in it runs over a line";
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") {
      depth--;
      if (depth < 0) return "a bracket in it closes before it opens";
    }
  }
  if (quote) return "a string in it never ends";
  if (depth !== 0) return "a bracket in it never closes";
  // Every function call, outside strings, must be one keyframes may make.
  const unquoted = value.replace(/"[^"]*"|'[^']*'/g, '""');
  for (const match of unquoted.matchAll(/(-?[A-Za-z_][\w-]*)\s*\(/g)) {
    const name = (match[1] as string).toLowerCase();
    if (!FUNCTIONS.has(name)) return `${name}() isn't allowed in keyframes`;
  }
  // Every url() must read as one whole link, and point at an asset.
  const urls = [...value.matchAll(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']*))\s*\)/gi)];
  if (urls.length !== (unquoted.match(/url\s*\(/gi) ?? []).length) return "a url() in it can't be read";
  for (const match of urls) {
    const url = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!keyframeAssetAllowed(url))
      return `url(${url}) doesn't point at one of this file's assets: add the image to the file, then use its URL`;
  }
  return null;
}

function propertyProblem(prop: string): string | null {
  if (!/^(--[A-Za-z0-9_-]+|-?[a-z][a-z0-9-]*)$/.test(prop)) return `"${prop}" isn't a CSS property name`;
  if (DENIED_PROPERTIES.has(prop)) return `${prop} can't be animated here`;
  return null;
}

/** A selector list's offsets (0 to 100), or null when any part isn't from, to or a percentage. */
function readOffsets(selector: string): number[] | null {
  const offsets: number[] = [];
  for (const part of selector.split(",")) {
    const text = part.trim().toLowerCase();
    if (text === "from") offsets.push(0);
    else if (text === "to") offsets.push(100);
    else {
      const match = /^(\d{1,3}(?:\.\d+)?|\.\d+)%$/.exec(text);
      const value = match ? Number(match[1]) : Number.NaN;
      if (!Number.isFinite(value) || value < 0 || value > 100) return null;
      offsets.push(Math.round(value * 1000) / 1000);
    }
  }
  return offsets.length ? offsets : null;
}

/** Splits a declaration block on semicolons outside strings and brackets. */
function splitDeclarations(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth++;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === ";" && depth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(body.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** Finds the brace closing the block opened at `open`, outside strings, or -1. */
function closingBrace(text: string, open: number): number {
  let quote: string | null = null;
  for (let i = open + 1; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === quote || char === "\n") quote = null;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "}") return i;
  }
  return -1;
}

/**
 * Reads keyframes text (a body like `from { opacity: 0 } to { opacity: 1 }`, or a whole `@keyframes name { ... }`
 * rule) into steps, keeping what is allowed and saying why anything else was left out. `css` is the kept steps written
 * out again, safe to put in a <style> element. `name` is the rule's name when the text was a whole rule.
 */
export function sanitizeKeyframes(input: string): SanitizedKeyframes & { name?: string } {
  const errors: string[] = [];
  if (typeof input !== "string") return { css: "", steps: [], errors: ["Keyframes must be text."] };
  let text = input.length > MAX_LENGTH ? "" : input;
  if (input.length > MAX_LENGTH) errors.push(`Keyframes are limited to ${MAX_LENGTH} characters.`);
  // Comments go first, as CSS drops them; one left open drops the rest, as CSS would.
  text = text.replace(/\/\*[\s\S]*?(\*\/|$)/g, " ");
  let name: string | undefined;
  const rule = /^\s*@(?:-webkit-)?keyframes\s+([^\s{]+)\s*\{/i.exec(text);
  if (rule) {
    name = (rule[1] as string).replace(/^["']|["']$/g, "");
    const close = text.lastIndexOf("}");
    const after = close > rule[0].length ? text.slice(close + 1).trim() : "";
    if (after) errors.push(`"${clip(after)}" comes after the end of the keyframes rule.`);
    text = text.slice(rule[0].length, close > rule[0].length ? close : text.length);
  }
  const steps: KeyframeStep[] = [];
  let at = 0;
  while (at < text.length) {
    const open = text.indexOf("{", at);
    if (open === -1) {
      if (text.slice(at).trim()) errors.push(`"${clip(text.slice(at))}" isn't inside a keyframe block.`);
      break;
    }
    const selector = text.slice(at, open).trim();
    const close = closingBrace(text, open);
    const body = text.slice(open + 1, close === -1 ? text.length : close);
    at = close === -1 ? text.length : close + 1;
    if (close === -1) errors.push(`The block for "${clip(selector)}" never closes.`);
    if (/[@{]/.test(selector) || /\{/.test(body)) {
      errors.push(`Keyframes can't hold other rules ("${clip(selector)}").`);
      continue;
    }
    const offsets = readOffsets(selector);
    if (!offsets) {
      errors.push(`"${clip(selector)}" isn't a keyframe: use from, to or a percentage from 0% to 100%.`);
      continue;
    }
    const declarations: [string, string][] = [];
    for (const part of splitDeclarations(body)) {
      const colon = part.indexOf(":");
      if (colon === -1) {
        errors.push(`"${clip(part)}" isn't a declaration (property: value).`);
        continue;
      }
      const raw = part.slice(0, colon).trim();
      const prop = raw.startsWith("--") ? raw : raw.toLowerCase();
      const value = part
        .slice(colon + 1)
        .replace(/\s*!\s*important\s*$/i, "")
        .replace(/\s+/g, " ")
        .trim();
      const problem = propertyProblem(prop) ?? (valueProblem(value) && `${prop}: ${valueProblem(value)}`);
      if (problem) {
        errors.push(`${problem}.`.replace(/\.\.$/, "."));
        continue;
      }
      if (declarations.length >= MAX_DECLARATIONS) {
        errors.push(`A keyframe holds at most ${MAX_DECLARATIONS} declarations.`);
        break;
      }
      declarations.push([prop, value]);
    }
    if (steps.length >= MAX_STEPS) {
      errors.push(`Keyframes hold at most ${MAX_STEPS} steps.`);
      break;
    }
    steps.push({ offsets, declarations });
  }
  return { css: writeKeyframeSteps(steps), steps, errors, ...(name !== undefined ? { name } : {}) };
}

/** Steps written as a keyframes body, one per line. Only ever called with checked steps. */
export function writeKeyframeSteps(steps: KeyframeStep[]): string {
  return steps
    .map(
      ({ offsets, declarations }) =>
        `${offsets.map((offset) => `${offset}%`).join(", ")} { ${declarations.map(([prop, value]) => `${prop}: ${value};`).join(" ")} }`,
    )
    .join("\n");
}

/** A whole @keyframes rule for a name and a body, sanitized again on the way out: what goes in a <style>. */
export function keyframesRule(name: string, css: string): string {
  if (!isKeyframesName(name)) return "";
  const { css: clean } = sanitizeKeyframes(css);
  return `@keyframes ${name} {\n${clean
    .split("\n")
    .filter(Boolean)
    .map((line) => `  ${line}`)
    .join("\n")}\n}`;
}

/**
 * The @keyframes rules in a stylesheet (a pasted <style>, write_html's), each sanitized, with what the sanitizer
 * said about it. Everything else in the stylesheet is ignored.
 */
export function keyframesInStylesheet(css: string): { name: string; css: string; errors: string[] }[] {
  const out: { name: string; css: string; errors: string[] }[] = [];
  const text = css.replace(/\/\*[\s\S]*?(\*\/|$)/g, " ");
  const pattern = /@(?:-webkit-)?keyframes\s+([^\s{]+)\s*\{/gi;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    // The rule runs to the brace that balances its opening one.
    let depth = 1;
    let i = match.index + match[0].length;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}") depth--;
    }
    const body = text.slice(match.index + match[0].length, depth === 0 ? i - 1 : text.length);
    const name = (match[1] as string).replace(/^["']|["']$/g, "");
    const sanitized = sanitizeKeyframes(body);
    const nameProblem = keyframesNameProblem(name);
    out.push({ name, css: sanitized.css, errors: nameProblem ? [nameProblem, ...sanitized.errors] : sanitized.errors });
    pattern.lastIndex = i;
  }
  return out;
}

/** Reads stored keyframes defensively: a string body, sanitized, or null. */
export function readKeyframesEntry(value: unknown): KeyframesEntry | null {
  if (!value || typeof value !== "object" || typeof (value as KeyframesEntry).css !== "string") return null;
  return { css: sanitizeKeyframes((value as KeyframesEntry).css).css };
}

const clip = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat;
};
