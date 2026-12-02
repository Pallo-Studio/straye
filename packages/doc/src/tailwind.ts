import type { AnimationOutput } from "./animation-code";
import { parseStyleAttribute, px, splitTopLevel } from "./css";
import type { CanvasDoc } from "./doc";
import { effectiveStyles, iconElementJsx, shaderElementJsx, styleObject, withShaderImports } from "./export";
import { type HtmlChild, parseHtml } from "./html";
import { unmodifiedIcon } from "./icon";
import { PrototypeCode, textLinkWriter, withPrototypeHeader } from "./prototype-code";
import { nodeRuns } from "./rich-text";
import { runsJsx } from "./rich-text-code";
import { parseOrigin, parseTransform } from "./transform";
import type { NodeData, Styles } from "./types";

// Styles to Tailwind CSS v4 classes, for "Copy as Tailwind" and MCP's get_jsx in tailwind mode. Every property
// with a clean class becomes one; anything else stays as an inline style, so the output always renders the same.
// Tokens follow Tailwind's theme namespaces (--color-*, --spacing-*, --radius-*...), so a token bound in the
// design becomes its theme class: var(--color-accent) on a background is bg-accent.

export type TailwindResult = { classes: string[]; rest: Styles };

/** An arbitrary value in brackets: spaces become underscores, as Tailwind reads them. */
function arb(value: string): string {
  return `[${value.trim().replace(/_/g, "\\_").replace(/\s+/g, "_")}]`;
}

const VAR_RE = /^var\(\s*--([\w-]+)\s*\)$/;

function tokenOf(value: string): string | null {
  return VAR_RE.exec(value.trim())?.[1] ?? null;
}

/**
 * A value that may be a theme token: a token in `namespace` becomes its short name ("color-accent" to "accent"),
 * a token outside it the (--name) form, and anything else goes to `literal`.
 */
function themed(value: string, namespace: string, literal: (value: string) => string | null): string | null {
  const token = tokenOf(value);
  if (token) return token.startsWith(`${namespace}-`) ? token.slice(namespace.length + 1) : `(--${token})`;
  return literal(value);
}

/** Tailwind v4's spacing scale is 0.25rem steps: even pixel values map to it, others go in brackets. */
function spacing(value: string): string | null {
  const token = tokenOf(value);
  if (token) return token.startsWith("spacing-") ? token.slice(8) : `(--${token})`;
  const n = px(value);
  if (n === null) return value === "auto" ? "auto" : arb(value);
  if (n === 1) return "px";
  if (Number.isInteger(n) && n % 2 === 0) return String(Math.abs(n) / 4);
  return arb(`${Math.abs(n)}px`);
}

/** A spacing class with its sign: "-top-4" for -16px. */
function signed(prefix: string, value: string): string | null {
  const n = px(value);
  const scale = spacing(n !== null ? `${Math.abs(n)}px` : value);
  if (scale === null) return null;
  return n !== null && n < 0 ? `-${prefix}-${scale}` : `${prefix}-${scale}`;
}

const NAMED_COLORS = new Set(["white", "black", "transparent", "current", "inherit"]);

function color(value: string): string {
  const lower = value.trim().toLowerCase();
  if (lower === "currentcolor") return "current";
  if (NAMED_COLORS.has(lower)) return lower;
  return arb(value);
}

function size(value: string): string | null {
  const v = value.trim();
  const keyword: Record<string, string> = {
    "100%": "full",
    "fit-content": "fit",
    "max-content": "max",
    "min-content": "min",
    auto: "auto",
    "100vw": "screen",
    "100vh": "screen",
    "100dvh": "dvh",
  };
  if (keyword[v]) return keyword[v] as string;
  const token = tokenOf(v);
  if (token) {
    if (token.startsWith("container-")) return token.slice(10);
    if (token.startsWith("spacing-")) return token.slice(8);
    return `(--${token})`;
  }
  if (px(v) === 1) return "px";
  return arb(v);
}

const WEIGHTS: Record<string, string> = {
  "100": "thin",
  "200": "extralight",
  "300": "light",
  "400": "normal",
  "500": "medium",
  "600": "semibold",
  "700": "bold",
  "800": "extrabold",
  "900": "black",
};

const JUSTIFY: Record<string, string> = {
  "flex-start": "start",
  start: "start",
  center: "center",
  "flex-end": "end",
  end: "end",
  "space-between": "between",
  "space-around": "around",
  "space-evenly": "evenly",
  stretch: "stretch",
  normal: "normal",
};

const ALIGN: Record<string, string> = {
  "flex-start": "start",
  start: "start",
  center: "center",
  "flex-end": "end",
  end: "end",
  baseline: "baseline",
  "last baseline": "baseline-last",
  stretch: "stretch",
};

const BLEND = new Set([
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
  "plus-lighter",
  "normal",
]);

const FILTER_SCALE: Record<string, number[]> = {
  brightness: [0, 50, 75, 90, 95, 100, 105, 110, 125, 150, 200],
  contrast: [0, 50, 75, 100, 125, 150, 200],
  saturate: [0, 50, 100, 150, 200],
};

/** One CSS filter function to its class, or null to keep the filter inline. */
function filterClass(fn: string, prefix = ""): string | null {
  const match = /^([a-z-]+)\((.*)\)$/.exec(fn.trim());
  if (!match) return null;
  const [, name = "", arg = ""] = match;
  const value = arg.trim();
  const percent = value.endsWith("%") ? Number.parseFloat(value) : Number.parseFloat(value) * 100;
  switch (name) {
    case "blur":
      return `${prefix}blur-${arb(value)}`;
    case "brightness":
    case "contrast":
    case "saturate":
      if (!Number.isFinite(percent)) return null;
      return FILTER_SCALE[name]?.includes(percent)
        ? `${prefix}${name}-${percent}`
        : `${prefix}${name}-${arb(`${percent / 100}`)}`;
    case "grayscale":
    case "invert":
    case "sepia":
      if (percent === 100) return `${prefix}${name}`;
      if (percent === 0) return `${prefix}${name}-0`;
      return Number.isFinite(percent) ? `${prefix}${name}-${arb(`${percent}%`)}` : null;
    case "hue-rotate": {
      const deg = Number.parseFloat(value);
      if (!Number.isFinite(deg) || !value.endsWith("deg")) return null;
      return deg < 0 ? `-${prefix}hue-rotate-${-deg}` : `${prefix}hue-rotate-${deg}`;
    }
    default:
      return null;
  }
}

function filters(value: string, prefix: string): string[] | null {
  if (value === "none") return [];
  const parts = value.match(/[a-z-]+\([^)]*\)/g) ?? [];
  const classes = parts.map((part) => filterClass(part, prefix));
  return classes.every((c) => c !== null) && parts.length ? (classes as string[]) : null;
}

/** "8px 16px" padding shorthand to its sides. */
function sides(value: string): [string, string, string, string] | null {
  const parts = splitTopLevel(value.trim(), " ").filter(Boolean);
  if (parts.length < 1 || parts.length > 4) return null;
  const [t, r = t, b = t, l = r] = parts as [string, string?, string?, string?];
  return [t, r as string, b as string, l as string];
}

function paddingClasses(t: string, r: string, b: string, l: string): string[] | null {
  const scale = (v: string) => spacing(v);
  const [st, sr, sb, sl] = [t, r, b, l].map(scale);
  if (!st || !sr || !sb || !sl) return null;
  if (st === sr && sr === sb && sb === sl) return st === "0" ? [] : [`p-${st}`];
  const out: string[] = [];
  if (st === sb) out.push(`py-${st}`);
  else out.push(`pt-${st}`, `pb-${sb}`);
  if (sl === sr) out.push(`px-${sl}`);
  else out.push(`pr-${sr}`, `pl-${sl}`);
  return out.filter((c) => !/-0$/.test(c));
}

function radius(value: string): string | null {
  const token = tokenOf(value);
  if (token) return token.startsWith("radius-") ? `rounded-${token.slice(7)}` : `rounded-(--${token})`;
  const n = px(value);
  if (n !== null && n >= 9999) return "rounded-full";
  if (value.trim() === "50%") return "rounded-full";
  if (n === 0) return "rounded-none";
  return `rounded-${arb(value)}`;
}

/** grid-column or grid-row as col-* or row-* classes: spans, start and end lines, full width. */
function gridLineClasses(prefix: "col" | "row", value: string): string | string[] {
  const v = value.trim();
  if (v === "auto") return `${prefix}-auto`;
  if (v === "1 / -1") return `${prefix}-span-full`;
  const [first = "", second] = v.split("/").map((part) => part.trim());
  const span = (part: string) => /^span\s+(\d+)$/.exec(part)?.[1];
  const line = (part: string) => (/^-?\d+$/.test(part) ? part : null);
  const lineClass = (kind: "start" | "end", part: string) =>
    part.startsWith("-") ? `-${prefix}-${kind}-${part.slice(1)}` : `${prefix}-${kind}-${part}`;
  if (second === undefined) {
    const n = span(first);
    if (n) return `${prefix}-span-${n}`;
    const start = line(first);
    if (start) return lineClass("start", start);
    return `${prefix}-${arb(v)}`;
  }
  const start = line(first);
  const spanEnd = span(second);
  const end = line(second);
  if (start && spanEnd) return [lineClass("start", start), `${prefix}-span-${spanEnd}`];
  if (start && end) return [lineClass("start", start), lineClass("end", end)];
  return `${prefix}-${arb(v.replace(/\s*\/\s*/g, "/"))}`;
}

/** A signed utility with a bare number when whole ("-rotate-x-45"), an arbitrary value otherwise. */
function signedUtility(prefix: string, value: number, unit: string): string {
  const abs = Math.round(Math.abs(value) * 1000) / 1000;
  const cls = Number.isInteger(abs) ? `${prefix}-${abs}` : `${prefix}-${arb(`${abs}${unit}`)}`;
  return value < 0 ? `-${cls}` : cls;
}

/**
 * A transform as Tailwind 4's utilities (transform.ts fields), or null to keep it inline. Tailwind draws `translate`,
 * `rotate` and `scale` as their own properties around the `transform` list (translate, rotate, scale, then
 * rotate-x, rotate-y, rotate-z), so the classes are chosen to draw the same picture as the fixed order
 * translateZ rotateX rotateY rotateZ flip: a 2D turn uses `rotate-*`, and with a tilt the turn moves into the list as
 * `rotate-z-*`, with each turn mirrored by the flip it now comes after.
 */
export function transformClasses(css: string): string[] | null {
  const parsed = parseTransform(css);
  if (parsed.raw !== undefined || !parsed.transform) return null;
  const t = parsed.transform;
  const out: string[] = [];
  const fx = !!t.flipX;
  const fy = !!t.flipY;
  if (t.depth) {
    const depth = t.depth;
    // On the spacing scale (4px steps) as a bare number, else in px.
    if (Number.isInteger(depth / 4)) out.push(signedUtility("translate-z", depth / 4, ""));
    else out.push(`${depth < 0 ? "-" : ""}translate-z-${arb(`${Math.abs(depth)}px`)}`);
  }
  const tilted = !!(t.rotateX || t.rotateY);
  if (tilted) {
    // scale comes before the list: the turns are mirrored to pass it (a flip in x mirrors y and z, one in y x and z).
    const x = (t.rotateX ?? 0) * (fy ? -1 : 1);
    const y = (t.rotateY ?? 0) * (fx ? -1 : 1);
    const z = (t.rotate ?? 0) * (fx !== fy ? -1 : 1);
    if (x) out.push(signedUtility("rotate-x", x, "deg"));
    if (y) out.push(signedUtility("rotate-y", y, "deg"));
    if (z) out.push(signedUtility("rotate-z", z, "deg"));
  } else if (t.rotate) out.push(signedUtility("rotate", t.rotate, "deg"));
  if (fx && fy) out.push("-scale-100");
  else if (fx) out.push("-scale-x-100");
  else if (fy) out.push("-scale-y-100");
  return out.length ? out : null;
}

const ORIGIN_NAMES: Record<string, string> = {
  "0% 0%": "top-left",
  "50% 0%": "top",
  "100% 0%": "top-right",
  "0% 50%": "left",
  "50% 50%": "center",
  "100% 50%": "right",
  "0% 100%": "bottom-left",
  "50% 100%": "bottom",
  "100% 100%": "bottom-right",
};

function originClass(prefix: string, value: string): string {
  const origin = parseOrigin(value);
  const key = origin ? `${origin[0] * 100}% ${origin[1] * 100}%` : null;
  const name = key ? ORIGIN_NAMES[key] : undefined;
  return name ? `${prefix}-${name}` : `${prefix}-${arb(value)}`;
}

/** Tailwind 4's named perspectives, by distance. */
const PERSPECTIVES: Record<number, string> = {
  100: "dramatic",
  300: "near",
  500: "normal",
  800: "midrange",
  1200: "distant",
};

function perspectiveClass(value: string): string {
  if (value === "none") return "perspective-none";
  const n = px(value);
  const name = n === null ? undefined : PERSPECTIVES[n];
  return name ? `perspective-${name}` : `perspective-${arb(value)}`;
}

/**
 * The classes for a style map, and the declarations left inline. Order follows the usual reading order: layout,
 * box, spacing, type, paint, effects.
 */
export function stylesToTailwind(input: Styles): TailwindResult {
  const styles = { ...input };
  const classes: string[] = [];
  const rest: Styles = {};
  const keep = (prop: string) => {
    if (styles[prop] !== undefined) rest[prop] = styles[prop] as string;
  };
  const take = (prop: string, map: (value: string) => string | string[] | null) => {
    const value = styles[prop];
    if (value === undefined) return;
    const out = map(value);
    if (out === null) keep(prop);
    else classes.push(...(Array.isArray(out) ? out : [out]));
    delete styles[prop];
  };

  // Truncation: -webkit-box plus clamp and hidden overflow is Tailwind's line-clamp.
  const clamp = styles.WebkitLineClamp;
  if (clamp && /^\d+$/.test(clamp) && (styles.display === "-webkit-box" || !styles.display)) {
    classes.push(`line-clamp-${clamp}`);
    for (const prop of ["WebkitLineClamp", "WebkitBoxOrient", "display", "overflow"]) delete styles[prop];
  }

  // Box sizing is border-box in Tailwind's preflight, like on the canvas.
  if (styles.boxSizing === "border-box") delete styles.boxSizing;

  take("display", (v) =>
    v === "flex"
      ? "flex"
      : v === "none"
        ? "hidden"
        : v === "block" || v === "inline-block" || v === "inline-flex" || v === "grid" || v === "inline"
          ? v
          : null,
  );
  take("position", (v) => (["absolute", "relative", "fixed", "sticky", "static"].includes(v) ? v : null));
  for (const [prop, prefix] of [
    ["top", "top"],
    ["right", "right"],
    ["bottom", "bottom"],
    ["left", "left"],
    ["inset", "inset"],
  ] as const) {
    take(prop, (v) => signed(prefix, v));
  }
  take("zIndex", (v) => (/^-?\d+$/.test(v) ? (v.startsWith("-") ? `-z-${v.slice(1)}` : `z-${v}`) : null));

  take("flexDirection", (v) =>
    v === "row"
      ? []
      : v === "column"
        ? "flex-col"
        : v === "row-reverse"
          ? "flex-row-reverse"
          : v === "column-reverse"
            ? "flex-col-reverse"
            : null,
  );
  take("flexWrap", (v) =>
    v === "wrap" ? "flex-wrap" : v === "nowrap" ? [] : v === "wrap-reverse" ? "flex-wrap-reverse" : null,
  );
  take("justifyContent", (v) => (JUSTIFY[v] ? `justify-${JUSTIFY[v]}` : null));
  take("alignItems", (v) => (ALIGN[v] ? `items-${ALIGN[v]}` : null));
  take("alignContent", (v) => (JUSTIFY[v] ? `content-${JUSTIFY[v]}` : null));
  take("alignSelf", (v) => (v === "auto" ? "self-auto" : ALIGN[v] ? `self-${ALIGN[v]}` : null));
  take("flexGrow", (v) => (v === "1" ? "grow" : v === "0" ? "grow-0" : /^\d+$/.test(v) ? `grow-${v}` : null));
  take("flexShrink", (v) => (v === "1" ? "shrink" : v === "0" ? "shrink-0" : /^\d+$/.test(v) ? `shrink-${v}` : null));
  take("flexBasis", (v) => {
    const s = spacing(v);
    return s === null ? null : `basis-${s}`;
  });
  take("flex", (v) =>
    v === "1" || v === "1 1 0%" ? "flex-1" : v === "none" ? "flex-none" : v === "auto" ? "flex-auto" : null,
  );
  take("gap", (v) => {
    const parts = splitTopLevel(v.trim(), " ").filter(Boolean);
    if (parts.length === 2) {
      const [row, column] = parts.map(spacing);
      return row && column ? [`gap-y-${row}`, `gap-x-${column}`] : null;
    }
    const s = spacing(v);
    return s === null ? null : `gap-${s}`;
  });
  take("rowGap", (v) => {
    const s = spacing(v);
    return s === null ? null : `gap-y-${s}`;
  });
  take("columnGap", (v) => {
    const s = spacing(v);
    return s === null ? null : `gap-x-${s}`;
  });

  // Grid: containers, then where a child sits.
  for (const [prop, prefix] of [
    ["gridTemplateColumns", "grid-cols"],
    ["gridTemplateRows", "grid-rows"],
  ] as const) {
    take(prop, (v) => {
      const repeat = /^repeat\(\s*(\d+)\s*,\s*minmax\(\s*0(px)?\s*,\s*1fr\s*\)\s*\)$/.exec(v.trim());
      if (repeat) return `${prefix}-${repeat[1]}`;
      if (v === "none" || v === "subgrid") return `${prefix}-${v}`;
      return `${prefix}-${arb(v.replace(/,\s*/g, ","))}`;
    });
  }
  take("gridAutoFlow", (v) => {
    const flows: Record<string, string> = {
      row: "grid-flow-row",
      column: "grid-flow-col",
      dense: "grid-flow-dense",
      "row dense": "grid-flow-row-dense",
      "column dense": "grid-flow-col-dense",
    };
    return flows[v.trim()] ?? null;
  });
  for (const [prop, prefix] of [
    ["gridAutoColumns", "auto-cols"],
    ["gridAutoRows", "auto-rows"],
  ] as const) {
    take(prop, (v) => {
      const sizes: Record<string, string> = {
        auto: "auto",
        "min-content": "min",
        "max-content": "max",
        "minmax(0, 1fr)": "fr",
      };
      return `${prefix}-${sizes[v.trim()] ?? arb(v.replace(/,\s*/g, ","))}`;
    });
  }
  for (const [prop, prefix] of [
    ["gridColumn", "col"],
    ["gridRow", "row"],
  ] as const) {
    take(prop, (v) => gridLineClasses(prefix, v));
  }
  const PLACE = new Set(["start", "end", "center", "stretch", "baseline"]);
  take("justifyItems", (v) => (PLACE.has(v) ? `justify-items-${v}` : v === "normal" ? "justify-items-normal" : null));
  take("justifySelf", (v) => (PLACE.has(v) || v === "auto" ? `justify-self-${v}` : null));
  take("placeItems", (v) => (PLACE.has(v) ? `place-items-${v}` : null));
  take("placeSelf", (v) => (PLACE.has(v) || v === "auto" ? `place-self-${v}` : null));
  take("placeContent", (v) => (JUSTIFY[v] ? `place-content-${JUSTIFY[v]}` : null));

  // Padding: the shorthand merged with any longhands, then the shortest classes that say it.
  if (
    styles.padding !== undefined ||
    styles.paddingTop !== undefined ||
    styles.paddingRight !== undefined ||
    styles.paddingBottom !== undefined ||
    styles.paddingLeft !== undefined
  ) {
    const props = ["padding", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft"];
    const base: [string, string, string, string] | null = styles.padding ? sides(styles.padding) : ["0", "0", "0", "0"];
    const out = base
      ? paddingClasses(
          styles.paddingTop ?? base[0],
          styles.paddingRight ?? base[1],
          styles.paddingBottom ?? base[2],
          styles.paddingLeft ?? base[3],
        )
      : null;
    if (out) classes.push(...out);
    else for (const prop of props) keep(prop);
    for (const prop of props) delete styles[prop];
  }

  for (const [prop, prefix] of [
    ["width", "w"],
    ["height", "h"],
    ["minWidth", "min-w"],
    ["maxWidth", "max-w"],
    ["minHeight", "min-h"],
    ["maxHeight", "max-h"],
  ] as const) {
    take(prop, (v) => {
      const s = size(v);
      return s === null ? null : `${prefix}-${s}`;
    });
  }
  take("aspectRatio", (v) =>
    v === "1" || v === "1 / 1" ? "aspect-square" : v === "16 / 9" ? "aspect-video" : `aspect-${arb(v)}`,
  );
  take("overflow", (v) => (["hidden", "clip", "visible", "auto", "scroll"].includes(v) ? `overflow-${v}` : null));

  // Type
  take("fontFamily", (v) => {
    const token = tokenOf(v);
    return token ? (token.startsWith("font-") ? token : `font-(family-name:--${token})`) : null;
  });
  take("fontSize", (v) => {
    const token = tokenOf(v);
    // text-(--x) would read as a colour; a size token outside --text-* says it is a length.
    if (token) return token.startsWith("text-") ? token : `text-(length:--${token})`;
    return `text-${arb(v)}`;
  });
  take("fontWeight", (v) => {
    const token = tokenOf(v);
    if (token) return token.startsWith("font-weight-") ? `font-${token.slice(12)}` : `font-(--${token})`;
    return WEIGHTS[v] ? `font-${WEIGHTS[v]}` : `font-${arb(v)}`;
  });
  take("fontStyle", (v) => (v === "italic" ? "italic" : v === "normal" ? "not-italic" : null));
  take("lineHeight", (v) => {
    const token = tokenOf(v);
    if (token) return token.startsWith("leading-") ? token : `leading-(--${token})`;
    if (v === "normal") return "leading-normal";
    return `leading-${arb(v)}`;
  });
  take("letterSpacing", (v) => {
    const token = tokenOf(v);
    if (token) return token.startsWith("tracking-") ? token : `tracking-(--${token})`;
    if (v === "normal" || v === "0" || v === "0em" || v === "0px") return "tracking-normal";
    return `tracking-${arb(v)}`;
  });
  take("textAlign", (v) => (["left", "center", "right", "justify", "start", "end"].includes(v) ? `text-${v}` : null));
  take("textTransform", (v) =>
    v === "uppercase" || v === "lowercase" || v === "capitalize" ? v : v === "none" ? "normal-case" : null,
  );
  take("whiteSpace", (v) =>
    ["normal", "nowrap", "pre", "pre-line", "pre-wrap", "break-spaces"].includes(v) ? `whitespace-${v}` : null,
  );
  take("textWrap", (v) => (["wrap", "nowrap", "balance", "pretty"].includes(v) ? `text-${v}` : null));
  take("overflowWrap", (v) => (v === "break-word" ? "wrap-break-word" : v === "anywhere" ? "wrap-anywhere" : null));
  take("wordBreak", (v) => (v === "break-all" ? "break-all" : v === "keep-all" ? "break-keep" : null));
  take("textOverflow", (v) => (v === "ellipsis" ? "text-ellipsis" : v === "clip" ? "text-clip" : null));
  take("textDecorationLine", (v) =>
    v === "underline" || v === "overline" || v === "line-through" ? v : v === "none" ? "no-underline" : null,
  );
  take("textDecoration", (v) =>
    v === "underline" || v === "overline" || v === "line-through" ? v : v === "none" ? "no-underline" : null,
  );
  take("textDecorationStyle", (v) =>
    ["solid", "double", "dotted", "dashed", "wavy"].includes(v) ? `decoration-${v}` : null,
  );
  take("textDecorationColor", (v) => `decoration-${themed(v, "color", color)}`);
  take("textDecorationThickness", (v) => {
    const n = px(v);
    if (v === "from-font") return "decoration-from-font";
    if (v === "auto") return "decoration-auto";
    return n !== null && [0, 1, 2, 4, 8].includes(n) ? `decoration-${n}` : `decoration-${arb(v)}`;
  });
  take("textUnderlineOffset", (v) => {
    const n = px(v);
    if (v === "auto") return "underline-offset-auto";
    return n !== null && [0, 1, 2, 4, 8].includes(n) ? `underline-offset-${n}` : `underline-offset-${arb(v)}`;
  });
  take("textDecorationSkipInk", (v) => (v === "none" ? [] : v === "auto" ? [] : null));
  take("color", (v) => `text-${themed(v, "color", color)}`);

  // Paint
  take("backgroundColor", (v) => `bg-${themed(v, "color", color)}`);
  take("backgroundImage", (v) => {
    if (v === "none") return "bg-none";
    // Several layers keep their order more clearly inline.
    if (splitTopLevel(v, ",").length > 1 && !/^(linear|radial|conic)-gradient\(/.test(v.trim())) return null;
    if (/^url\(/.test(v.trim())) return `bg-${arb(v.trim().replace(/"/g, "'"))}`;
    return `bg-${arb(v)}`;
  });
  take("backgroundSize", (v) => (v === "cover" || v === "contain" || v === "auto" ? `bg-${v}` : `bg-size-${arb(v)}`));
  take("backgroundPosition", (v) => {
    const keyword: Record<string, string> = {
      center: "center",
      "50% 50%": "center",
      "center center": "center",
      top: "top",
      bottom: "bottom",
      left: "left",
      right: "right",
    };
    return keyword[v] ? `bg-${keyword[v]}` : `bg-position-${arb(v)}`;
  });
  take("backgroundRepeat", (v) => (v === "no-repeat" ? "bg-no-repeat" : v === "repeat" ? "bg-repeat" : null));
  take("opacity", (v) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    const percent = Math.round(n * 1000) / 10;
    return Number.isInteger(percent) ? `opacity-${percent}` : `opacity-${arb(v)}`;
  });
  take("mixBlendMode", (v) => (BLEND.has(v) ? `mix-blend-${v}` : null));
  take("borderRadius", (v) => {
    const parts = splitTopLevel(v.trim(), " ").filter(Boolean);
    return parts.length === 1 ? radius(v) : `rounded-${arb(v)}`;
  });
  for (const [prop, prefix] of [
    ["borderTopLeftRadius", "rounded-tl"],
    ["borderTopRightRadius", "rounded-tr"],
    ["borderBottomRightRadius", "rounded-br"],
    ["borderBottomLeftRadius", "rounded-bl"],
  ] as const) {
    take(prop, (v) => radius(v)?.replace(/^rounded/, prefix) ?? null);
  }

  // Borders and outlines
  const borderWidth = (prefix: string) => (v: string) => {
    const n = px(v);
    if (n === 1) return prefix;
    if (n !== null && [0, 2, 4, 8].includes(n)) return `${prefix}-${n}`;
    return `${prefix}-${arb(v)}`;
  };
  take("borderWidth", borderWidth("border"));
  take("borderTopWidth", borderWidth("border-t"));
  take("borderRightWidth", borderWidth("border-r"));
  take("borderBottomWidth", borderWidth("border-b"));
  take("borderLeftWidth", borderWidth("border-l"));
  take("borderStyle", (v) =>
    v === "solid" ? [] : ["dashed", "dotted", "double", "none", "hidden"].includes(v) ? `border-${v}` : null,
  );
  take("borderColor", (v) => `border-${themed(v, "color", color)}`);
  take("outlineWidth", (v) => {
    const n = px(v);
    return n !== null && [0, 1, 2, 4, 8].includes(n) ? `outline-${n}` : `outline-${arb(v)}`;
  });
  take("outlineStyle", (v) =>
    ["solid", "dashed", "dotted", "double", "none"].includes(v) ? `outline-${v === "none" ? "hidden" : v}` : null,
  );
  take("outlineColor", (v) => `outline-${themed(v, "color", color)}`);
  take("outlineOffset", (v) => {
    const n = px(v);
    if (n === null) return `outline-offset-${arb(v)}`;
    const abs = Math.abs(n);
    const cls = [0, 1, 2, 4, 8].includes(abs) ? `outline-offset-${abs}` : `outline-offset-${arb(`${abs}px`)}`;
    return n < 0 ? `-${cls}` : cls;
  });

  // Effects
  take("boxShadow", (v) => (v === "none" ? "shadow-none" : `shadow-${arb(v)}`));
  take("textShadow", (v) => (v === "none" ? "text-shadow-none" : `text-shadow-${arb(v)}`));
  take("filter", (v) => filters(v, ""));
  take("backdropFilter", (v) => filters(v, "backdrop-"));
  take("transform", transformClasses);
  take("transformOrigin", (v) => originClass("origin", v));
  take("backfaceVisibility", (v) => (v === "hidden" || v === "visible" ? `backface-${v}` : null));
  take("perspective", perspectiveClass);
  take("perspectiveOrigin", (v) => originClass("perspective-origin", v));
  take("transformStyle", (v) => (v === "preserve-3d" ? "transform-3d" : v === "flat" ? "transform-flat" : null));
  take("cursor", (v) => (/^[a-z-]+$/.test(v) ? `cursor-${v}` : null));
  take("pointerEvents", (v) => (v === "none" || v === "auto" ? `pointer-events-${v}` : null));
  take("objectFit", (v) => (["contain", "cover", "fill", "none", "scale-down"].includes(v) ? `object-${v}` : null));

  for (const [prop, value] of Object.entries(styles)) rest[prop] = value;
  return { classes, rest };
}

// ---- JSX ----

const indent = (depth: number) => "  ".repeat(depth);

function jsxText(text: string): string {
  if (!/[{}<>"'`\\]/.test(text) && text.trim() === text && text !== "") return text;
  return `{${JSON.stringify(text)}}`;
}

function attrsFor(styles: Styles): string {
  const { classes, rest } = stylesToTailwind(styles);
  const parts: string[] = [];
  if (classes.length) parts.push(`className=${JSON.stringify(classes.join(" "))}`);
  if (Object.keys(rest).length) parts.push(`style={${styleObject(rest)}}`);
  return parts.length ? ` ${parts.join(" ")}` : "";
}

/** "Copy as Tailwind" and get_jsx in tailwind mode: JSX with className, and inline styles as fallback. */
export function toTailwindJsx(
  doc: CanvasDoc,
  ids: string[],
  options: {
    header?: boolean;
    animation?: AnimationOutput;
    /** Hands over the code's animation header (Motion's import, animations.css) when the header is left out. */
    animationHeader?: (header: string) => void;
  } = {},
): string {
  // The prototype's links and hover variants, where they map onto plain code (prototype-code.ts), and the layers'
  // animations as animate-[...] classes with an animations.css, or as Motion (animation-code.ts).
  const proto = new PrototypeCode(doc, "tailwind", ids, { animation: options.animation });
  const body = doc
    .roots(ids)
    .map((id) => nodeJsx(doc, id, 0, true, proto))
    .join("\n");
  if (options.header === false) options.animationHeader?.(proto.animation.header());
  return withShaderImports(doc, ids, options.header === false ? body : withPrototypeHeader(proto, body));
}

function nodeJsx(doc: CanvasDoc, id: string, depth: number, top: boolean, proto: PrototypeCode): string {
  const node = doc.requireNode(id);
  const styles = proto.styles(node, effectiveStyles(doc, node, { topLevel: "export", code: true }));
  if (top && node.parentId !== null && styles.position === "absolute") {
    delete styles.left;
    delete styles.top;
    delete styles.position;
  }
  const done = (element: string) => proto.decorate(element, node);
  if (node.type === "svg" && node.svg) {
    const icon = unmodifiedIcon(node);
    if (icon) return done(iconElementJsx(icon, styles, depth, stylesToTailwind));
    const [root] = parseHtml(node.svg).filter((child) => child.kind === "element");
    if (root && root.kind === "element") return done(svgJsx(root, depth, styles));
  }
  const attrs = attrsFor(styles);
  if (node.type === "text") {
    // Runs as spans with classes of their own, and inline links (rich-text-code.ts).
    const body = runsJsx(nodeRuns(node), textLinkWriter(doc, proto.semantic, id), attrsFor);
    return done(`${indent(depth)}<div${attrs}>${body}</div>`);
  }
  const children = doc.childIds(id);
  const shader = shaderElementJsx(doc, node, depth + 1, node.styles, { tailwind: stylesToTailwind });
  if (children.length === 0 && !shader) return done(`${indent(depth)}<div${attrs} />`);
  const inner = [shader, ...children.map((child) => nodeJsx(doc, child, depth + 1, false, proto))]
    .filter(Boolean)
    .join("\n");
  return done(`${indent(depth)}<div${attrs}>\n${inner}\n${indent(depth)}</div>`);
}

/** An SVG node's markup as Tailwind JSX with the given styles, or null without markup. */
export function svgNodeTailwindJsx(node: NodeData, depth: number, styles: Styles): string | null {
  const [root] = parseHtml(node.svg ?? "").filter((child) => child.kind === "element");
  return root && root.kind === "element" ? svgJsx(root, depth, styles) : null;
}

const SVG_ATTR: Record<string, string> = {
  class: "className",
  "xlink:href": "xlinkHref",
  "xml:space": "xmlSpace",
  "xmlns:xlink": "xmlnsXlink",
};

function svgJsx(element: HtmlChild & { kind: "element" }, depth: number, extra?: Styles): string {
  const attrs: string[] = [];
  for (const [name, value] of Object.entries(element.attrs)) {
    if (name === "style") continue;
    const jsxName =
      SVG_ATTR[name] ??
      (name.startsWith("data-") || name.startsWith("aria-")
        ? name
        : name.replace(/[-:]([a-z])/g, (_, char: string) => char.toUpperCase()));
    attrs.push(`${jsxName}=${JSON.stringify(value)}`);
  }
  const own = parseStyleAttribute(element.attrs.style ?? "");
  if (extra) {
    const { classes, rest } = stylesToTailwind(extra);
    if (classes.length) attrs.push(`className=${JSON.stringify(classes.join(" "))}`);
    const merged = { ...own, ...rest };
    if (Object.keys(merged).length) attrs.push(`style={${styleObject(merged)}}`);
  } else if (Object.keys(own).length) attrs.push(`style={${styleObject(own)}}`);
  const open = `${indent(depth)}<${element.tag}${attrs.length ? ` ${attrs.join(" ")}` : ""}`;
  const children = element.children.filter((child) => child.kind === "element" || child.text.trim() !== "");
  if (children.length === 0) return `${open} />`;
  const inner = children
    .map((child) =>
      child.kind === "element" ? svgJsx(child, depth + 1) : `${indent(depth + 1)}${jsxText(child.text.trim())}`,
    )
    .join("\n");
  return `${open}>\n${inner}\n${indent(depth)}</${element.tag}>`;
}
