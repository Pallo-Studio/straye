import { px, splitTopLevel } from "@straye/doc";

// Reading and writing the CSS values the inspector edits as lists: shadows, filters, background layers and
// gradients, plus the outline and border shorthands. Anything these can't read is left as it is.

const COLOR_RE =
  /(rgba?\([^)]*\)|hsla?\([^)]*\)|oklch\([^)]*\)|oklab\([^)]*\)|color\([^)]*\)|var\([^)]*\)|#[0-9a-fA-F]{3,8}\b|\b(?:black|white|red|green|blue|gray|grey|transparent|currentColor)\b)/;

export type Shadow = { inset: boolean; x: number; y: number; blur: number; spread: number; color: string };

export function parseShadows(value: string | undefined): Shadow[] {
  if (!value || value === "none") return [];
  return splitTopLevel(value, ",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const inset = /\binset\b/.test(part);
      const color = COLOR_RE.exec(part)?.[0] ?? "rgb(0 0 0 / 0.25)";
      const rest = part.replace(COLOR_RE, " ").replace(/\binset\b/, " ");
      const numbers = rest
        .trim()
        .split(/\s+/)
        .map((token) => px(token))
        .filter((n): n is number => n !== null);
      return { inset, x: numbers[0] ?? 0, y: numbers[1] ?? 0, blur: numbers[2] ?? 0, spread: numbers[3] ?? 0, color };
    });
}

export function formatShadows(shadows: Shadow[], text = false): string | null {
  if (!shadows.length) return null;
  return shadows
    .map((shadow) =>
      text
        ? `${shadow.x}px ${shadow.y}px ${shadow.blur}px ${shadow.color}`
        : `${shadow.inset ? "inset " : ""}${shadow.x}px ${shadow.y}px ${shadow.blur}px ${shadow.spread}px ${shadow.color}`,
    )
    .join(", ");
}

export const FILTERS = {
  blur: { label: "Blur", unit: "px", initial: 4 },
  brightness: { label: "Brightness", unit: "%", initial: 150 },
  contrast: { label: "Contrast", unit: "%", initial: 150 },
  grayscale: { label: "Grayscale", unit: "%", initial: 100 },
  "hue-rotate": { label: "Hue rotate", unit: "deg", initial: 90 },
  invert: { label: "Invert", unit: "%", initial: 100 },
  saturate: { label: "Saturation", unit: "%", initial: 150 },
  sepia: { label: "Sepia", unit: "%", initial: 100 },
} as const;
export type FilterKind = keyof typeof FILTERS;
export type Filter = { kind: FilterKind; amount: number };

export function parseFilters(value: string | undefined): Filter[] {
  if (!value || value === "none") return [];
  const out: Filter[] = [];
  for (const match of value.matchAll(/([a-z-]+)\(([^)]*)\)/g)) {
    const kind = match[1] as FilterKind;
    if (!(kind in FILTERS)) continue;
    const raw = (match[2] ?? "").trim();
    let amount = Number.parseFloat(raw);
    if (!Number.isFinite(amount)) continue;
    // Brightness(1.5) and brightness(150%) mean the same.
    if (FILTERS[kind].unit === "%" && !raw.endsWith("%")) amount *= 100;
    out.push({ kind, amount });
  }
  return out;
}

export function formatFilters(filters: Filter[]): string | null {
  if (!filters.length) return null;
  return filters.map((filter) => `${filter.kind}(${filter.amount}${FILTERS[filter.kind].unit})`).join(" ");
}

// ---- Fills ----

export type Stop = { color: string; at: number };
export type Gradient = {
  kind: "linear" | "radial" | "conic";
  angle: number;
  stops: Stop[];
  /** Radial and conic centre, in % of the box (set by the on-canvas handles). Absent means the centre. */
  at?: { x: number; y: number };
  /** A radial gradient's radius in px (a circle). Absent means CSS's default, the farthest corner. */
  radius?: number;
  /**
   * The colour space the stops blend in (CSS `in oklab`, `in oklch`): the gradient's interpolation. Absent is
   * sRGB, CSS's default.
   */
  space?: "oklab" | "oklch";
};
export type Layer =
  | { kind: "gradient"; gradient: Gradient; raw: string }
  | { kind: "image"; url: string; raw: string }
  | { kind: "other"; raw: string };

export function parseLayers(value: string | undefined): Layer[] {
  if (!value || value === "none") return [];
  return splitTopLevel(value, ",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((raw): Layer => {
      const url = /^url\(\s*["']?(.*?)["']?\s*\)$/.exec(raw);
      if (url?.[1] !== undefined) return { kind: "image", url: url[1], raw };
      const gradient = parseGradient(raw);
      return gradient ? { kind: "gradient", gradient, raw } : { kind: "other", raw };
    });
}

export function parseGradient(value: string): Gradient | null {
  const match = /^(repeating-)?(linear|radial|conic)-gradient\((.*)\)$/s.exec(value.trim());
  if (!match?.[2] || match[3] === undefined) return null;
  const kind = match[2] as Gradient["kind"];
  const args = splitTopLevel(match[3], ",").map((part) => part.trim());
  // The interpolation space rides in the first argument ("90deg in oklab", "in oklch"); it comes off before the rest.
  let space: Gradient["space"];
  const inSpace = /\bin\s+(oklab|oklch)\b(?:\s+(?:shorter|longer|increasing|decreasing)\s+hue)?/.exec(args[0] ?? "");
  if (inSpace?.[1]) {
    space = inSpace[1] as Gradient["space"];
    const rest = (args[0] ?? "").replace(inSpace[0], "").trim();
    if (rest) args[0] = rest;
    else args.shift();
  }
  let angle = 180;
  let at: Gradient["at"];
  let radius: number | undefined;
  const first = args[0] ?? "";
  const position = /\bat\s+(-?[\d.]+)%\s+(-?[\d.]+)%/.exec(first);
  if (kind !== "linear" && position && !COLOR_RE.test(first.replace(/\bat\b.*$/, ""))) {
    at = { x: Number(position[1]), y: Number(position[2]) };
  }
  if (/deg|turn|^to /.test(first) && !COLOR_RE.test(first.replace(/^from /, ""))) {
    args.shift();
    const deg = /(-?\d*\.?\d+)deg/.exec(first);
    if (deg?.[1]) angle = Number(deg[1]);
    else if (/to right/.test(first)) angle = 90;
    else if (/to left/.test(first)) angle = 270;
    else if (/to top/.test(first)) angle = 0;
  } else if (kind !== "linear" && !COLOR_RE.test(first)) {
    args.shift();
    const size = /^circle\s+(-?[\d.]+)px/.exec(first.trim());
    if (size?.[1]) radius = Number(size[1]);
  }
  const stops = args.map((arg, i) => {
    const color = COLOR_RE.exec(arg)?.[0] ?? "#000000";
    const at = /(-?\d*\.?\d+)%/.exec(arg.replace(COLOR_RE, ""));
    return { color, at: at?.[1] ? Number(at[1]) : Math.round((i / Math.max(1, args.length - 1)) * 100) };
  });
  if (stops.length < 2) return null;
  const out: Gradient = { kind, angle, stops };
  if (at) out.at = at;
  if (radius !== undefined) out.radius = radius;
  if (space) out.space = space;
  return out;
}

const round = (value: number) => Math.round(value * 10) / 10;

export function formatGradient(gradient: Gradient): string {
  const stops = gradient.stops.map((stop) => `${stop.color} ${stop.at}%`).join(", ");
  const space = gradient.space ? ` in ${gradient.space}` : "";
  if (gradient.kind === "linear") return `linear-gradient(${gradient.angle}deg${space}, ${stops})`;
  const at = gradient.at ? ` at ${round(gradient.at.x)}% ${round(gradient.at.y)}%` : "";
  if (gradient.kind === "conic") return `conic-gradient(from ${gradient.angle}deg${at}${space}, ${stops})`;
  const size = gradient.radius !== undefined ? ` ${round(gradient.radius)}px` : "";
  return `radial-gradient(circle${size}${at}${space}, ${stops})`;
}

export function formatLayers(layers: Layer[]): string | null {
  return layers.length ? layers.map((layer) => layer.raw).join(", ") : null;
}

// ---- Outline and border ----

export type Stroke = { width: number; style: string; color: string; offset?: number };

/** Reads longhands first, then the shorthand ("2px solid #000"). Null when there is none. */
export function readStroke(styles: Record<string, string>, kind: "outline" | "border"): Stroke | null {
  const shorthand = styles[kind];
  const parsed = shorthand ? parseStrokeShorthand(shorthand) : null;
  const width = px(styles[`${kind}Width`]) ?? parsed?.width;
  const style = styles[`${kind}Style`] ?? parsed?.style;
  const color = styles[`${kind}Color`] ?? parsed?.color;
  if (width === undefined && !style && !color) return null;
  if (style === "none" || width === 0) return null;
  return {
    width: width ?? 1,
    style: style ?? "solid",
    color: color ?? "#000000",
    offset: kind === "outline" ? (px(styles.outlineOffset) ?? 0) : undefined,
  };
}

function parseStrokeShorthand(value: string): Stroke | null {
  if (value === "none") return null;
  const color = COLOR_RE.exec(value)?.[0] ?? "#000000";
  const rest = value.replace(COLOR_RE, " ");
  const width =
    rest
      .split(/\s+/)
      .map((token) => px(token))
      .find((n) => n !== null) ?? 1;
  const style = /\b(solid|dashed|dotted|double|groove|ridge|inset|outset)\b/.exec(rest)?.[1] ?? "solid";
  return { width, style, color };
}

export function strokeStyles(
  kind: "outline" | "border",
  stroke: Stroke | null,
): Record<string, string | number | null> {
  if (!stroke) {
    return {
      [kind]: null,
      [`${kind}Width`]: null,
      [`${kind}Style`]: null,
      [`${kind}Color`]: null,
      ...(kind === "outline" ? { outlineOffset: null } : {}),
    };
  }
  return {
    [kind]: null,
    [`${kind}Width`]: stroke.width,
    [`${kind}Style`]: stroke.style,
    [`${kind}Color`]: stroke.color,
    ...(kind === "outline" ? { outlineOffset: stroke.offset ?? 0 } : {}),
  };
}
