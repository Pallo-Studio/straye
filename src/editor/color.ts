// Colour parsing and formatting for the inspector and the colour picker. Values stay CSS strings in the doc; this
// only reads them into numbers for the picker and writes them back as hex (or rgb with alpha).

export type RGBA = { r: number; g: number; b: number; a: number };
export type HSVA = { h: number; s: number; v: number; a: number };

const NAMED: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  gray: "#808080",
  grey: "#808080",
  orange: "#ffa500",
  yellow: "#ffff00",
  purple: "#800080",
  pink: "#ffc0cb",
  transparent: "#00000000",
};

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

export function parseColor(input: string | undefined | null): RGBA | null {
  if (!input) return null;
  const value = input.trim().toLowerCase();
  const named = NAMED[value];
  if (named) return parseColor(named);
  const hex = /^#([0-9a-f]{3,8})$/.exec(value);
  if (hex?.[1]) {
    let digits = hex[1];
    if (digits.length === 3 || digits.length === 4) digits = digits.replace(/./g, (char) => char + char);
    if (digits.length !== 6 && digits.length !== 8) return null;
    const n = (i: number) => Number.parseInt(digits.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: digits.length === 8 ? n(6) / 255 : 1 };
  }
  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(value);
  if (fn?.[1] && fn[2] !== undefined) {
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
      return {
        r: Math.round(clamp(r, 0, 255)),
        g: Math.round(clamp(g, 0, 255)),
        b: Math.round(clamp(b, 0, 255)),
        a: alpha,
      };
    }
    const h = Number.parseFloat(parts[0] ?? "0");
    const s = num(parts[1], 1);
    const l = num(parts[2], 1);
    if ([h, s, l].some(Number.isNaN)) return null;
    return { ...hslToRgb(h, s, l), a: alpha };
  }
  return null;
}

function hslToRgb(h: number, s: number, l: number) {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return { r: Math.round(f(0) * 255), g: Math.round(f(8) * 255), b: Math.round(f(4) * 255) };
}

export function rgbToHsv({ r, g, b, a }: RGBA): HSVA {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max, a };
}

export function hsvToRgb({ h, s, v, a }: HSVA): RGBA {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return { r: Math.round(f(5) * 255), g: Math.round(f(3) * 255), b: Math.round(f(1) * 255), a };
}

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0").toUpperCase();

/** "296FF0", no hash, for the hex field. */
export function toHexDigits({ r, g, b }: RGBA): string {
  return `${hex2(r)}${hex2(g)}${hex2(b)}`;
}

/** How a colour is written into the doc: #RRGGBB when opaque, rgb(r g b / a) otherwise. */
export function formatColor(color: RGBA): string {
  if (color.a >= 1) return `#${toHexDigits(color)}`;
  return `rgb(${color.r} ${color.g} ${color.b} / ${Math.round(color.a * 1000) / 1000})`;
}

export function withAlpha(value: string, alpha: number): string | null {
  const color = parseColor(value);
  return color ? formatColor({ ...color, a: clamp(alpha) }) : null;
}

/** "color-accent" from "var(--color-accent)", or null for a literal. */
export function tokenName(value: string | undefined): string | null {
  const match = /^var\(\s*--([\w-]+)\s*(?:,[^)]*)?\)$/.exec(value?.trim() ?? "");
  return match?.[1] ?? null;
}

export function readableHex(value: string): string {
  const color = parseColor(value);
  return color ? toHexDigits(color) : value;
}
