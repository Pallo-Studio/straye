import { camelToKebab } from "@straye/doc";

// Matching for find_nodes and get_tokens: "*" globs anchored to the whole value, and colours compared by what they
// look like, so "#ccc", "#CCCCCC" and "rgb(204, 204, 204)" are the same colour.

/** A case-insensitive matcher for a glob where "*" stands for any run of characters. */
export function glob(pattern: string): (value: string) => boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  const regex = new RegExp(`^${source}$`, "i");
  return (value) => regex.test(value);
}

/** True when a style property matches a styleName query given in camelCase or kebab-case, with wildcards. */
export function propMatches(query: string, prop: string): boolean {
  const test = glob(query.trim());
  return test(prop) || test(camelToKebab(prop));
}

const NAMED: Record<string, [number, number, number, number]> = {
  white: [255, 255, 255, 1],
  black: [0, 0, 0, 1],
  transparent: [0, 0, 0, 0],
  red: [255, 0, 0, 1],
  green: [0, 128, 0, 1],
  blue: [0, 0, 255, 1],
  gray: [128, 128, 128, 1],
  grey: [128, 128, 128, 1],
};

function channel(part: string, max: number): number {
  const value = part.trim();
  if (value.endsWith("%")) return (Number.parseFloat(value) / 100) * max;
  return Number.parseFloat(value);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

/** A colour as [r, g, b, a] with rgb 0 to 255 and alpha 0 to 1, or null when it isn't one we can read. */
export function parseColor(input: string): [number, number, number, number] | null {
  const value = input.trim().toLowerCase();
  if (NAMED[value]) return NAMED[value];
  const hex = /^#([0-9a-f]{3,8})$/.exec(value)?.[1];
  if (hex) {
    const full =
      hex.length === 3 || hex.length === 4
        ? hex
            .split("")
            .map((char) => char + char)
            .join("")
        : hex;
    if (full.length !== 6 && full.length !== 8) return null;
    const n = (i: number) => Number.parseInt(full.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), full.length === 8 ? Math.round((n(6) / 255) * 1000) / 1000 : 1];
  }
  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(value);
  if (fn) {
    const parts = (fn[2] ?? "").split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const alpha = parts[3] === undefined ? 1 : channel(parts[3], 1);
    if (fn[1]?.startsWith("rgb")) {
      return [channel(parts[0] ?? "0", 255), channel(parts[1] ?? "0", 255), channel(parts[2] ?? "0", 255), alpha];
    }
    const [r, g, b] = hslToRgb(
      Number.parseFloat(parts[0] ?? "0"),
      channel(parts[1] ?? "0", 1),
      channel(parts[2] ?? "0", 1),
    );
    return [r, g, b, alpha];
  }
  return null;
}

export function sameColor(a: string, b: string): boolean {
  const left = parseColor(a);
  const right = parseColor(b);
  if (!left || !right) return a.trim().toLowerCase() === b.trim().toLowerCase();
  return left.every((value, i) => Math.abs(value - (right[i] ?? 0)) < (i === 3 ? 0.01 : 0.5));
}

const COLOR_FRAGMENT =
  /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|oklch|oklab|lab|lch)\([^()]*\)|\b(?:white|black|transparent)\b/gi;

/** Every colour written inside a value, like the stops of a gradient or the colour of a border. */
export function colorFragments(value: string): string[] {
  return value.match(COLOR_FRAGMENT) ?? [];
}

export function isColor(value: string): boolean {
  return parseColor(value) !== null;
}
