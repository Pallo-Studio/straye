import { px } from "./css";
import type { CanvasDoc } from "./doc";
import { WORLD_STYLE } from "./render";
import type { RunStyles } from "./rich-text";
import type { NodeData } from "./types";

// Outline text without a browser, for the MCP server: a text layer laid out the way the canvas lays it out (CSS's
// pre-wrap: line breaks kept, words wrapped at the box's width, spaces hanging at line ends, long words broken), with
// glyphs and advances from the font files themselves, through any parser shaped like fontkit's (MIT). The editor
// outlines from the browser's own layout instead (exporters/index.ts); this is the same drawing for the Worker.

/** The parts of a parsed font this needs: fontkit's Font, or anything shaped like it. */
export type GlyphFont = {
  unitsPerEm: number;
  ascent: number;
  /** Negative, below the baseline. */
  descent: number;
  lineGap: number;
  hasGlyphForCodePoint(code: number): boolean;
  layout(text: string): {
    glyphs: { path: { commands: { command: string; args: number[] }[] }; codePoints: number[] }[];
    positions: { xAdvance: number; xOffset: number; yOffset: number }[];
  };
};

/** Which font draws a character: the first face of the family that has it, or null when none does. */
export type FontLookup = (char: string) => GlyphFont | null;

export type TextStyle = {
  /** The font-family list, first choice first, quotes off. */
  families: string[];
  weight: number;
  style: "normal" | "italic";
  size: number;
  /** null for "normal", which comes from the font. */
  lineHeight: number | null;
  letterSpacing: number;
  align: "left" | "center" | "right" | "justify";
  transform: string;
  decorations: string[];
  color: string;
  /** The box's own width when set, else null (the text sets it: max-content). */
  width: number | null;
  height: number | null;
  padding: [top: number, right: number, bottom: number, left: number];
};

const resolveVars = (value: string, tokens: Record<string, string>): string =>
  value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]*))?\)/g, (_, name: string, fallback?: string) =>
    resolveVars(tokens[name] ?? fallback ?? "", tokens),
  );

const WEIGHTS: Record<string, number> = { normal: 400, bold: 700, lighter: 300, bolder: 700 };

/** What a text layer is drawn with: its own styles, then those it inherits from its frames, then the canvas's. */
export function textStyle(doc: CanvasDoc, node: NodeData): TextStyle {
  const tokens = doc.tokenDeclarations("light");
  const chain = [node.id, ...doc.ancestorIds(node.id)].map((id) => doc.requireNode(id).styles);
  const pick = (prop: string): string | undefined => {
    for (const styles of chain) if (styles[prop]) return resolveVars(styles[prop] as string, tokens).trim();
    const world = WORLD_STYLE[prop];
    return world ? resolveVars(world, tokens) : undefined;
  };
  // Sizes in em are relative to the parent's size, so the chain is read from the top down.
  let size = 16;
  for (const styles of [...chain].reverse()) {
    const value = styles.fontSize ? resolveVars(styles.fontSize, tokens).trim() : "";
    if (!value) continue;
    const n = Number.parseFloat(value);
    if (!Number.isFinite(n)) continue;
    size =
      value.endsWith("em") && !value.endsWith("rem")
        ? n * size
        : value.endsWith("rem")
          ? n * 16
          : value.endsWith("%")
            ? (n / 100) * size
            : n;
  }
  const line = pick("lineHeight") ?? "normal";
  let lineHeight: number | null = null;
  if (line !== "normal") {
    const n = Number.parseFloat(line);
    if (Number.isFinite(n))
      lineHeight = line.endsWith("px")
        ? n
        : line.endsWith("%")
          ? (n / 100) * size
          : line.endsWith("em")
            ? n * size
            : n * size;
  }
  const spacing = pick("letterSpacing") ?? "normal";
  const spacingN = Number.parseFloat(spacing);
  const letterSpacing = !Number.isFinite(spacingN) ? 0 : spacing.endsWith("em") ? spacingN * size : spacingN;
  const weightValue = pick("fontWeight") ?? "400";
  const align = pick("textAlign") ?? "left";
  const own = node.styles;
  const side = (name: string) => px(own[name] ?? "") ?? 0;
  const pad = (own.padding ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => px(part) ?? 0);
  const [pt = 0, pr = pt, pb = pt, pl = pr] = pad;
  return {
    families: (pick("fontFamily") ?? "Inter")
      .split(",")
      .map((name) => name.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean),
    weight: WEIGHTS[weightValue] ?? (Number.parseInt(weightValue, 10) || 400),
    style: /italic|oblique/.test(pick("fontStyle") ?? "") ? "italic" : "normal",
    size,
    lineHeight,
    letterSpacing,
    align:
      align === "center"
        ? "center"
        : align === "right" || align === "end"
          ? "right"
          : align === "justify"
            ? "justify"
            : "left",
    transform: pick("textTransform") ?? "none",
    decorations: (own.textDecorationLine ?? own.textDecoration ?? "")
      .split(/\s+/)
      .filter((kind) => kind === "underline" || kind === "line-through" || kind === "overline"),
    color: pick("color") ?? "#000000",
    width: px(own.width ?? ""),
    height: px(own.height ?? ""),
    padding: [
      side("paddingTop") || pt,
      side("paddingRight") || pr,
      side("paddingBottom") || pb,
      side("paddingLeft") || pl,
    ],
  };
}

/**
 * A run's type (rich-text.ts): the layer's, with what the run sets over it. Sizes in em follow the layer's size;
 * tokens resolve to their light values, like the layer's own.
 */
export function runTextStyle(doc: CanvasDoc, base: TextStyle, styles: RunStyles | undefined): TextStyle {
  if (!styles) return base;
  const tokens = doc.tokenDeclarations("light");
  const read = (value: string | undefined) => (value === undefined ? undefined : resolveVars(value, tokens).trim());
  const out: TextStyle = { ...base };
  const family = read(styles.fontFamily);
  if (family)
    out.families = family
      .split(",")
      .map((name) => name.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  const weight = read(styles.fontWeight);
  if (weight) out.weight = WEIGHTS[weight] ?? (Number.parseInt(weight, 10) || base.weight);
  const slant = read(styles.fontStyle);
  if (slant) out.style = /italic|oblique/.test(slant) ? "italic" : "normal";
  const size = read(styles.fontSize);
  if (size) {
    const n = Number.parseFloat(size);
    if (Number.isFinite(n))
      out.size = size.endsWith("rem")
        ? n * 16
        : size.endsWith("em")
          ? n * base.size
          : size.endsWith("%")
            ? (n / 100) * base.size
            : n;
  }
  const spacing = read(styles.letterSpacing);
  if (spacing) {
    const n = Number.parseFloat(spacing);
    out.letterSpacing = !Number.isFinite(n) ? 0 : spacing.endsWith("em") ? n * out.size : n;
  }
  const color = read(styles.color);
  if (color) out.color = color;
  const transform = read(styles.textTransform);
  if (transform) out.transform = transform;
  const lines = read(styles.textDecorationLine);
  if (lines)
    out.decorations = lines
      .split(/\s+/)
      .filter((kind) => kind === "underline" || kind === "line-through" || kind === "overline");
  return out;
}

function transformText(text: string, transform: string): string {
  if (transform === "uppercase") return text.toUpperCase();
  if (transform === "lowercase") return text.toLowerCase();
  if (transform === "capitalize")
    return text.replace(/(^|\s)(\S)/g, (_, space: string, char: string) => space + char.toUpperCase());
  return text;
}

/** One glyph placed in a line: what it draws, how far it advances, and whether it is a space (a break point). */
type Unit = {
  font: GlyphFont;
  commands: { command: string; args: number[] }[];
  offset: { x: number; y: number };
  advance: number;
  space: boolean;
  /** The type it is drawn in: the layer's, or its run's (rich-text.ts). */
  style: TextStyle;
};

/** A paragraph shaped into glyphs, runs of one font laid out together (kerning and ligatures apply). */
function shape(text: string, fonts: FontLookup, style: TextStyle): Unit[] {
  const chars = Array.from(text);
  const units: Unit[] = [];
  let i = 0;
  while (i < chars.length) {
    const font = fonts(chars[i] as string);
    if (!font) throw new Error(`No font has "${chars[i]}" in ${style.families[0] ?? "this family"}.`);
    let j = i + 1;
    while (j < chars.length && fonts(chars[j] as string) === font) j++;
    const run = font.layout(chars.slice(i, j).join(""));
    const scale = style.size / font.unitsPerEm;
    let at = i;
    run.glyphs.forEach((glyph, g) => {
      const position = run.positions[g] ?? { xAdvance: 0, xOffset: 0, yOffset: 0 };
      const count = Math.max(1, glyph.codePoints.length);
      const text = chars.slice(at, at + count).join("");
      at += count;
      units.push({
        font,
        commands: glyph.path.commands,
        offset: { x: position.xOffset * scale, y: position.yOffset * scale },
        advance: position.xAdvance * scale + style.letterSpacing,
        space: /^\s+$/.test(text),
        style,
      });
    });
    i = j;
  }
  return units;
}

/** Breaks shaped units into lines no wider than `width` (spaces at a line's end hang), as pre-wrap does. */
function wrap(units: Unit[], width: number | null): Unit[][] {
  if (width === null) return [units];
  const lines: Unit[][] = [];
  let line: Unit[] = [];
  let used = 0;
  let i = 0;
  while (i < units.length) {
    // A word and the spaces after it.
    let j = i;
    while (j < units.length && !(units[j] as Unit).space) j++;
    const word = units.slice(i, j);
    let k = j;
    while (k < units.length && (units[k] as Unit).space) k++;
    const spaces = units.slice(j, k);
    const wordWidth = word.reduce((sum, unit) => sum + unit.advance, 0);
    if (line.length && used + wordWidth > width + 0.01) {
      lines.push(line);
      line = [];
      used = 0;
    }
    if (!line.length && wordWidth > width + 0.01) {
      // A word longer than the line breaks between letters (overflow-wrap: break-word).
      for (const unit of word) {
        if (line.length && used + unit.advance > width + 0.01) {
          lines.push(line);
          line = [];
          used = 0;
        }
        line.push(unit);
        used += unit.advance;
      }
    } else {
      line.push(...word);
      used += wordWidth;
    }
    line.push(...spaces);
    used += spaces.reduce((sum, unit) => sum + unit.advance, 0);
    i = k;
  }
  lines.push(line);
  return lines;
}

/** A line's width without the spaces hanging at its end. */
function inkWidth(line: Unit[]): number {
  let end = line.length;
  while (end > 0 && (line[end - 1] as Unit).space) end--;
  return line.slice(0, end).reduce((sum, unit) => sum + unit.advance, 0);
}

const r = (value: number) => String(Math.round(value * 100) / 100);

/**
 * A text layer's glyphs as one path in its own box, with its box's size (the text's when the layer has none of its
 * own) and its colour. `primary` gives the line metrics (the family's first font).
 */
export function outlineTextLayout(
  text: string,
  style: TextStyle,
  fonts: FontLookup,
  primary: GlyphFont,
): { d: string; width: number; height: number; fill: string } {
  const { d, width, height, fill } = outlineRunsLayout([{ text, style, fonts }], style, primary);
  return { d, width, height, fill };
}

/**
 * One run of formatted text (rich-text.ts) to outline: its words, its type over the layer's, and its fonts. `soft`:
 * its line breaks go on inside the paragraph (a list item over more than one line).
 */
export type OutlinePiece = { text: string; style: TextStyle; fonts: FontLookup; soft?: boolean };

/**
 * Formatted text's glyphs: each run shaped in its own font, size, spacing and case, laid out in the layer's box as
 * one paragraph flow, with a path per colour in `layers` (in the order colours first appear). `base` is the layer's
 * type (box, alignment, line height).
 */
export function outlineRunsLayout(
  pieces: OutlinePiece[],
  base: TextStyle,
  primary: GlyphFont,
  /**
   * Text with lists (rich-text.ts): each paragraph's marker and depth, and the fonts markers are drawn in. A list
   * item is indented 1.5em a level plus its marker's box, its marker right aligned in that box, as the canvas draws.
   */
  lists?: { paragraphs: { marker: string | null; indent: number }[]; fonts: FontLookup },
): { d: string; width: number; height: number; fill: string; layers: { d: string; fill: string }[] } {
  const [pt, pr, pb, pl] = base.padding;
  const inner = base.width === null ? null : Math.max(0, base.width - pl - pr);
  const em = 1.5 * base.size;
  // Paragraphs, each its lines between soft breaks (one line unless a soft break splits it).
  const paragraphs: Unit[][][] = [[[]]];
  for (const piece of pieces) {
    transformText(piece.text, piece.style.transform)
      .split("\n")
      .forEach((part, i) => {
        if (i > 0) {
          if (piece.soft) (paragraphs[paragraphs.length - 1] as Unit[][]).push([]);
          else paragraphs.push([[]]);
        }
        const current = paragraphs[paragraphs.length - 1] as Unit[][];
        if (part) (current[current.length - 1] as Unit[]).push(...shape(part, piece.fonts, piece.style));
      });
  }
  const lines: { units: Unit[]; last: boolean; lead: number; marker: Unit[] | null; markerAt: number }[] = [];
  paragraphs.forEach((parts, p) => {
    const info = lists?.paragraphs[p];
    const listed = !!info?.marker;
    const lead = listed ? em * ((info?.indent ?? 0) + 1) : 0;
    const marker = listed && lists ? shape(info?.marker as string, lists.fonts, base) : null;
    const markerInk = marker ? inkWidth(marker) : 0;
    const markerAt = listed ? em * (info?.indent ?? 0) + em - 0.45 * base.size - markerInk : 0;
    parts.forEach((units, part) => {
      const wrapped = wrap(units, inner === null ? null : Math.max(0, inner - lead));
      wrapped.forEach((line, i) => {
        const first = part === 0 && i === 0;
        lines.push({ units: line, last: i === wrapped.length - 1, lead, marker: first ? marker : null, markerAt });
      });
    });
  });
  const metrics = (size: number) => {
    const scale = size / primary.unitsPerEm;
    return {
      ascent: primary.ascent * scale,
      descent: -primary.descent * scale,
      gap: primary.lineGap * scale,
    };
  };
  const contentWidth = inner ?? Math.max(0, ...lines.map((line) => line.lead + inkWidth(line.units)));
  const byFill = new Map<string, string[]>();
  const draw = (fill: string, part: string) => {
    const list = byFill.get(fill);
    if (list) list.push(part);
    else byFill.set(fill, [part]);
  };
  let top = pt;
  for (const line of lines) {
    const size = Math.max(base.size, ...line.units.map((unit) => unit.style.size));
    const { ascent, descent, gap } = metrics(size);
    const natural = ascent + descent + gap;
    // A set line height holds every line, as CSS does; normal grows with the largest type on the line.
    const lineHeight = base.lineHeight ?? natural;
    const ink = inkWidth(line.units);
    const free = contentWidth - line.lead - ink;
    let x = pl + line.lead + (base.align === "center" ? free / 2 : base.align === "right" ? free : 0);
    const spaces = line.units.filter((unit, i) => unit.space && i < line.units.length - 1).length;
    const stretch = base.align === "justify" && !line.last && spaces > 0 ? free / spaces : 0;
    const baseline = top + (lineHeight - (ascent + descent)) / 2 + ascent;
    // Underlines and strike-throughs, as the canvas's exports draw them: one bar per stretch of units drawn alike.
    let segment: { style: TextStyle; start: number; end: number } | null = null;
    const closeSegment = () => {
      if (!segment) return;
      const { style, start, end } = segment;
      const thickness = Math.max(1, style.size / 14);
      for (const kind of style.decorations) {
        const y =
          kind === "underline"
            ? baseline + Math.max(style.size * 0.09, thickness)
            : kind === "overline"
              ? baseline - metrics(style.size).ascent + thickness / 2
              : baseline - style.size * 0.3;
        draw(style.color, `M${r(start)} ${r(y - thickness / 2)}H${r(end)}V${r(y + thickness / 2)}H${r(start)}Z`);
      }
      segment = null;
    };
    const lineEnd = pl + line.lead + (base.align === "center" ? free / 2 : base.align === "right" ? free : 0) + ink;
    // A list item's marker, in the layer's type, before its first line.
    if (line.marker) {
      let mx = pl + line.markerAt;
      for (const unit of line.marker) {
        const s = unit.style.size / unit.font.unitsPerEm;
        const ox = mx + unit.offset.x;
        const oy = baseline - unit.offset.y;
        const at = (ax: number, ay: number) => `${r(ox + ax * s)} ${r(oy - ay * s)}`;
        const parts: string[] = [];
        for (const { command, args: a } of unit.commands) {
          if (command === "moveTo") parts.push(`M${at(a[0] ?? 0, a[1] ?? 0)}`);
          else if (command === "lineTo") parts.push(`L${at(a[0] ?? 0, a[1] ?? 0)}`);
          else if (command === "quadraticCurveTo")
            parts.push(`Q${at(a[0] ?? 0, a[1] ?? 0)} ${at(a[2] ?? 0, a[3] ?? 0)}`);
          else if (command === "bezierCurveTo")
            parts.push(`C${at(a[0] ?? 0, a[1] ?? 0)} ${at(a[2] ?? 0, a[3] ?? 0)} ${at(a[4] ?? 0, a[5] ?? 0)}`);
          else if (command === "closePath") parts.push("Z");
        }
        if (parts.length) draw(base.color, parts.join(""));
        mx += unit.advance;
      }
    }
    for (const unit of line.units) {
      const s = unit.style.size / unit.font.unitsPerEm;
      const ox = x + unit.offset.x;
      const oy = baseline - unit.offset.y;
      const at = (ax: number, ay: number) => `${r(ox + ax * s)} ${r(oy - ay * s)}`;
      const parts: string[] = [];
      for (const { command, args: a } of unit.commands) {
        if (command === "moveTo") parts.push(`M${at(a[0] ?? 0, a[1] ?? 0)}`);
        else if (command === "lineTo") parts.push(`L${at(a[0] ?? 0, a[1] ?? 0)}`);
        else if (command === "quadraticCurveTo") parts.push(`Q${at(a[0] ?? 0, a[1] ?? 0)} ${at(a[2] ?? 0, a[3] ?? 0)}`);
        else if (command === "bezierCurveTo")
          parts.push(`C${at(a[0] ?? 0, a[1] ?? 0)} ${at(a[2] ?? 0, a[3] ?? 0)} ${at(a[4] ?? 0, a[5] ?? 0)}`);
        else if (command === "closePath") parts.push("Z");
      }
      if (parts.length) draw(unit.style.color, parts.join(""));
      const advance = unit.advance + (unit.space ? stretch : 0);
      if (unit.style.decorations.length) {
        if (segment && segment.style !== unit.style) closeSegment();
        // Spaces hanging at a line's end carry no line.
        const end = Math.min(x + advance - unit.style.letterSpacing, lineEnd + (stretch ? stretch * spaces : 0));
        if (segment) segment.end = Math.max(segment.end, end);
        else segment = { style: unit.style, start: x, end };
      } else closeSegment();
      x += advance;
    }
    closeSegment();
    top += lineHeight;
  }
  const layers = [...byFill].map(([fill, parts]) => ({ d: parts.join(""), fill }));
  return {
    d: layers.map((layer) => layer.d).join(""),
    width: base.width ?? contentWidth + pl + pr,
    height: base.height ?? top + pb,
    fill: layers[0]?.fill ?? base.color,
    layers,
  };
}
/** The text a layer draws; the zero-width space an empty text renders draws nothing. */
export const layerText = (node: NodeData): string => (node.text ?? "").replace(/​/g, "");
