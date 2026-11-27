import { type Paint, parseRgba, type RGBA, type Stop } from "./scene";

// Computed CSS values the exporters read, as plain data: gradients (to paints in absolute coordinates, following
// the CSS Images spec for the gradient line and radial sizes) and box shadows. Pure, so tests cover them.

type Box = { x: number; y: number; width: number; height: number };

const px = (value: string) => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};
/** Splits on commas outside parentheses. */
export function splitList(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === "," && depth === 0) {
      out.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(value.slice(start).trim());
  return out.filter(Boolean);
}

export const COLOR_AT = /^(rgba?\([^)]*\)|color\([^)]*\)|#[0-9a-f]+|transparent)\s*(.*)$/i;

/** Colour stops with positions resolved to 0..1 of `length`, filling the gaps evenly, as CSS does. */
export function readStops(parts: string[], length: number): Stop[] | null {
  const raw: { color: RGBA; at: number | null }[] = [];
  for (const part of parts) {
    const match = COLOR_AT.exec(part.trim());
    if (!match?.[1]) return null;
    const c = parseRgba(match[1]);
    if (!c) return null;
    const positions = (match[2] ?? "").trim().split(/\s+/).filter(Boolean);
    const toOffset = (p: string) => (p.endsWith("%") ? px(p) / 100 : length > 0 ? px(p) / length : 0);
    if (!positions.length) raw.push({ color: c, at: null });
    for (const p of positions) raw.push({ color: c, at: toOffset(p) });
  }
  if (raw.length < 2) return null;
  if (raw[0] && raw[0].at === null) raw[0].at = 0;
  const last = raw[raw.length - 1];
  if (last && last.at === null) last.at = 1;
  // Positions never go backwards.
  let max = 0;
  for (const stop of raw) {
    if (stop.at !== null) {
      stop.at = Math.max(stop.at, max);
      max = stop.at;
    }
  }
  for (let i = 0; i < raw.length; i++) {
    if (raw[i]?.at !== null) continue;
    let j = i;
    while (raw[j]?.at === null) j++;
    const from = raw[i - 1]?.at ?? 0;
    const to = raw[j]?.at ?? 1;
    for (let k = i; k < j; k++) (raw[k] as { at: number | null }).at = from + ((to - from) * (k - i + 1)) / (j - i + 1);
    i = j;
  }
  return raw.map((stop) => ({ offset: stop.at ?? 0, color: stop.color }));
}

const SIDES: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270 };

/** A computed linear or radial gradient to a paint in absolute coordinates, or null when it isn't one. */
export function gradientPaint(value: string, box: Box): Paint | null {
  const match = /^(linear|radial)-gradient\((.*)\)$/s.exec(value.trim());
  if (!match?.[1] || match[2] === undefined) return null;
  const parts = splitList(match[2]);
  // "in oklab" and "in oklch" (interpolation spaces) come off the first part; the stops are blended in that space
  // below, since SVG and PDF gradients blend in sRGB.
  let space: "oklab" | "oklch" | null = null;
  const inSpace = /\bin\s+(oklab|oklch|srgb)\b(?:\s+(?:shorter|longer|increasing|decreasing)\s+hue)?/.exec(
    parts[0] ?? "",
  );
  if (inSpace?.[1]) {
    space = inSpace[1] === "srgb" ? null : (inSpace[1] as "oklab" | "oklch");
    const rest = (parts[0] ?? "").replace(inSpace[0], "").trim();
    if (rest) parts[0] = rest;
    else parts.shift();
  }
  const paint = gradientPaintFrom(match[1] as "linear" | "radial", parts, box);
  if (!paint || paint.kind === "color" || !space) return paint;
  return { ...paint, stops: blendStops(paint.stops, space) };
}

/** The gradient itself, once the interpolation space is off the arguments. */
function gradientPaintFrom(kind: "linear" | "radial", parts: string[], box: Box): Paint | null {
  const { x, y, width: w, height: h } = box;
  if (kind === "linear") {
    let angle = 180;
    const first = parts[0] ?? "";
    if (/^-?[\d.]+(deg|turn|rad|grad)$/.test(first)) {
      parts.shift();
      const n = px(first);
      angle = first.endsWith("turn")
        ? n * 360
        : first.endsWith("rad")
          ? (n * 180) / Math.PI
          : first.endsWith("grad")
            ? n * 0.9
            : n;
    } else if (first.startsWith("to ")) {
      parts.shift();
      const words = first.slice(3).split(/\s+/);
      if (words.length === 1) angle = SIDES[words[0] ?? "bottom"] ?? 180;
      else {
        // A corner: the gradient line is perpendicular to the diagonal between the other two corners.
        const vertical = words.includes("top") ? -1 : 1;
        const horizontal = words.includes("left") ? -1 : 1;
        angle = (Math.atan2(horizontal * h, -vertical * w) * 180) / Math.PI;
      }
    }
    const rad = (angle * Math.PI) / 180;
    const dx = Math.sin(rad);
    const dy = -Math.cos(rad);
    const length = Math.abs(w * dx) + Math.abs(h * dy);
    const stops = readStops(parts, length);
    if (!stops) return null;
    const cx = x + w / 2;
    const cy = y + h / 2;
    // Rounded, so sin(90deg) being 0.9999... does not show up as a stray fraction.
    const r6 = (value: number) => Math.round(value * 1e6) / 1e6 + 0;
    return {
      kind: "linear",
      x1: r6(cx - (dx * length) / 2),
      y1: r6(cy - (dy * length) / 2),
      x2: r6(cx + (dx * length) / 2),
      y2: r6(cy + (dy * length) / 2),
      stops,
    };
  }
  // Radial: [shape] [size] [at position], then stops.
  let shape: "circle" | "ellipse" = "ellipse";
  let size = "farthest-corner";
  let explicit: number[] | null = null;
  let px0 = w / 2;
  let py0 = h / 2;
  const first = parts[0] ?? "";
  if (!COLOR_AT.test(first)) {
    parts.shift();
    const [shapePart = "", atPart] = first.split(/\s+at\s+|^at\s+/);
    const words = shapePart.trim().split(/\s+/).filter(Boolean);
    const lengths: number[] = [];
    for (const word of words) {
      if (word === "circle" || word === "ellipse") shape = word;
      else if (/^(closest|farthest)-(side|corner)$/.test(word)) size = word;
      else lengths.push(word.endsWith("%") ? (px(word) / 100) * (lengths.length ? h : w) : px(word));
    }
    if (lengths.length) explicit = lengths;
    if (lengths.length === 1) shape = "circle";
    if (atPart) {
      const pos = atPart.trim().split(/\s+/);
      const resolve = (part: string | undefined, span: number, keywords: Record<string, number>) => {
        if (!part) return span / 2;
        if (part in keywords) return (keywords[part] as number) * span;
        return part.endsWith("%") ? (px(part) / 100) * span : px(part);
      };
      px0 = resolve(pos[0], w, { left: 0, center: 0.5, right: 1 });
      py0 = resolve(pos[1] ?? "center", h, { top: 0, center: 0.5, bottom: 1 });
    }
  }
  const dxs = [px0, w - px0];
  const dys = [py0, h - py0];
  let rx: number;
  let ry: number;
  if (explicit?.length) {
    rx = explicit[0] as number;
    ry = explicit[1] ?? rx;
  } else {
    const side = size.endsWith("side");
    const pick = size.startsWith("closest") ? Math.min : Math.max;
    if (shape === "circle") {
      const r = side ? pick(...dxs, ...dys) : pick(...dxs.flatMap((ddx) => dys.map((ddy) => Math.hypot(ddx, ddy))));
      rx = ry = r;
    } else {
      rx = pick(...dxs);
      ry = pick(...dys);
      if (!side) {
        rx *= Math.SQRT2;
        ry *= Math.SQRT2;
      }
    }
  }
  const stops = readStops(parts, rx);
  if (!stops) return null;
  return { kind: "radial", cx: x + px0, cy: y + py0, rx: Math.max(rx, 0.01), ry: Math.max(ry, 0.01), stops };
}

export type Shadow = { inset: boolean; x: number; y: number; blur: number; spread: number; color: RGBA };

export function parseBoxShadows(value: string): Shadow[] {
  if (!value || value === "none") return [];
  return splitList(value).flatMap((part) => {
    const colorMatch = /(rgba?\([^)]*\)|color\([^)]*\))/.exec(part);
    const c = colorMatch?.[1] ? parseRgba(colorMatch[1]) : { r: 0, g: 0, b: 0, a: 1 };
    const rest = part.replace(colorMatch?.[0] ?? "", " ");
    const inset = /\binset\b/.test(rest);
    const numbers = rest
      .replace(/\binset\b/, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(px);
    if (!c || c.a <= 0) return [];
    return [
      { inset, x: numbers[0] ?? 0, y: numbers[1] ?? 0, blur: numbers[2] ?? 0, spread: numbers[3] ?? 0, color: c },
    ];
  });
}

/** Where a background image lands: CSS background-size and background-position against the box. */
export function placeImage(
  natural: { width: number; height: number },
  box: Box,
  sizeValue: string,
  positionValue: string,
): Box {
  let width = natural.width;
  let height = natural.height;
  const ratio = natural.width / natural.height;
  const size = sizeValue.trim();
  if (size === "cover" || size === "contain") {
    const scale =
      size === "cover"
        ? Math.max(box.width / natural.width, box.height / natural.height)
        : Math.min(box.width / natural.width, box.height / natural.height);
    width = natural.width * scale;
    height = natural.height * scale;
  } else if (size !== "auto" && size !== "auto auto") {
    const [a = "auto", b = "auto"] = size.split(/\s+/);
    const resolve = (part: string, span: number) => (part.endsWith("%") ? (px(part) / 100) * span : px(part));
    if (a !== "auto") width = resolve(a, box.width);
    if (b !== "auto") height = resolve(b, box.height);
    if (a !== "auto" && b === "auto") height = width / ratio;
    if (a === "auto" && b !== "auto") width = height * ratio;
  }
  const [pxs = "0%", pys = "0%"] = positionValue.trim().split(/\s+/);
  const offset = (part: string, free: number) => (part.endsWith("%") ? (px(part) / 100) * free : px(part));
  return {
    x: box.x + offset(pxs, box.width - width),
    y: box.y + offset(pys, box.height - height),
    width,
    height,
  };
}

// ---- Blending in OKLab and OKLCH ----

const toLinear = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v: number) => {
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, c)) * 255);
};

/** sRGB to OKLab (Björn Ottosson's matrices). */
export function toOklab({ r, g, b }: RGBA): [number, number, number] {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function fromOklab([L, A, B]: [number, number, number], a: number): RGBA {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return {
    r: fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    a,
  };
}

/** A colour part way from one to another, blended in OKLab, or in OKLCH taking the shorter way round the hue. */
export function blendColor(from: RGBA, to: RGBA, t: number, space: "oklab" | "oklch"): RGBA {
  const p = toOklab(from);
  const q = toOklab(to);
  const alpha = from.a + (to.a - from.a) * t;
  if (space === "oklab")
    return fromOklab(
      [0, 1, 2].map((i) => (p[i] as number) + ((q[i] as number) - (p[i] as number)) * t) as [number, number, number],
      alpha,
    );
  const polar = ([L, A, B]: [number, number, number]) => [L, Math.hypot(A, B), Math.atan2(B, A)] as const;
  const [l1, c1, h1] = polar(p);
  const [l2, c2, h2Raw] = polar(q);
  // A grey has no hue: it takes the other colour's, so the blend doesn't swing through an unrelated one.
  let hStart = c1 < 1e-4 ? h2Raw : h1;
  let hEnd = c2 < 1e-4 ? h1 : h2Raw;
  if (hEnd - hStart > Math.PI) hStart += 2 * Math.PI;
  else if (hStart - hEnd > Math.PI) hEnd += 2 * Math.PI;
  const L = l1 + (l2 - l1) * t;
  const C = c1 + (c2 - c1) * t;
  const H = hStart + (hEnd - hStart) * t;
  return fromOklab([L, C * Math.cos(H), C * Math.sin(H)], alpha);
}

/** Stops with in-between stops added, blended in the space, so an sRGB gradient draws the same colours. */
export function blendStops(stops: Stop[], space: "oklab" | "oklch", steps = 8): Stop[] {
  const out: Stop[] = [];
  stops.forEach((stop, i) => {
    out.push(stop);
    const next = stops[i + 1];
    if (!next || next.offset <= stop.offset) return;
    for (let k = 1; k < steps; k++) {
      const t = k / steps;
      out.push({
        offset: stop.offset + (next.offset - stop.offset) * t,
        color: blendColor(stop.color, next.color, t, space),
      });
    }
  });
  return out;
}
