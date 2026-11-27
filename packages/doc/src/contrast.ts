import { splitTopLevel } from "./css";
import { shaderColorLiteral } from "./shader";

// Colour contrast as WCAG 2.2 measures it: relative luminance of sRGB colours, and the ratio between two of them.
// Colours are CSS strings as the doc stores them, tokens already resolved by the caller.

export type RGBA = { r: number; g: number; b: number; a: number };

const NAMED: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  gray: "#808080",
  grey: "#808080",
  silver: "#c0c0c0",
  orange: "#ffa500",
  yellow: "#ffff00",
  purple: "#800080",
  pink: "#ffc0cb",
  navy: "#000080",
  teal: "#008080",
  transparent: "#00000000",
};

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

/** A CSS colour as sRGB numbers (0 to 255, alpha 0 to 1), or null for what isn't a plain colour. */
export function parseCssColor(input: string | undefined | null): RGBA | null {
  if (!input) return null;
  const value = input.trim().toLowerCase();
  const named = NAMED[value];
  if (named) return parseCssColor(named);
  const hex = /^#([0-9a-f]{3,8})$/.exec(value);
  if (hex?.[1]) {
    let digits = hex[1];
    if (digits.length === 3 || digits.length === 4) digits = digits.replace(/./g, (char) => char + char);
    if (digits.length !== 6 && digits.length !== 8) return null;
    const n = (i: number) => Number.parseInt(digits.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: digits.length === 8 ? n(6) / 255 : 1 };
  }
  if (/^ok(lab|lch)\(/.test(value)) {
    const literal = shaderColorLiteral(value);
    return literal === value ? null : parseCssColor(literal);
  }
  if (value.startsWith("color-mix(")) return colorMix(value);
  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(value);
  if (!fn?.[1] || fn[2] === undefined) return null;
  const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
  const num = (part: string | undefined, scale: number) =>
    part === undefined
      ? Number.NaN
      : part.endsWith("%")
        ? (Number.parseFloat(part) / 100) * scale
        : Number.parseFloat(part);
  const alpha = parts[3] !== undefined ? clamp(num(parts[3], 1)) : 1;
  if (fn[1].startsWith("rgb")) {
    const [r, g, b] = [num(parts[0], 255), num(parts[1], 255), num(parts[2], 255)];
    if ([r, g, b].some(Number.isNaN)) return null;
    return { r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255), a: alpha };
  }
  const h = Number.parseFloat(parts[0] ?? "0");
  const s = num(parts[1], 1);
  const l = num(parts[2], 1);
  if ([h, s, l].some(Number.isNaN)) return null;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return { r: f(0) * 255, g: f(8) * 255, b: f(4) * 255, a: alpha };
}

/** color-mix() in sRGB: "color-mix(in srgb, #fff 40%, transparent)" or the shorthand without a space. */
function colorMix(value: string): RGBA | null {
  const inner = value.slice("color-mix(".length, -1);
  const args = splitTopLevel(inner, ",").map((part) => part.trim());
  if (args[0]?.startsWith("in ")) args.shift();
  const stop = (part: string | undefined) => {
    if (!part) return null;
    const pieces = splitTopLevel(part, " ").filter(Boolean);
    const percent = pieces.find((piece) => /%$/.test(piece));
    const color = parseCssColor(pieces.filter((piece) => piece !== percent).join(" "));
    return color ? { color, weight: percent ? Number.parseFloat(percent) / 100 : null } : null;
  };
  const a = stop(args[0]);
  const b = stop(args[1]);
  if (!a || !b) return null;
  const wa = a.weight ?? (b.weight === null ? 0.5 : 1 - b.weight);
  const wb = b.weight ?? 1 - wa;
  const alpha = a.color.a * wa + b.color.a * wb;
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  // Premultiplied, as CSS mixes.
  const mix = (key: "r" | "g" | "b") => (a.color[key] * a.color.a * wa + b.color[key] * b.color.a * wb) / alpha;
  return { r: mix("r"), g: mix("g"), b: mix("b"), a: clamp(alpha) };
}

/** `top` painted over an opaque `bottom`. */
export function composite(top: RGBA, bottom: RGBA): RGBA {
  const a = top.a;
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
    a: 1,
  };
}

/** WCAG relative luminance of an opaque colour. */
export function luminance(color: RGBA): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** The contrast ratio between two opaque colours, from 1 to 21. */
export function contrastRatio(a: RGBA, b: RGBA): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * WCAG's large text: 24 px and up, or 18.66 px (14 pt) and up when bold. Large text needs 3:1 for AA and 4.5:1
 * for AAA; other text 4.5:1 and 7:1.
 */
export function isLargeText(fontSizePx: number, fontWeight: number): boolean {
  return fontSizePx >= 24 || (fontSizePx >= 18.66 && fontWeight >= 700);
}

export function contrastNeeds(large: boolean): { aa: number; aaa: number } {
  return large ? { aa: 3, aaa: 4.5 } : { aa: 4.5, aaa: 7 };
}

/** "#1D1D1D" for an opaque colour. */
export function hexOf(color: RGBA): string {
  const two = (n: number) => Math.round(n).toString(16).padStart(2, "0").toUpperCase();
  return `#${two(color.r)}${two(color.g)}${two(color.b)}`;
}
