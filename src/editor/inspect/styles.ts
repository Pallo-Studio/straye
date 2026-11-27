import { camelToKebab, resolveTokenRefs, type Styles, splitTopLevel, type TextRun } from "@straye/doc";

// Developer inspect (12 Inspect and media): a layer's CSS as a developer reads it, grouped the way Figma's dev mode
// groups it (layout, typography, colours, effects), each value with the token it comes from. The input is the CSS
// the layer renders with (effectiveStyles, so what copy as code writes) plus its measured box; values are shown
// resolved for the theme being previewed, token names beside them.

export type StyleEntry = {
  /** The CSS property, kebab-case, as a stylesheet writes it. */
  prop: string;
  /** The value with tokens resolved, as the browser draws it in this theme. */
  value: string;
  /** The value as written, var(--token) and all. */
  raw: string;
  /** The first token the value uses, without its dashes ("spacing-4"). */
  token?: string;
};

export type ColourEntry = {
  /** The token the colour is, or null for a literal. */
  token: string | null;
  /** The colour as drawn in this theme. */
  value: string;
  /** Where the layer uses it: Fill, Text, Border, Outline, Shadow, Gradient. */
  usage: string;
  prop: string;
};

export type StyleGroups = {
  layout: StyleEntry[];
  typography: StyleEntry[];
  colours: ColourEntry[];
  effects: StyleEntry[];
};

const LAYOUT = new Set([
  "display",
  "position",
  "top",
  "right",
  "bottom",
  "left",
  "inset",
  "width",
  "height",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
  "aspectRatio",
  "flexDirection",
  "flexWrap",
  "flex",
  "flexGrow",
  "flexShrink",
  "flexBasis",
  "justifyContent",
  "alignItems",
  "alignContent",
  "alignSelf",
  "justifySelf",
  "order",
  "gap",
  "rowGap",
  "columnGap",
  "padding",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "margin",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
  "overflow",
  "overflowX",
  "overflowY",
  "zIndex",
  // CSS grid (packages/doc/src/grid.ts): the container's tracks and flow, and an item's place in it.
  "gridTemplateColumns",
  "gridTemplateRows",
  "gridTemplateAreas",
  "gridTemplate",
  "gridAutoFlow",
  "gridAutoColumns",
  "gridAutoRows",
  "justifyItems",
  "placeItems",
  "placeContent",
  "placeSelf",
  "gridColumn",
  "gridColumnStart",
  "gridColumnEnd",
  "gridRow",
  "gridRowStart",
  "gridRowEnd",
  "gridArea",
]);

const TYPOGRAPHY = new Set([
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "lineHeight",
  "letterSpacing",
  "textAlign",
  "textTransform",
  "textDecoration",
  "textDecorationLine",
  "textDecorationStyle",
  "textDecorationThickness",
  "textUnderlineOffset",
  "textIndent",
  "whiteSpace",
  "wordBreak",
  "overflowWrap",
  "textWrap",
  "fontFeatureSettings",
  "fontVariantNumeric",
  "fontVariantLigatures",
  "fontVariantCaps",
  "verticalAlign",
  "WebkitTextStrokeWidth",
]);

/** Properties a developer never writes: what the canvas adds to draw fills and frames. */
const HIDDEN = new Set(["boxSizing", "isolation"]);

/** Where a colour property's colour shows, for the Colours list. */
const COLOUR_USAGE: Record<string, string> = {
  color: "Text",
  backgroundColor: "Fill",
  backgroundImage: "Gradient",
  background: "Fill",
  borderColor: "Border",
  borderTopColor: "Border",
  borderRightColor: "Border",
  borderBottomColor: "Border",
  borderLeftColor: "Border",
  border: "Border",
  borderTop: "Border",
  borderRight: "Border",
  borderBottom: "Border",
  borderLeft: "Border",
  outline: "Outline",
  outlineColor: "Outline",
  boxShadow: "Shadow",
  textShadow: "Shadow",
  fill: "Fill",
  stroke: "Stroke",
  WebkitTextStrokeColor: "Stroke",
  textDecorationColor: "Text",
  caretColor: "Text",
};

const TOKEN_REF = /var\(\s*--([\w-]+)/;
const COLOUR_LITERAL =
  /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^()]*(?:\([^()]*\)[^()]*)*\)|\b(?:white|black|transparent)\b/gi;

function entry(prop: string, raw: string, tokens: Record<string, string>): StyleEntry {
  const token = TOKEN_REF.exec(raw)?.[1];
  return { prop: camelToKebab(prop), value: resolveTokenRefs(raw, tokens), raw, ...(token ? { token } : {}) };
}

/**
 * The colours a value holds: each var(--token) (resolved) and each literal colour, in order. `tokens` maps
 * "--name" to the value in the previewed theme.
 */
export function coloursIn(raw: string, tokens: Record<string, string>): { token: string | null; value: string }[] {
  const out: { token: string | null; value: string }[] = [];
  // Tokens first, read where they sit, then the literals left once tokens are taken out.
  const withoutTokens = raw.replace(
    /var\(\s*--([\w-]+)\s*(?:,[^()]*(?:\([^()]*\)[^()]*)*)?\)/g,
    (whole, name: string) => {
      const value = resolveTokenRefs(whole, tokens);
      if (value !== whole && looksLikeColour(value)) out.push({ token: name, value });
      return " ";
    },
  );
  for (const match of withoutTokens.match(COLOUR_LITERAL) ?? []) out.push({ token: null, value: match });
  return out;
}

function looksLikeColour(value: string): boolean {
  COLOUR_LITERAL.lastIndex = 0;
  return COLOUR_LITERAL.test(value.trim()) || /^[a-z]+$/i.test(value.trim());
}

/**
 * A layer's CSS grouped for the Inspect tab. `box` is its measured size, which leads the Layout group (as dev mode
 * shows it, the written width and height kept as the raw values). Its place in its parent is the panel header's, not
 * CSS: a flex child has no left or top. A formatted text's `runs` add the colours its words set over it (a word in
 * the accent colour, a highlight), so the Colours list holds every colour the text shows.
 */
export function groupStyles(
  styles: Styles,
  tokens: Record<string, string>,
  box?: { width: number; height: number; x: number; y: number },
  runs?: TextRun[],
): StyleGroups {
  const groups: StyleGroups = { layout: [], typography: [], colours: [], effects: [] };
  const round = (value: number) => `${Math.round(value * 100) / 100}px`;
  if (box) {
    groups.layout.push({ prop: "width", value: round(box.width), raw: styles.width ?? round(box.width) });
    groups.layout.push({ prop: "height", value: round(box.height), raw: styles.height ?? round(box.height) });
  }
  const seenColours = new Set<string>();
  for (const [prop, raw] of Object.entries(styles)) {
    if (HIDDEN.has(prop) || raw === "" || raw === undefined) continue;
    const usage = COLOUR_USAGE[prop];
    if (usage) {
      for (const colour of coloursIn(raw, tokens)) {
        const key = `${colour.token ?? colour.value}|${usage}`;
        if (seenColours.has(key)) continue;
        seenColours.add(key);
        groups.colours.push({ ...colour, usage, prop: camelToKebab(prop) });
      }
    }
    if (box && (prop === "width" || prop === "height")) continue;
    if (prop === "color" || prop === "backgroundColor") continue;
    const item = entry(prop, raw, tokens);
    if (LAYOUT.has(prop)) groups.layout.push(item);
    else if (TYPOGRAPHY.has(prop)) groups.typography.push(item);
    else groups.effects.push(item);
  }
  for (const run of runs ?? [])
    for (const [prop, raw] of Object.entries(run.styles ?? {})) {
      const usage = prop === "backgroundColor" ? "Highlight" : COLOUR_USAGE[prop];
      if (!usage || !raw) continue;
      for (const colour of coloursIn(raw, tokens)) {
        const key = `${colour.token ?? colour.value}|${usage}`;
        if (seenColours.has(key)) continue;
        seenColours.add(key);
        groups.colours.push({ ...colour, usage, prop: camelToKebab(prop) });
      }
    }
  groups.layout = dedupe(groups.layout);
  return groups;
}

function dedupe(entries: StyleEntry[]): StyleEntry[] {
  const seen = new Map<string, number>();
  const out: StyleEntry[] = [];
  for (const item of entries) {
    const at = seen.get(item.prop);
    if (at === undefined) {
      seen.set(item.prop, out.length);
      out.push(item);
    }
  }
  return out;
}

/** The layer's styles as a CSS rule, for the CSS tab: a class named after the layer, tokens kept as variables. */
export function cssRule(name: string, styles: Styles): string {
  const selector = `.${
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .replace(/^(\d)/, "_$1") || "layer"
  }`;
  const lines = Object.entries(styles)
    .filter(([prop, value]) => !HIDDEN.has(prop) && value !== "")
    .map(([prop, value]) => `  ${camelToKebab(prop)}: ${value};`);
  return `${selector} {\n${lines.join("\n")}\n}`;
}

/** The token declarations a CSS rule uses, so the snippet stands on its own. */
export function usedTokenCss(styles: Styles, tokens: Record<string, string>): string {
  const names = new Set<string>();
  for (const value of Object.values(styles)) {
    for (const part of splitTopLevel(value, " ")) {
      for (const match of part.matchAll(/var\(\s*--([\w-]+)/g)) names.add(match[1] as string);
    }
  }
  const lines = [...names].filter((name) => tokens[`--${name}`] !== undefined);
  if (!lines.length) return "";
  return `:root {\n${lines.map((name) => `  --${name}: ${tokens[`--${name}`]};`).join("\n")}\n}`;
}

/**
 * The runs Inspect lists for a formatted text: those that set something over the layer and that a reader sees. A
 * paragraph's break keeps the style typing carries on with, but draws nothing.
 */
export function listedRuns(runs: TextRun[] | undefined): TextRun[] {
  return (runs ?? []).filter((run) => (run.styles || run.link) && /[^\n]/.test(run.text));
}
