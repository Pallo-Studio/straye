import { parseStyleAttribute, splitTopLevel } from "./css";
import { type Embed, normalizeEmbed, splineLink, splineLinkProblem } from "./embed";
import { normalizeGridStyles } from "./grid";
import {
  isRunProp,
  MAX_INDENT,
  mergeRuns,
  normalizeLink,
  normalizeRuns,
  RUN_PROPS,
  type RunProp,
  type RunStyles,
  richRuns,
  runsText,
  type TextBlock,
  type TextLink,
  type TextRun,
} from "./rich-text";
import { isHtmlTag, normalizeField, type SemanticKey, type Semantics, TEXT_TAGS } from "./semantics";
import { normalizeShaderFill } from "./shader";
import type { NodeSpec, Styles } from "./types";
import { normalizeVideoFill } from "./video";

// A small, forgiving HTML parser. It runs where there is no DOMParser (the Worker, Convex, tests), and it only has
// to understand what people paste and agents write: elements, attributes, text, comments and inline SVG.

export type HtmlText = { kind: "text"; text: string };
export type HtmlElement = {
  kind: "element";
  tag: string;
  attrs: Record<string, string>;
  children: HtmlChild[];
  /** SVG elements keep their exact source, so they round-trip without a serializer. */
  raw?: string;
};
export type HtmlChild = HtmlElement | HtmlText;

const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);
const RAW_TEXT = new Set(["script", "style", "textarea", "title"]);
const HTML_ATTRS = new Set([
  "style",
  "src",
  "alt",
  "width",
  "height",
  "hidden",
  "value",
  "placeholder",
  "class",
  "id",
  "layer-name",
  "data-layer-name",
  "data-locked",
  // Semantics (semantics.ts): links, images and accessibility.
  "href",
  "target",
  "rel",
  "loading",
  "role",
  "aria-label",
  "aria-hidden",
  "lang",
  "datetime",
  // An inline link to a frame on the canvas (rich-text.ts), as Straye's HTML export writes it.
  "data-link-node",
]);

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  // Escapes, not the characters: this table once went through a Windows-1252 round trip that turned each of
  // them into two or three wrong ones ("&nbsp;" pasted as an A with a circumflex, then a space).
  nbsp: "\u00a0",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  times: "\u00d7",
  middot: "\u00b7",
  bull: "\u2022",
  rarr: "\u2192",
  larr: "\u2190",
  uarr: "\u2191",
  darr: "\u2193",
  deg: "\u00b0",
  euro: "\u20ac",
  pound: "\u00a3",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

export function escapeText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function escapeAttr(text: string): string {
  return escapeText(text).replace(/"/g, "&quot;");
}

/**
 * A stylesheet as the text of a <style> element. Style values come from the file (a colour, a font, a background), and
 * a value holding "</style>" would end the element and put the rest into the page as markup. Only "</" can end it,
 * and CSS never needs those two together outside strings, urls and comments, where "<\/" reads the same; a lone "<"
 * stays, since media queries use it (width < 768px).
 */
export function escapeStyleText(css: string): string {
  return css.replace(/<\//g, "<\\/");
}

/** Parses a fragment or a whole document into a list of top-level children. */
export function parseHtml(source: string): HtmlChild[] {
  const root: HtmlElement = { kind: "element", tag: "#root", attrs: {}, children: [] };
  const stack: HtmlElement[] = [root];
  const top = () => stack[stack.length - 1] as HtmlElement;
  let i = 0;

  const pushText = (text: string) => {
    if (!text) return;
    const siblings = top().children;
    const last = siblings[siblings.length - 1];
    if (last?.kind === "text") last.text += decodeEntities(text);
    else siblings.push({ kind: "text", text: decodeEntities(text) });
  };

  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt === -1) {
      pushText(source.slice(i));
      break;
    }
    pushText(source.slice(i, lt));
    i = lt;

    if (source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      i = end === -1 ? source.length : end + 3;
      continue;
    }
    if (source[i + 1] === "!" || source[i + 1] === "?") {
      const end = source.indexOf(">", i);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    if (source[i + 1] === "/") {
      const end = source.indexOf(">", i);
      const tag = source
        .slice(i + 2, end === -1 ? source.length : end)
        .trim()
        .toLowerCase();
      i = end === -1 ? source.length : end + 1;
      // Close the nearest open element with this name; a stray closing tag is ignored.
      for (let depth = stack.length - 1; depth > 0; depth--) {
        if ((stack[depth] as HtmlElement).tag === tag) {
          stack.length = depth;
          break;
        }
      }
      continue;
    }
    if (!/[a-zA-Z]/.test(source[i + 1] ?? "")) {
      pushText("<");
      i++;
      continue;
    }

    const open = readOpenTag(source, i);
    i = open.end;
    const element: HtmlElement = { kind: "element", tag: open.tag, attrs: open.attrs, children: [] };

    if (open.tag === "svg" && !open.selfClosing) {
      const close = findSvgClose(source, i);
      element.raw = source.slice(lt, close.end);
      element.children = parseHtml(source.slice(i, close.start));
      top().children.push(element);
      i = close.end;
      continue;
    }
    if (open.tag === "svg") element.raw = source.slice(lt, i);

    top().children.push(element);
    if (open.selfClosing || VOID.has(open.tag)) continue;
    if (RAW_TEXT.has(open.tag)) {
      const closeAt = source.toLowerCase().indexOf(`</${open.tag}`, i);
      const end = closeAt === -1 ? source.length : closeAt;
      if (open.tag === "textarea" || open.tag === "title") pushInto(element, source.slice(i, end));
      const closeEnd = closeAt === -1 ? source.length : source.indexOf(">", closeAt) + 1;
      i = closeEnd > 0 ? closeEnd : source.length;
      continue;
    }
    stack.push(element);
  }
  return root.children;
}

function pushInto(element: HtmlElement, text: string) {
  if (text) element.children.push({ kind: "text", text: decodeEntities(text) });
}

function readOpenTag(source: string, start: number) {
  let i = start + 1;
  const nameMatch = /^[a-zA-Z][\w:-]*/.exec(source.slice(i));
  const tag = (nameMatch?.[0] ?? "").toLowerCase();
  i += tag.length;
  const attrs: Record<string, string> = {};
  let selfClosing = false;
  while (i < source.length) {
    while (/\s/.test(source[i] ?? "")) i++;
    const char = source[i];
    if (char === undefined) break;
    if (char === ">") {
      i++;
      break;
    }
    if (char === "/" && source[i + 1] === ">") {
      selfClosing = true;
      i += 2;
      break;
    }
    const attrMatch = /^[^\s"'>/=]+/.exec(source.slice(i));
    if (!attrMatch) {
      i++;
      continue;
    }
    // SVG attributes are case sensitive (viewBox); the HTML ones this module reads are matched lower case.
    const name = HTML_ATTRS.has(attrMatch[0].toLowerCase()) ? attrMatch[0].toLowerCase() : attrMatch[0];
    i += attrMatch[0].length;
    while (/\s/.test(source[i] ?? "")) i++;
    if (source[i] !== "=") {
      attrs[name] = "";
      continue;
    }
    i++;
    while (/\s/.test(source[i] ?? "")) i++;
    const quote = source[i];
    if (quote === '"' || quote === "'") {
      const close = source.indexOf(quote, i + 1);
      const end = close === -1 ? source.length : close;
      attrs[name] = decodeEntities(source.slice(i + 1, end));
      i = end + 1;
    } else {
      const valueMatch = /^[^\s>]*/.exec(source.slice(i));
      const value = valueMatch?.[0] ?? "";
      attrs[name] = decodeEntities(value);
      i += value.length;
    }
  }
  return { tag, attrs, selfClosing, end: i };
}

/** The matching `</svg>` for an `<svg>` whose open tag ends at `from`, counting nested SVGs. */
function findSvgClose(source: string, from: number): { start: number; end: number } {
  const lower = source.toLowerCase();
  let depth = 1;
  let i = from;
  while (i < source.length) {
    const nextOpen = lower.indexOf("<svg", i);
    const nextClose = lower.indexOf("</svg", i);
    if (nextClose === -1) return { start: source.length, end: source.length };
    if (nextOpen !== -1 && nextOpen < nextClose) {
      const end = source.indexOf(">", nextOpen);
      if (source[end - 1] !== "/") depth++;
      i = end + 1;
      continue;
    }
    depth--;
    const end = source.indexOf(">", nextClose) + 1;
    if (depth === 0) return { start: nextClose, end: end > 0 ? end : source.length };
    i = end;
  }
  return { start: source.length, end: source.length };
}

// ---- HTML to nodes ----

const SKIP = new Set([
  "script",
  "style",
  "head",
  "meta",
  "link",
  "title",
  "template",
  "noscript",
  "base",
  "iframe",
  "object",
]);
const PASS_THROUGH = new Set(["html", "body", "#root"]);
/** Phrasing elements: a block holding only these (and text) becomes one Text node. */
const INLINE = new Set([
  "a",
  "abbr",
  "b",
  "bdi",
  "bdo",
  "br",
  "cite",
  "code",
  "data",
  "del",
  "dfn",
  "em",
  "i",
  "ins",
  "kbd",
  "label",
  "mark",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
  "var",
  "wbr",
]);
/** Styles Straye does not model, so they are dropped: margins and box-sizing (always border-box). */
const DROPPED =
  /^(margin|marginTop|marginRight|marginBottom|marginLeft|marginInline|marginBlock|boxSizing|float|clear)$/;

/** Layout boxes: flex and grid containers keep every child as an item of its own. */
const LAYOUTS: Record<string, string> = { flex: "flex", "inline-flex": "flex", grid: "grid", "inline-grid": "grid" };

function cleanStyles(styles: Styles): { styles: Styles; hidden: boolean } {
  const out: Styles = {};
  let hidden = false;
  for (const [prop, value] of Object.entries(normalizeGridStyles(styles))) {
    if (DROPPED.test(prop)) continue;
    // A one-part background shorthand is a plain fill: store it as the property the inspector edits.
    if (
      prop === "background" &&
      splitTopLevel(value.trim(), " ").length === 1 &&
      splitTopLevel(value, ",").length === 1
    ) {
      const fill = value.trim();
      if (/^(url\(|(repeating-)?(linear|radial|conic)-gradient\()/i.test(fill)) out.backgroundImage = fill;
      else out.backgroundColor = fill;
      continue;
    }
    if (prop === "display") {
      if (value === "none") hidden = true;
      else if (LAYOUTS[value]) out.display = LAYOUTS[value] as string;
      continue;
    }
    out[prop] = value;
  }
  return { styles: out, hidden };
}

/**
 * HTML's own whitespace, which layout collapses. Not JavaScript's \s: that also matches the no-break space, and
 * collapsing &nbsp; to a plain space lets text wrap where its author said it must not.
 */
const HTML_SPACE = /[ \t\n\r\f]+/g;

/** Collapses whitespace the way a browser lays out normal text; <br> becomes a line break. */
function inlineText(children: HtmlChild[]): string {
  let text = "";
  const walk = (list: HtmlChild[]) => {
    for (const child of list) {
      if (child.kind === "text") text += child.text.replace(HTML_SPACE, " ");
      else if (child.tag === "br") text += "\n";
      else if (!SKIP.has(child.tag)) walk(child.children);
    }
  };
  walk(children);
  return text
    .split("\n")
    .map((line) => line.replace(/^ +| +$/g, ""))
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}

// ---- Formatted text ----

/** What a run prop is when nothing sets it: a run saying only this sets nothing. */
const RUN_DEFAULTS: Partial<Record<RunProp, RegExp>> = {
  fontStyle: /^normal$/,
  fontWeight: /^(400|normal)$/,
  textDecorationLine: /^none$/,
  textDecorationStyle: /^solid$/,
  textTransform: /^none$/,
  letterSpacing: /^normal$/,
  backgroundColor: /^(transparent|rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\))$/,
};

const isRunDefault = (prop: RunProp, value: string) => !!RUN_DEFAULTS[prop]?.test(value);

/** A style value as a run keeps it: keywords as numbers where the inspector uses numbers, inherit as nothing. */
function runValue(prop: RunProp, value: string): string | null {
  const v = value.trim();
  if (!v || /^(inherit|initial|unset|revert|revert-layer)$/i.test(v)) return null;
  if (prop === "fontWeight") return { bold: "700", bolder: "700", lighter: "300", normal: "400" }[v] ?? v;
  return v;
}

/** The run props an element's style attribute sets, its shorthands read as the longhands runs keep. */
function styleRunProps(element: HtmlElement): RunStyles {
  const out: RunStyles = {};
  for (const [prop, value] of Object.entries(parseStyleAttribute(element.attrs.style ?? ""))) {
    if (prop === "textDecoration") {
      const lines = value.split(/\s+/).filter((part) => /^(underline|overline|line-through|none)$/.test(part));
      if (lines.length) out.textDecorationLine = lines.join(" ");
    } else if (prop === "background") {
      // A one-colour background is a highlight; images and gradients aren't.
      const fill = value.trim();
      if (splitTopLevel(fill, " ").length === 1 && !/(url|gradient)\(/i.test(fill)) out.backgroundColor = fill;
    } else if (isRunProp(prop)) {
      const clean = runValue(prop, value);
      if (clean !== null) out[prop] = clean;
    }
  }
  return out;
}

/** What an inline element means for its text: its tag (b, i, u, s, mark), then its own styles. */
function elementRunStyles(element: HtmlElement, context: RunStyles): RunStyles {
  const out: RunStyles = { ...context };
  const tag = element.tag;
  if (tag === "b" || tag === "strong") out.fontWeight = "700";
  if (tag === "i" || tag === "em" || tag === "cite" || tag === "var" || tag === "dfn") out.fontStyle = "italic";
  const addLine = (line: string) => {
    const lines = new Set((out.textDecorationLine ?? "").split(/\s+/).filter((part) => part && part !== "none"));
    lines.add(line);
    out.textDecorationLine = [...lines].join(" ");
  };
  if (tag === "u" || tag === "ins") addLine("underline");
  if (tag === "s" || tag === "del" || tag === "strike") addLine("line-through");
  if (tag === "mark") out.backgroundColor = "yellow";
  const own = styleRunProps(element);
  // A link is underlined unless its styles say how it looks, as a browser draws it; its colour is the text's.
  if (tag === "a" && own.textDecorationLine === undefined && context.textDecorationLine === undefined)
    out.textDecorationLine = "underline";
  for (const prop of RUN_PROPS) {
    const value = own[prop];
    if (value === undefined) continue;
    // A default only means something where it undoes what the text around it set.
    if (isRunDefault(prop, value) && context[prop] === undefined) delete out[prop];
    else out[prop] = value;
  }
  return out;
}

function linkOf(element: HtmlElement): TextLink | undefined {
  return normalizeLink({
    href: element.attrs.href,
    nodeId: element.attrs["data-link-node"],
    target: element.attrs.target,
    rel: element.attrs.rel,
  });
}

/**
 * Inline content as runs, whitespace collapsed the way a browser lays out normal text (inlineText): spaces collapse
 * across elements, lines lose their leading and trailing spaces, and the text its leading and trailing breaks.
 * `context` is what the text starts with (the layer's own type), so a span that undoes it is kept.
 */
function inlineRuns(children: HtmlChild[], context: RunStyles): TextRun[] {
  const pieces: TextRun[] = [];
  const walk = (list: HtmlChild[], styles: RunStyles, link: TextLink | undefined) => {
    for (const child of list) {
      if (child.kind === "text") pieces.push({ text: child.text.replace(HTML_SPACE, " "), styles, link });
      else if (child.tag === "br") pieces.push({ text: "\n", styles, link });
      else if (!SKIP.has(child.tag))
        walk(child.children, elementRunStyles(child, styles), child.tag === "a" ? (linkOf(child) ?? link) : link);
    }
  };
  walk(children, context, undefined);
  const chars: { char: string; piece: number }[] = [];
  pieces.forEach((piece, index) => {
    for (const char of piece.text) {
      // Spaces collapse into one, and none starts or ends a line.
      const last = chars[chars.length - 1]?.char;
      if (char === " " && (last === " " || last === "\n" || last === undefined)) continue;
      if (char === "\n" && last === " ") chars.pop();
      chars.push({ char, piece: index });
    }
  });
  const end = () => chars[chars.length - 1]?.char;
  while (end() === " " || end() === "\n") chars.pop();
  while (chars[0]?.char === "\n") chars.shift();
  const out: TextRun[] = [];
  for (const { char, piece } of chars) {
    const source = pieces[piece] as TextRun;
    const last = out[out.length - 1];
    if (last && last.styles === source.styles && last.link === source.link) last.text += char;
    else out.push({ text: char, styles: source.styles, link: source.link });
  }
  return out;
}

/**
 * Inline content as a text layer's words: the plain text, the layer's styles (with what every word shares lifted up
 * from the runs, so plain text stays plain) and the runs when words differ (rich-text.ts).
 */
function richText(children: HtmlChild[], layer: Styles): { text: string; styles: Styles; runs?: TextRun[] } {
  return finishText(inlineRuns(children, runContext(layer)), layer);
}

/** The run props a layer's own styles set, which its text starts from. */
function runContext(layer: Styles): RunStyles {
  const context: RunStyles = {};
  for (const prop of RUN_PROPS) if (layer[prop]) context[prop] = layer[prop];
  return context;
}

/** Run props a reader sees on a space as well as on a letter. */
const DRAWN_ON_SPACES = new Set<RunProp>([
  "textDecorationLine",
  "textDecorationStyle",
  "textDecorationColor",
  "backgroundColor",
]);

/** Runs as a text layer's words: what every word shares lifted onto the layer, defaults dropped, alike runs joined. */
function finishText(runs: TextRun[], layer: Styles): { text: string; styles: Styles; runs?: TextRun[] } {
  const styles: Styles = { ...layer };
  const words = runs.filter((run) => /\S/.test(run.text));
  for (const prop of RUN_PROPS) {
    // A line or a highlight is drawn under spaces too, so it lifts only when the spaces between the words carry it.
    const among = DRAWN_ON_SPACES.has(prop) ? runs : words;
    const first = among[0]?.styles?.[prop];
    if (first !== undefined && among.every((run) => run.styles?.[prop] === first)) styles[prop] = first;
  }
  for (const prop of RUN_PROPS) {
    const value = styles[prop];
    if (value !== undefined && !layer[prop] && isRunDefault(prop, value)) delete styles[prop];
  }
  const own = runs.map((run) => {
    const kept: RunStyles = {};
    for (const prop of RUN_PROPS) {
      const value = run.styles?.[prop];
      if (value === undefined || value === styles[prop]) continue;
      if (isRunDefault(prop, value) && styles[prop] === undefined) continue;
      kept[prop] = value;
    }
    return {
      text: run.text,
      styles: kept,
      ...(run.link ? { link: run.link } : {}),
      ...(run.block ? { block: run.block } : {}),
      ...(run.soft ? { soft: true as const } : {}),
    };
  });
  const merged = mergeRuns(absorbSpaces(own));
  const rich = richRuns(merged);
  return { text: runsText(merged), styles, ...(rich ? { runs: rich } : {}) };
}

/** Props a space looks the same in either way: a space between two bold words may as well be bold. */
const SPACE_BLIND = new Set<string>(["fontWeight", "fontStyle", "color", "textTransform"]);

/**
 * Spaces between two runs formatted alike join them (`<b>All</b> <b>bold</b>` is one bold run), where the space
 * would look the same; an underline or a highlight would show on it, so those stay apart.
 */
function absorbSpaces(runs: TextRun[]): TextRun[] {
  return runs.map((run, i) => {
    const before = runs[i - 1];
    const after = runs[i + 1];
    if (!before || !after || /[^ ]/.test(run.text) || run.link || before.link || after.link) return run;
    if (JSON.stringify(before.styles ?? {}) !== JSON.stringify(after.styles ?? {})) return run;
    const props = new Set([...Object.keys(before.styles ?? {}), ...Object.keys(run.styles ?? {})]);
    for (const prop of props)
      if (
        (before.styles as Styles | undefined)?.[prop] !== (run.styles as Styles | undefined)?.[prop] &&
        !SPACE_BLIND.has(prop)
      )
        return run;
    return { ...run, styles: before.styles };
  });
}

// ---- Lists and paragraphs in one text ----

const LIST_TAGS = new Set(["ul", "ol"]);
const PARAGRAPH_TAGS = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote"]);

/**
 * A list (or the controller's own exported text, data-straye-text) as one text's paragraphs (rich-text.ts): each li a list item,
 * nested lists one level deeper, p and loose inline content plain paragraphs. Null when something in it is more than
 * paragraphs and lists, so it stays layers.
 */
function blockRuns(children: HtmlChild[], context: RunStyles): TextRun[] | null {
  const lines: { runs: TextRun[]; block: TextBlock | null }[] = [];
  let inline: HtmlChild[] = [];
  const flush = () => {
    if (inline.some((child) => child.kind === "element" || /[^ \t\n\r\f]/.test(child.text)))
      lines.push({ runs: inlineRuns(inline, context), block: null });
    inline = [];
  };
  const list = (element: HtmlElement, indent: number): boolean => {
    const kind = element.tag === "ol" ? "ordered" : "bullet";
    for (const item of element.children) {
      if (item.kind === "text") {
        if (/[^ \t\n\r\f]/.test(item.text)) return false;
        continue;
      }
      // Google Docs nests a list as a sibling of the item it belongs under, not inside it.
      if (LIST_TAGS.has(item.tag)) {
        if (!list(item, Math.min(indent + 1, MAX_INDENT))) return false;
        continue;
      }
      if (item.tag !== "li") return false;
      const own = itemContent(item.children.filter((child) => child.kind === "text" || !LIST_TAGS.has(child.tag)));
      if (!own) return false;
      const block: TextBlock = indent ? { list: kind, indent } : { list: kind };
      lines.push({ runs: inlineRuns(own, elementRunStyles(item, context)), block });
      for (const nested of item.children)
        if (nested.kind === "element" && LIST_TAGS.has(nested.tag) && !list(nested, Math.min(indent + 1, MAX_INDENT)))
          return false;
    }
    return true;
  };
  for (const child of children) {
    if (child.kind === "text" || INLINE.has(child.tag) || SKIP.has(child.tag)) {
      inline.push(child);
      continue;
    }
    flush();
    if (LIST_TAGS.has(child.tag)) {
      if (!list(child, 0)) return null;
    } else if (PARAGRAPH_TAGS.has(child.tag) && isInlineOnly(child.children)) {
      lines.push({ runs: inlineRuns(child.children, elementRunStyles(child, context)), block: null });
    } else return null;
  }
  flush();
  if (!lines.some((line) => line.block)) return null;
  const out: TextRun[] = [];
  lines.forEach((line, i) => {
    // A <br> inside a paragraph or an item is a soft break: the item goes on over more than one line.
    for (const run of line.runs) {
      if (!run.text.includes("\n")) {
        out.push(run);
        continue;
      }
      for (const part of run.text.split(/(\n+)/))
        if (part) out.push(part.startsWith("\n") ? { ...run, text: part, soft: true } : { ...run, text: part });
    }
    if (i < lines.length - 1) out.push(line.block ? { text: "\n", block: line.block } : { text: "\n" });
    else if (line.block) out.push({ text: "", block: line.block });
  });
  return out;
}

/** Whether a list is items of text (one text with list paragraphs) rather than a menu of links or a layout. */
function textualList(element: HtmlElement, styles: Styles): boolean {
  if (styles.display === "flex" || styles.display === "grid") return false;
  // A nested list may sit beside the items, as Google Docs writes it.
  const items = element.children.filter(
    (child): child is HtmlElement => child.kind === "element" && !LIST_TAGS.has(child.tag),
  );
  return (
    items.length > 0 &&
    items.every((item) => item.tag === "li" && !soleLink(item) && !item.attrs.style?.includes("display"))
  );
}

/** A text spec from paragraphs and lists. */
function blockSpecFrom(element: HtmlElement, layer: Styles, base: Partial<NodeSpec>): NodeSpec | null {
  const runs = blockRuns(LIST_TAGS.has(element.tag) ? [element] : element.children, runContext(layer));
  if (!runs) return null;
  const { text, styles, runs: rich } = finishText(runs, layer);
  if (!text.trim()) return null;
  return { type: "text", name: base.name ?? textName(text), ...base, styles, text, ...(rich ? { runs: rich } : {}) };
}

/** A text spec from inline content, its runs when its words differ. */
function textSpecFrom(children: HtmlChild[], layer: Styles, base: Partial<NodeSpec> = {}): NodeSpec | null {
  const { text, styles, runs } = richText(children, layer);
  if (!text) return null;
  return { type: "text", name: base.name ?? textName(text), ...base, styles, text, ...(runs ? { runs } : {}) };
}

const isInlineOnly = (children: HtmlChild[]) =>
  children.every((child) => child.kind === "text" || INLINE.has(child.tag) || SKIP.has(child.tag));

const BREAK: HtmlElement = { kind: "element", tag: "br", attrs: {}, children: [] };

/**
 * A list item's words: its inline content, or the paragraphs it wraps them in (Google Docs puts each item's text in
 * a `<p>`), one soft break between two. Null when it holds more than that.
 */
function itemContent(children: HtmlChild[]): HtmlChild[] | null {
  if (isInlineOnly(children)) return children;
  const paragraphs: HtmlChild[][] = [];
  for (const child of children) {
    if (child.kind === "text") {
      if (/[^ \t\n\r\f]/.test(child.text)) return null;
    } else if ((child.tag === "p" || child.tag === "div") && isInlineOnly(child.children)) paragraphs.push([child]);
    else return null;
  }
  return paragraphs.flatMap((paragraph, i) => (i ? [BREAK, ...paragraph] : paragraph));
}

/**
 * Type styles from one inline element wrapping all of a box's text, as in `<div><span style="color: #fff">Go</span>
 * </div>`, the usual way to style a label. The innermost wrapper wins, as it would in a browser.
 */
function wrapperStyles(children: HtmlChild[]): Styles {
  const content = children.filter((child) => child.kind !== "text" || /[^ \t\n\r\f]/.test(child.text));
  const only = content[0];
  if (content.length !== 1 || !only || only.kind === "text" || !INLINE.has(only.tag)) return {};
  return { ...cleanStyles(parseStyleAttribute(only.attrs.style ?? "")).styles, ...wrapperStyles(only.children) };
}

function textName(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  // Capped where the node is made (doc.ts capName), at a word.
  return single || "Text";
}

function baseSpec(element: HtmlElement, styles: Styles, hidden: boolean): Pick<NodeSpec, "name" | "locked" | "hidden"> {
  const spec: Pick<NodeSpec, "name" | "locked" | "hidden"> = {};
  const name = element.attrs["layer-name"] ?? element.attrs["data-layer-name"];
  if (name) spec.name = name;
  if ("data-locked" in element.attrs) spec.locked = true;
  if ("hidden" in element.attrs || hidden || styles.visibility === "hidden") spec.hidden = true;
  return spec;
}

function sizeFromAttrs(element: HtmlElement, styles: Styles) {
  for (const axis of ["width", "height"] as const) {
    const value = element.attrs[axis];
    if (!styles[axis] && value && /^\d+(\.\d+)?$/.test(value)) styles[axis] = `${value}px`;
    else if (!styles[axis] && value && /^\d+(\.\d+)?(px|%)$/.test(value)) styles[axis] = value;
  }
}

/** Root attributes the SVG node takes over: its style, layer name, lock and visibility. */
const NODE_ATTRS = new Set(["style", "layer-name", "data-layer-name", "data-locked", "hidden"]);

/**
 * An SVG node's markup without the root attributes the node took over. Left in, an inline width beat the rule that
 * makes the drawing fill the node, so a resized SVG kept drawing at its first size, an inline left or top shifted
 * the drawing a second time inside the node, and layer-name leaked into SVG exports and get_jsx.
 */
function svgMarkup(raw: string): string {
  const open = readOpenTag(raw, 0);
  const kept = Object.entries(open.attrs).filter(([name]) => !NODE_ATTRS.has(name.toLowerCase()));
  if (kept.length === Object.keys(open.attrs).length) return raw;
  const attrs = kept.map(([name, value]) => ` ${name}="${escapeAttr(value)}"`).join("");
  return `<svg${attrs}${open.selfClosing ? " />" : ">"}${raw.slice(open.end)}`;
}

// ---- Semantics ----

/**
 * What an element says about itself in HTML: its tag (unless div, the default) and the attributes semantics.ts
 * keeps. A paste is forgiving: a value that doesn't check out is left behind rather than refusing the paste.
 */
export function semanticsOf(element: HtmlElement): Semantics | undefined {
  const attrs = element.attrs;
  const raw: Partial<Record<SemanticKey, unknown>> = {};
  if (element.tag !== "div" && element.tag !== "svg" && isHtmlTag(element.tag)) raw.tag = element.tag;
  if (attrs.href !== undefined) raw.href = attrs.href;
  if (attrs.target === "_blank" || attrs.target === "_self") raw.target = attrs.target;
  if (attrs.rel) raw.rel = attrs.rel;
  const hidden = attrs["aria-hidden"] === "true" || attrs.role === "presentation" || attrs.role === "none";
  if (element.tag === "img") {
    if (attrs.alt === "" || hidden) raw.decorative = true;
    else if (attrs.alt !== undefined) raw.alt = attrs.alt;
    if (attrs.loading === "lazy" || attrs.loading === "eager") raw.loading = attrs.loading;
    for (const side of ["width", "height"] as const)
      if (/^\d+(\.\d+)?$/.test(attrs[side] ?? "")) raw[side] = Number(attrs[side]);
  } else if (hidden && element.tag === "svg") raw.decorative = true;
  if (attrs["aria-label"]) raw.ariaLabel = attrs["aria-label"];
  if (attrs.role && !hidden && !(element.tag === "svg" && attrs.role === "img")) raw.role = attrs.role;
  if (attrs.lang) raw.lang = attrs.lang;
  if (attrs.datetime) raw.dateTime = attrs.datetime;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    try {
      const clean = normalizeField(key as SemanticKey, value);
      if (clean !== undefined) out[key] = clean;
    } catch {
      // Left behind: see above.
    }
  }
  return Object.keys(out).length ? (out as Semantics) : undefined;
}

/** The element's semantics on the node it became (one node; a pass-through or a clone keeps none). */
function withSemantics(element: HtmlElement, specs: NodeSpec[]): NodeSpec[] {
  if (specs.length !== 1 || PASS_THROUGH.has(element.tag) || element.tag === "x-straye-clone") return specs;
  const semantics = semanticsOf(element);
  const [spec] = specs as [NodeSpec];
  if (!semantics) return specs;
  if (semantics.tag && spec.type === "text" && !(TEXT_TAGS as string[]).includes(semantics.tag)) delete semantics.tag;
  if (spec.type === "svg") delete semantics.tag;
  return Object.keys(semantics).length ? [{ ...spec, semantics: { ...spec.semantics, ...semantics } }] : specs;
}

/** The one link a block holds and nothing else (whitespace aside), or null. */
function soleLink(element: HtmlElement): HtmlElement | null {
  if (element.tag === "a" || !isInlineOnly(element.children)) return null;
  const content = element.children.filter((child) => child.kind !== "text" || /[^ \t\n\r\f]/.test(child.text));
  const only = content[0];
  if (content.length !== 1 || !only || only.kind !== "element" || only.tag !== "a") return null;
  return only.attrs.href !== undefined && inlineText(only.children) ? only : null;
}

/** Set while `htmlToSpecs` runs with a clone resolver, for `<x-straye-clone node-id="...">`. */
let resolveClone: ((nodeId: string) => NodeSpec | null) | null = null;

function cloneSpec(element: HtmlElement, styles: Styles, base: Pick<NodeSpec, "name" | "locked" | "hidden">) {
  const nodeId = element.attrs["node-id"] ?? "";
  const source = resolveClone?.(nodeId);
  if (!source) throw new Error(`Node not found: ${nodeId}`);
  // The clone keeps the source's subtree; its own inline styles and layer name win over the source's.
  return [{ ...source, ...base, styles: { ...(source.styles ?? {}), ...styles } }];
}

/**
 * A box written with `data-shader='{"shader":"mesh-gradient", ...}'` (what Straye's HTML export writes) keeps its
 * shader fill. A fill that can't be read is an error, so an agent learns what to fix rather than losing it.
 */
function elementToSpecs(element: HtmlElement): NodeSpec[] {
  return withEmbed(element, withVideoFill(element, withShaderFill(element, elementSpecs(element))));
}

/**
 * A box written with `data-rive='{"asset":"https://.../file.riv","stateMachine":"..."}'` keeps its Rive embed
 * (embed.ts), like data-video. The canvas Straye's HTML export draws it on (data-rive-canvas) is skipped.
 * `data-spline='{"scene":"https://.../scene.splinecode","variables":{...}}'` keeps a Spline embed the same way, and
 * takes a bare scene URL too (a code export is kept as its sourceUrl). Its <spline-viewer data-spline-viewer> is
 * skipped.
 */
function withEmbed(element: HtmlElement, specs: NodeSpec[]): NodeSpec[] {
  const rive = element.attrs["data-rive"];
  const spline = element.attrs["data-spline"];
  if (rive === undefined && spline === undefined) return specs;
  let embed: Embed;
  if (rive !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rive);
    } catch {
      throw new Error(
        'data-rive must be JSON, like {"asset":"https://.../file.riv","stateMachine":"State Machine 1"}.',
      );
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error('data-rive must be a JSON object, like {"asset":"https://.../file.riv"}.');
    embed = normalizeEmbed({ ...(parsed as object), kind: "rive" });
  } else {
    const value = (spline as string).trim();
    let parsed: unknown;
    if (value.startsWith("{")) {
      try {
        parsed = JSON.parse(value);
      } catch {
        throw new Error(
          'data-spline must be JSON, like {"scene":"https://.../scene.splinecode"}, or the scene\'s URL.',
        );
      }
    } else {
      const link = splineLink(value);
      if (link) {
        const problem = splineLinkProblem(link);
        if (problem) throw new Error(problem);
      }
      parsed = { scene: value, ...(link?.kind === "code" ? { sourceUrl: link.url } : {}) };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error('data-spline must be a JSON object, like {"scene":"https://.../scene.splinecode"}.');
    embed = normalizeEmbed({ ...(parsed as object), kind: "spline" });
  }
  for (const spec of specs) if (spec.type === "frame" || spec.type === "rectangle") spec.embed = embed;
  return specs;
}

/** A box written with `data-video='{"src":"https://..."}'` keeps its video fill (video.ts), like data-shader. */
function withVideoFill(element: HtmlElement, specs: NodeSpec[]): NodeSpec[] {
  const raw = element.attrs["data-video"];
  if (raw === undefined) return specs;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('data-video must be JSON, like {"src":"https://...","fit":"cover","loop":true}.');
  }
  const video = normalizeVideoFill(parsed);
  for (const spec of specs) if (spec.type === "frame" || spec.type === "rectangle") spec.video = video;
  return specs;
}

function withShaderFill(element: HtmlElement, specs: NodeSpec[]): NodeSpec[] {
  const raw = element.attrs["data-shader"];
  if (raw === undefined) return specs;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('data-shader must be JSON, like {"shader":"mesh-gradient","params":{"speed":1}}.');
  }
  const shader = normalizeShaderFill(parsed);
  for (const spec of specs) if (spec.type === "frame" || spec.type === "rectangle") spec.shader = shader;
  return specs;
}

function elementSpecs(element: HtmlElement): NodeSpec[] {
  if (SKIP.has(element.tag) || element.tag === "br") return [];
  if (element.tag === "canvas" && element.attrs["data-rive-canvas"] !== undefined) return [];
  if (element.tag === "spline-viewer" && element.attrs["data-spline-viewer"] !== undefined) return [];
  if (PASS_THROUGH.has(element.tag)) return childrenToSpecs(element.children);

  const parsed = cleanStyles(parseStyleAttribute(element.attrs.style ?? ""));
  const styles = parsed.styles;
  const base = baseSpec(element, styles, parsed.hidden);

  if (element.tag === "x-straye-clone") return cloneSpec(element, styles, base);

  if (element.tag === "svg") {
    sizeFromAttrs(element, styles);
    return [{ type: "svg", name: base.name ?? "SVG", ...base, styles, svg: svgMarkup(element.raw ?? "<svg></svg>") }];
  }

  if (element.tag === "img") {
    sizeFromAttrs(element, styles);
    const src = element.attrs.src ?? "";
    const fit = styles.objectFit === "contain" ? "contain" : "cover";
    delete styles.objectFit;
    const position = styles.objectPosition ?? "center";
    delete styles.objectPosition;
    if (src) {
      styles.backgroundImage = `url("${src.replace(/"/g, "%22")}")`;
      styles.backgroundSize = fit;
      styles.backgroundPosition = position;
      styles.backgroundRepeat = "no-repeat";
    }
    return [{ type: "frame", name: base.name ?? (element.attrs.alt?.slice(0, 50) || "Image"), ...base, styles }];
  }

  if (element.tag === "input" || element.tag === "textarea") {
    // Inputs and textareas become frames holding their text: the value, else the placeholder.
    const text =
      element.tag === "input" ? (element.attrs.value ?? element.attrs.placeholder ?? "") : inlineText(element.children);
    if (!styles.display) {
      styles.display = "flex";
      styles.alignItems = "center";
    }
    const children: NodeSpec[] = text ? [{ type: "text", name: textName(text), text, styles: {} }] : [];
    return [{ type: "frame", name: base.name ?? "Input", ...base, styles, children }];
  }

  if (element.tag === "hr") {
    if (!styles.height && !styles.borderTop && !styles.borderBottom) styles.height = "1px";
    if (!styles.backgroundColor && !styles.background && !styles.borderTop) styles.backgroundColor = "currentColor";
    if (!styles.width && !styles.alignSelf) styles.alignSelf = "stretch";
    return [{ type: "frame", name: base.name ?? "Divider", ...base, styles }];
  }

  if (styles.display === "flex" || styles.display === "grid") {
    // A flex or grid box keeps its layout as a frame, even around plain text, and lays its children out as a
    // browser does.
    return [
      { type: "frame", name: base.name ?? "Frame", ...base, styles, children: flexItemsToSpecs(element.children) },
    ];
  }

  // A list of text, or the controller's own exported text holding lists: one text layer with list paragraphs (rich-text.ts).
  if ("data-straye-text" in element.attrs || (LIST_TAGS.has(element.tag) && textualList(element, styles))) {
    const spec = blockSpecFrom(element, styles, base);
    if (spec) return [spec];
  }

  const link = soleLink(element);
  if (link) {
    // A block whose whole content is one link (<li><a href="/about">About</a></li>): the block, holding the link.
    const [inner] = withSemantics(link, elementSpecs(link));
    return [
      {
        type: "frame",
        name: base.name ?? textName(inlineText(link.children)),
        ...base,
        styles,
        children: inner ? [inner] : [],
      },
    ];
  }

  // Inline content is one text layer, its formatting and links as runs (rich-text.ts).
  const text = isInlineOnly(element.children)
    ? textSpecFrom(element.children, { ...styles, ...wrapperStyles(element.children) }, base)
    : null;
  if (text) return [text];

  return [{ type: "frame", name: base.name ?? "Frame", ...base, styles, children: childrenToSpecs(element.children) }];
}

/**
 * A flex container's children: every element is an item of its own, spans included (flex makes them blocks), and
 * each run of loose text between them is one more. `<div style="display:flex"><span>Card</span><span>#1</span>`
 * is two texts, as the browser shows it, not one "Card#1".
 */
function flexItemsToSpecs(children: HtmlChild[]): NodeSpec[] {
  const out: NodeSpec[] = [];
  let run: HtmlChild[] = [];
  const flush = () => {
    const spec = textSpecFrom(run, {});
    if (spec) out.push(spec);
    run = [];
  };
  for (const child of children) {
    if (child.kind === "text") {
      run.push(child);
      continue;
    }
    flush();
    out.push(...withSemantics(child, elementToSpecs(child)));
  }
  flush();
  return out;
}

function childrenToSpecs(children: HtmlChild[]): NodeSpec[] {
  const out: NodeSpec[] = [];
  let run: HtmlChild[] = [];
  const flush = () => {
    const text = inlineText(run);
    const elements = run.filter((child) => child.kind === "element");
    const only = elements[0];
    // A lone inline element between blocks (a link, a <time>) is a text node of its own that keeps its tag.
    const lone =
      elements.length === 1 &&
      only?.kind === "element" &&
      run.every((child) => child === only || (child.kind === "text" && !/[^ \t\n\r\f]/.test(child.text)));
    if (text && lone && only?.kind === "element") {
      // The element is the layer: what its tag means (a <strong> is bold) is the layer's type, and a link is the
      // layer's tag rather than a link inside it.
      const layer = only.tag === "a" ? {} : (elementRunStyles(only, {}) as Styles);
      const inner = textSpecFrom(only.children, layer);
      const [spec] = inner ? withSemantics(only, [inner]) : [];
      if (spec) out.push(spec);
    } else if (text) {
      const spec = textSpecFrom(run, {});
      if (spec) out.push(spec);
    }
    run = [];
  };
  for (const child of children) {
    // Loose text and inline elements between blocks gather into one Text node each.
    if (
      child.kind === "text" ||
      (INLINE.has(child.tag) && child.tag !== "br" && isInlineOnly(child.children) && !child.attrs.style)
    ) {
      run.push(child);
      continue;
    }
    flush();
    out.push(...withSemantics(child, elementToSpecs(child)));
  }
  flush();
  return out;
}

/**
 * What a pasted text's shared type carries into the text it lands in: emphasis. Its family, size and colour are the
 * source document's body type (Google Docs writes 11pt Arial black on every span), not something the words mean.
 */
const PASTED_EMPHASIS = new Set<string>([
  "fontWeight",
  "fontStyle",
  "textDecorationLine",
  "textDecorationStyle",
  "textDecorationColor",
  "backgroundColor",
]);

/**
 * Clipboard HTML as runs, for pasting into a text being typed: the controller's own copied runs exactly (data-straye-runs),
 * else every text the HTML makes, one per line, with its layer's emphasis carried into its runs and words that
 * differ from the rest keeping what makes them differ.
 */
export function htmlToRuns(html: string): TextRun[] {
  const own = /data-straye-runs="([^"]*)"/.exec(html);
  if (own?.[1]) {
    try {
      return normalizeRuns(JSON.parse(decodeEntities(own[1])));
    } catch {
      // Not ours after all: read it as HTML.
    }
  }
  const out: TextRun[] = [];
  const walk = (specs: NodeSpec[]) => {
    for (const spec of specs) {
      if (spec.type !== "text") {
        walk(spec.children ?? []);
        continue;
      }
      if (out.length) out.push({ text: "\n" });
      const base: Record<string, string | number> = {};
      for (const prop of RUN_PROPS) {
        const value = spec.styles?.[prop];
        if (PASTED_EMPHASIS.has(prop) && value !== undefined && value !== null && value !== "") base[prop] = value;
      }
      for (const run of spec.runs ?? [{ text: spec.text ?? "" }])
        out.push({ ...run, styles: { ...(base as RunStyles), ...run.styles } });
    }
  };
  walk(htmlToSpecs(html));
  return normalizeRuns(out);
}

/**
 * HTML to node specs, as pasted HTML and `write_html` read it: inline styles only, flex and grid layout. With `clone`,
 * `<x-straye-clone node-id="..." style="...">` copies an existing node's subtree (write_html's clone shortcut).
 */
/** The text of every <style> element in some HTML, joined: where pasted and written @keyframes come from. */
export function stylesheetsIn(html: string): string {
  if (!/<style/i.test(html)) return "";
  // Read from the source as the tokenizer reads raw text (parseHtml keeps no <style> content): everything up to the
  // first closing tag, or the end.
  // Scanned by hand, not with one regex: `<style\b[^>]*>` backtracks over every later character for each "<style " that
  // never closes its tag, which is quadratic in input a server reads from write_html.
  const out: string[] = [];
  const open = /<style\b/gi;
  const close = /<\/style\s*>/gi;
  for (let match = open.exec(html); match; match = open.exec(html)) {
    const tagEnd = html.indexOf(">", open.lastIndex);
    // No ">" after this tag means none after any later one either.
    if (tagEnd === -1) break;
    close.lastIndex = tagEnd + 1;
    const end = close.exec(html);
    out.push(html.slice(tagEnd + 1, end ? end.index : html.length));
    if (!end) break;
    open.lastIndex = close.lastIndex;
  }
  return out.join("\n");
}

export function htmlToSpecs(html: string, options: { clone?: (nodeId: string) => NodeSpec | null } = {}): NodeSpec[] {
  resolveClone = options.clone ?? null;
  try {
    return childrenToSpecs(parseHtml(html));
  } finally {
    resolveClone = null;
  }
}
