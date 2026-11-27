import { camelToKebab } from "./css";
import { escapeAttr, escapeText } from "./html";
import {
  hasBlocks,
  listMarkers,
  type RunStyles,
  type TextLine,
  type TextLink,
  type TextRun,
  textLines,
} from "./rich-text";
import type { Styles } from "./types";

// Formatted text (rich-text.ts) as markup: spans for runs with styles of their own and inline <a> for links, in
// HTML, JSX with inline styles and JSX with Tailwind classes. Unformatted runs stay bare text. A link's own colour
// and underline are written out (inherit and none when the run sets neither), because a browser draws an <a> blue
// and underlined by default and the canvas draws it as the run says.
// Text holding lists writes its paragraphs as blocks: <p> for a plain one, nested <ul> and <ol> of <li> for list
// items, margins and the browser's list padding said outright so the code matches the canvas (LIST_INDENT).

/** How code writes a link: its attributes, or null where a link can't go (inside a link or a button). */
export type LinkWriter = (link: TextLink) => { href: string; target?: string; rel?: string } | null;

/** How far a list level indents, and the box its marker sits in, on the canvas and in code. */
export const LIST_INDENT = "1.5em";

/** A link run's styles as code needs them: colour and decoration said, so the browser's defaults don't show. */
export function linkStyles(styles: RunStyles | undefined): Styles {
  const out: Styles = { ...(styles ?? {}) };
  out.color ??= "inherit";
  out.textDecorationLine ??= "none";
  return out;
}

const inline = (styles: Styles) =>
  Object.entries(styles)
    .map(([prop, value]) => `${camelToKebab(prop)}: ${value}`)
    .join("; ");

function linkAttrs(link: TextLink, writer: LinkWriter | null): { href: string; target?: string; rel?: string } | null {
  if (!writer) return null;
  return writer(link);
}

// ---- Blocks ----

type ListItem = { runs: TextRun[]; children: ListBlock[] };
/** `levels`: how many levels deeper than the list (or text) around it, which a list that skips one is. */
type ListBlock = { kind: "list"; tag: "ul" | "ol"; depth: number; levels: number; items: ListItem[] };
type Block = { kind: "p"; runs: TextRun[] } | ListBlock;

const tagOf = (line: TextLine) => (line.block?.list === "ordered" ? "ol" : "ul");

/**
 * One list from line `i` at `depth`, inside a list at `parent` (-1 for none): its items, deeper items nested in the
 * item before them.
 */
function readList(lines: TextLine[], start: number, depth: number, parent: number): [ListBlock, number] {
  const first = lines[start] as TextLine;
  const list: ListBlock = { kind: "list", tag: tagOf(first), depth, levels: depth - parent, items: [] };
  let i = start;
  while (i < lines.length) {
    const line = lines[i] as TextLine;
    const block = line.block;
    if (!block) break;
    const indent = block.indent ?? 0;
    if (indent < depth) break;
    if (indent > depth) {
      const [child, next] = readList(lines, i, indent, depth);
      let last = list.items[list.items.length - 1];
      if (!last) {
        last = { runs: [], children: [] };
        list.items.push(last);
      }
      last.children.push(child);
      i = next;
      continue;
    }
    if (tagOf(line) !== list.tag && list.items.length) break;
    list.items.push({ runs: line.runs, children: [] });
    i++;
  }
  return [list, i];
}

/** Paragraphs as blocks: plain paragraphs, and lists with their nesting. */
function blocks(runs: TextRun[]): Block[] {
  const lines = textLines(runs);
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] as TextLine;
    if (!line.block) {
      out.push({ kind: "p", runs: line.runs });
      i++;
      continue;
    }
    const [list, next] = readList(lines, i, line.block.indent ?? 0, -1);
    out.push(list);
    i = next;
  }
  return out;
}

const LIST_STYLES = ["disc", "circle", "square"];

/**
 * A list element's styles: no margin, the indent the canvas draws (one step per level, so a list that starts deeper
 * or skips a level indents as far as the canvas does), the marker the canvas draws at its depth.
 */
function listStyles(list: ListBlock): Styles {
  return {
    margin: "0",
    paddingLeft: list.levels > 1 ? `calc(${LIST_INDENT} * ${list.levels})` : LIST_INDENT,
    listStyleType: list.tag === "ol" ? "decimal" : (LIST_STYLES[list.depth % LIST_STYLES.length] as string),
  };
}

const PARAGRAPH_STYLES: Styles = { margin: "0" };

// ---- HTML ----

/** Lines of runs: code writes a break between lines, so each line's pieces are written on their own. */
function lines(runs: TextRun[]): TextRun[][] {
  const out: TextRun[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split("\n");
    parts.forEach((part, i) => {
      if (i > 0) out.push([]);
      if (part) (out[out.length - 1] as TextRun[]).push({ ...run, text: part });
    });
  }
  return out;
}

function inlineHtml(runs: TextRun[], links: LinkWriter | null): string {
  return runs
    .map((run) => {
      const text = escapeText(run.text);
      const attrs = run.link ? linkAttrs(run.link, links) : null;
      if (attrs && run.link) {
        const parts = [`href="${escapeAttr(attrs.href)}"`];
        if (attrs.target) parts.push(`target="${escapeAttr(attrs.target)}"`);
        if (attrs.rel) parts.push(`rel="${escapeAttr(attrs.rel)}"`);
        if (run.link.nodeId) parts.push(`data-link-node="${escapeAttr(run.link.nodeId)}"`);
        parts.push(`style="${escapeAttr(inline(linkStyles(run.styles)))}"`);
        return `<a ${parts.join(" ")}>${text}</a>`;
      }
      const styles = (run.styles ?? {}) as Styles;
      return Object.keys(styles).length ? `<span style="${escapeAttr(inline(styles))}">${text}</span>` : text;
    })
    .join("");
}

/** A paragraph's runs as HTML, a soft break inside it as a <br>. */
const paragraphHtml = (runs: TextRun[], links: LinkWriter | null) =>
  lines(runs)
    .map((line) => inlineHtml(line, links))
    .join("<br>");

function blocksHtml(list: Block[], links: LinkWriter | null): string {
  return list
    .map((block) => {
      if (block.kind === "p")
        return `<p style="${inline(PARAGRAPH_STYLES)}">${paragraphHtml(block.runs, links) || "<br>"}</p>`;
      const items = block.items
        .map((item) => `<li>${paragraphHtml(item.runs, links)}${blocksHtml(item.children, links)}</li>`)
        .join("");
      return `<${block.tag} style="${escapeAttr(inline(listStyles(block)))}">${items}</${block.tag}>`;
    })
    .join("");
}

/**
 * Runs as HTML: spans and links, <br> between lines, or paragraphs and lists when the text holds lists. `links`
 * writes each link's attributes (null: no links).
 */
export function runsHtml(runs: TextRun[], links: LinkWriter | null): string {
  if (hasBlocks(runs)) return blocksHtml(blocks(runs), links);
  return lines(runs)
    .map((line) => inlineHtml(line, links))
    .join("<br>");
}

/**
 * Runs as the canvas draws them (the render page, thumbnails, exports): a span per formatted run, links included,
 * since nothing on a drawing should navigate. `fallback` adds families after a run's own, as for the layer. Text
 * holding lists draws a box per paragraph with its marker as real text (canvasLines), so exporters see it.
 */
export function runsCanvasHtml(runs: TextRun[], fallback: (family: string) => string = (family) => family): string {
  const spans = (list: TextRun[]) =>
    list
      .map((run) => {
        const text = escapeText(run.text);
        const styles: Styles = { ...(run.styles ?? {}) };
        if (styles.fontFamily) styles.fontFamily = fallback(styles.fontFamily);
        if (!Object.keys(styles).length && !run.link) return text;
        const link = run.link ? ` data-link="${escapeAttr(JSON.stringify(run.link))}"` : "";
        return `<span data-run${link} style="${escapeAttr(inline(styles))}">${text}</span>`;
      })
      .join("");
  if (!hasBlocks(runs)) return spans(runs);
  return canvasLines(runs)
    .map(
      ({ line, marker, style, markerStyle, contentStyle }) =>
        `<div data-line style="${escapeAttr(inline(style))}">${
          marker !== null
            ? `<span data-marker style="${escapeAttr(inline(markerStyle))}">${escapeText(marker)}</span>`
            : ""
        }<div data-content style="${escapeAttr(inline(contentStyle))}">${spans(line.runs) || "​"}${
          // A soft break ending the paragraph: its empty last line shows.
          line.runs[line.runs.length - 1]?.text.endsWith("\n") ? "​" : ""
        }</div></div>`,
    )
    .join("");
}

/**
 * How the canvas lays a text with lists out, shared by the render page and the editor: a row per paragraph,
 * indented by its depth, its marker in a box of its own (right aligned, like a browser's) and its words beside it.
 */
export function canvasLines(runs: TextRun[]): {
  line: TextLine;
  marker: string | null;
  style: Styles;
  markerStyle: Styles;
  contentStyle: Styles;
}[] {
  const all = textLines(runs);
  const markers = listMarkers(all);
  return all.map((line, i) => {
    const marker = markers[i] ?? null;
    const depth = line.block ? (line.block.indent ?? 0) : 0;
    const style: Styles = { display: "flex", alignItems: "baseline" };
    if (line.block) style.paddingLeft = `calc(${LIST_INDENT} * ${depth})`;
    return {
      line,
      marker,
      style,
      markerStyle: {
        flex: `0 0 ${LIST_INDENT}`,
        boxSizing: "border-box",
        paddingRight: "0.45em",
        textAlign: "right",
        userSelect: "none",
        whiteSpace: "nowrap",
      },
      contentStyle: { flex: "1 1 auto", minWidth: "0" },
    };
  });
}

// ---- JSX ----

/** A string as a JSX child: bare when it can be, else an expression. */
export function jsxText(text: string): string {
  if (!/[{}<>"'`\\]/.test(text) && text.trim() === text && text !== "") return text;
  return `{${JSON.stringify(text)}}`;
}

function inlineJsx(runs: TextRun[], links: LinkWriter | null, attrs: (styles: Styles) => string): string {
  return runs
    .map((run) => {
      const text = jsxText(run.text);
      const link = run.link ? linkAttrs(run.link, links) : null;
      if (link) {
        const parts = [`href=${JSON.stringify(link.href)}`];
        if (link.target) parts.push(`target=${JSON.stringify(link.target)}`);
        if (link.rel) parts.push(`rel=${JSON.stringify(link.rel)}`);
        return `<a ${parts.join(" ")}${attrs(linkStyles(run.styles))}>${text}</a>`;
      }
      const styles = (run.styles ?? {}) as Styles;
      return Object.keys(styles).length ? `<span${attrs(styles)}>${text}</span>` : text;
    })
    .join("");
}

/** A paragraph's runs as JSX, a soft break inside it as a <br />. */
const paragraphJsx = (runs: TextRun[], links: LinkWriter | null, attrs: (styles: Styles) => string) =>
  lines(runs)
    .map((line) => inlineJsx(line, links, attrs))
    .join("<br />");

function blocksJsx(list: Block[], links: LinkWriter | null, attrs: (styles: Styles) => string): string {
  return list
    .map((block) => {
      if (block.kind === "p")
        return `<p${attrs(PARAGRAPH_STYLES)}>${paragraphJsx(block.runs, links, attrs) || "<br />"}</p>`;
      const items = block.items
        .map((item) => `<li>${paragraphJsx(item.runs, links, attrs)}${blocksJsx(item.children, links, attrs)}</li>`)
        .join("");
      return `<${block.tag}${attrs(listStyles(block))}>${items}</${block.tag}>`;
    })
    .join("");
}

/**
 * Runs as JSX children. `attrs` writes a run's styles as JSX attributes (inline style, or Tailwind classes);
 * `links` writes each link (null: no links here). Text holding lists writes paragraphs and lists.
 */
export function runsJsx(runs: TextRun[], links: LinkWriter | null, attrs: (styles: Styles) => string): string {
  if (hasBlocks(runs)) return blocksJsx(blocks(runs), links, attrs);
  return lines(runs)
    .map((line) => inlineJsx(line, links, attrs))
    .join("<br />");
}
