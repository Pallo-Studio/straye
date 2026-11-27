import type { StyleInput, Styles } from "./types";

// Inline style strings to camelCase maps and back. The rules follow React's inline styles, so a style map exports
// to JSX untouched: numbers on length properties mean px, numbers on the unitless ones stay bare.

const UNITLESS = new Set([
  "animationIterationCount",
  "aspectRatio",
  "columnCount",
  "flex",
  "flexGrow",
  "flexShrink",
  "fontWeight",
  "lineClamp",
  "lineHeight",
  "opacity",
  "order",
  "orphans",
  "scale",
  "tabSize",
  "widows",
  "zIndex",
  "zoom",
  "WebkitLineClamp",
  "fillOpacity",
  "strokeOpacity",
  "strokeWidth",
]);

export function camelToKebab(prop: string): string {
  if (prop.startsWith("--")) return prop;
  const kebab = prop.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
  // WebkitLineClamp and msTransform: vendor prefixes gain their leading dash.
  return /^(webkit|moz|ms|o)-/.test(kebab) ? `-${kebab}` : kebab;
}

export function kebabToCamel(prop: string): string {
  const trimmed = prop.trim();
  if (trimmed.startsWith("--")) return trimmed;
  const lower = trimmed.toLowerCase();
  const camel = lower.replace(/-([a-z])/g, (_, char: string) => char.toUpperCase());
  // "-webkit-line-clamp" became "WebkitLineClamp"; "-ms-" stays lower, as React spells it.
  return camel.startsWith("Ms") ? `ms${camel.slice(2)}` : camel;
}

/** One style value as stored: a string, with px added to bare numbers on length properties. */
export function normalizeValue(prop: string, value: string | number): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "0";
    const rounded = Math.round(value * 1000) / 1000;
    return UNITLESS.has(prop) || rounded === 0 ? String(rounded) : `${rounded}px`;
  }
  return value.replace(/\s*!important\s*$/i, "").trim();
}

/** Splits on `separator` outside parentheses and quotes, so `url(data:...;base64,...)` survives. */
export function splitTopLevel(input: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "(") depth++;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (char === separator && depth === 0) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

/** `style="..."` to a camelCase map. Later declarations win, as in the browser. */
export function parseStyleAttribute(style: string): Styles {
  const out: Styles = {};
  for (const declaration of splitTopLevel(style, ";")) {
    const colon = declaration.indexOf(":");
    if (colon <= 0) continue;
    const prop = kebabToCamel(declaration.slice(0, colon));
    const value = normalizeValue(prop, declaration.slice(colon + 1));
    if (prop && value) out[prop] = value;
  }
  return out;
}

export function serializeStyles(styles: Styles): string {
  return Object.entries(styles)
    .map(([prop, value]) => `${camelToKebab(prop)}: ${value}`)
    .join("; ");
}

const SIDES = ["Top", "Right", "Bottom", "Left"];
const BORDER_PARTS = ["Width", "Style", "Color"];
const LONGHANDS: Record<string, string[]> = {
  border: [
    ...BORDER_PARTS.map((part) => `border${part}`),
    ...SIDES.map((side) => `border${side}`),
    ...SIDES.flatMap((side) => BORDER_PARTS.map((part) => `border${side}${part}`)),
  ],
  ...Object.fromEntries(SIDES.map((side) => [`border${side}`, BORDER_PARTS.map((part) => `border${side}${part}`)])),
  ...Object.fromEntries(BORDER_PARTS.map((part) => [`border${part}`, SIDES.map((side) => `border${side}${part}`)])),
  borderRadius: ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"],
  padding: SIDES.map((side) => `padding${side}`),
  margin: SIDES.map((side) => `margin${side}`),
  inset: ["top", "right", "bottom", "left"],
  gap: ["rowGap", "columnGap"],
  outline: ["outlineWidth", "outlineStyle", "outlineColor"],
  overflow: ["overflowX", "overflowY"],
  flex: ["flexGrow", "flexShrink", "flexBasis"],
  gridColumn: ["gridColumnStart", "gridColumnEnd"],
  gridRow: ["gridRowStart", "gridRowEnd"],
  background: [
    "backgroundColor",
    "backgroundImage",
    "backgroundSize",
    "backgroundPosition",
    "backgroundRepeat",
    "backgroundClip",
    "backgroundOrigin",
    "backgroundAttachment",
  ],
};

/**
 * The longhands a shorthand sets, as CSS does: writing `border` resets `borderColor`, so a style map that keeps the old
 * longhand next to the new shorthand would draw (and copy) the old colour.
 */
export function longhandsOf(prop: string): string[] {
  return LONGHANDS[prop] ?? [];
}

/** Applies writes to a map: numbers normalised, null and "" removed. Returns a new map. */
export function mergeStyles(base: Styles, input: StyleInput): Styles {
  const out = { ...base };
  for (const [prop, value] of Object.entries(input)) {
    if (value === null || value === undefined || value === "") delete out[prop];
    else out[prop] = normalizeValue(prop, value);
  }
  return out;
}

/** "24px" to 24, anything else (auto, 50%, var(--x)) to null. */
export function px(value: string | undefined): number | null {
  if (value === undefined) return null;
  const match = /^(-?\d*\.?\d+)(px)?$/.exec(value.trim());
  return match ? Number(match[1]) : null;
}

/** The CSS variable names a value refers to: "var(--a, var(--b))" gives ["a", "b"]. */
export function tokenRefs(value: string): string[] {
  return Array.from(value.matchAll(/var\(\s*--([\w-]+)/g), (match) => match[1] as string);
}
