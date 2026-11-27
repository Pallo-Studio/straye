import type { NodeData, TextRun } from "@straye/doc";
import { formatColor, parseColor, tokenName } from "./color";

// Selection colours: every colour the selected layers and everything inside them use, wherever
// it sits (fills, text, borders, outlines, shadows, gradient stops, text strokes, SVG paints), with how many
// layers use each, and a way to change one colour everywhere at once or bind it to a token. Pure, so tests cover
// the finding and replacing.

/** Style properties that can hold colours; anything else (a font called "Red Hat") is never read as one. */
const COLOR_PROP =
  /(?:color|Color)$|^background(?:Image)?$|^border(?:Top|Right|Bottom|Left)?$|^outline$|Shadow$|^WebkitTextStroke$|^textDecoration$|^filter$|^backdropFilter$|^fill$|^stroke$/;

const NAMED = ["black", "white", "red", "green", "blue", "gray", "grey", "orange", "yellow", "purple", "pink"];

const COLOR_RE = new RegExp(
  String.raw`var\(\s*--[\w-]+\s*\)|#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?)\([^)]*\)|\b(?:${NAMED.join("|")})\b`,
  "gi",
);

/** One colour, however it is written: a token's var(), or the literal as the doc writes colours. */
export function colorKey(raw: string): string | null {
  const token = tokenName(raw);
  if (token) return `var(--${token})`;
  const parsed = parseColor(raw);
  if (!parsed || parsed.a === 0) return null;
  return formatColor(parsed);
}

/** The colours written in a CSS value, with where each sits. */
export function colorsIn(value: string): { raw: string; key: string; index: number }[] {
  const out: { raw: string; key: string; index: number }[] = [];
  for (const match of value.matchAll(COLOR_RE)) {
    const key = colorKey(match[0]);
    if (key) out.push({ raw: match[0], key, index: match.index ?? 0 });
  }
  return out;
}

/** Every occurrence of the colour `key` in a CSS value, swapped for `next`. */
export function replaceColor(value: string, key: string, next: string): string {
  return value.replace(COLOR_RE, (raw) => (colorKey(raw) === key ? next : raw));
}

const SVG_PAINT = /(\s(?:fill|stroke|stop-color|flood-color|lighting-color)\s*=\s*)(["'])([^"']*)\2/g;

/** The colours in an SVG's paint attributes. */
export function svgColors(markup: string): string[] {
  const out: string[] = [];
  for (const match of markup.matchAll(SVG_PAINT)) {
    const key = colorKey(match[3] ?? "");
    if (key) out.push(key);
  }
  return out;
}

/** Every paint attribute in an SVG set to the colour `key`, swapped for `next`. */
export function replaceSvgColor(markup: string, key: string, next: string): string {
  return markup.replace(SVG_PAINT, (whole, head: string, quote: string, value: string) =>
    colorKey(value) === key ? `${head}${quote}${next.replace(/"/g, "'")}${quote}` : whole,
  );
}

export type SelectionColor = {
  key: string;
  /** How many layers use it. */
  count: number;
  /** The layers that use it, so a change only touches them. */
  ids: string[];
};

/**
 * One layer's colours. The editor hands out a new NodeData only when a layer changes, so they are kept per node
 * object: moving a 500-layer artboard re-reads one layer's colours, not every one of them on every frame.
 */
const nodeColors = new WeakMap<NodeData, string[]>();

function colorsOf(node: NodeData): string[] {
  const cached = nodeColors.get(node);
  if (cached) return cached;
  const keys: string[] = [];
  for (const [prop, value] of Object.entries(node.styles)) {
    if (!COLOR_PROP.test(prop) || typeof value !== "string") continue;
    for (const color of colorsIn(value)) keys.push(color.key);
  }
  if (node.type === "text" && !node.styles.color) keys.push("#000000");
  // Words in colours of their own (@straye/doc rich-text.ts): their colour, underline colour and highlight.
  for (const run of node.runs ?? [])
    for (const [prop, value] of Object.entries(run.styles ?? {}))
      if (COLOR_PROP.test(prop)) for (const color of colorsIn(value)) keys.push(color.key);
  if (node.svg) keys.push(...svgColors(node.svg));
  nodeColors.set(node, keys);
  return keys;
}

/** The colours a set of layers use, most used first (ties keep the order they were met in). */
export function collectColors(nodes: NodeData[]): SelectionColor[] {
  const found = new Map<string, Set<string>>();
  for (const node of nodes) {
    for (const key of colorsOf(node)) {
      const set = found.get(key) ?? new Set<string>();
      set.add(node.id);
      found.set(key, set);
    }
  }
  return Array.from(found, ([key, ids]) => ({ key, count: ids.size, ids: Array.from(ids) })).sort(
    (a, b) => b.count - a.count,
  );
}

/**
 * The style changes (and new SVG markup, and new runs for formatted text) that turn the colour `key` into `next` on
 * one layer, or null when it doesn't use it. A text layer with no colour of its own is black, and gets the new
 * colour set. Formatted text always comes back with its runs when its own styles change, since a colour set on the
 * whole layer takes the runs' colours off (doc.ts) and they go back on after.
 */
export function recolor(
  node: NodeData,
  key: string,
  next: string,
): { styles: Record<string, string>; svg?: string; runs?: TextRun[] } | null {
  const styles: Record<string, string> = {};
  for (const [prop, value] of Object.entries(node.styles)) {
    if (!COLOR_PROP.test(prop) || typeof value !== "string") continue;
    const replaced = replaceColor(value, key, next);
    if (replaced !== value) styles[prop] = replaced;
  }
  if (node.type === "text" && !node.styles.color && key === "#000000") styles.color = next;
  const svg = node.svg ? replaceSvgColor(node.svg, key, next) : undefined;
  const svgChanged = svg !== undefined && svg !== node.svg;
  let runsChanged = false;
  const runs = node.runs?.map((run) => {
    if (!run.styles) return run;
    const own: Record<string, string> = { ...run.styles };
    for (const [prop, value] of Object.entries(own)) {
      if (!COLOR_PROP.test(prop)) continue;
      const replaced = replaceColor(value, key, next);
      if (replaced !== value) {
        own[prop] = replaced;
        runsChanged = true;
      }
    }
    return { ...run, styles: own };
  });
  if (!Object.keys(styles).length && !svgChanged && !runsChanged) return null;
  const out: { styles: Record<string, string>; svg?: string; runs?: TextRun[] } = { styles };
  if (svgChanged) out.svg = svg;
  if (runs && (runsChanged || Object.keys(styles).length)) out.runs = runs;
  return out;
}
