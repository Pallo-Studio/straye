import { decodeEntities, escapeAttr, escapeText } from "./html";
import { isScriptUrl } from "./url";

// SVG markup goes into the canvas, Inspect, copied code and published sites as markup, so whatever could run in it
// must go before it is drawn. Matching patterns in the source never held: a handler written after a slash
// (<image href="x"/onerror="...">) or a javascript: link spelt with an entity or a tab reads as script to a browser
// and as harmless to a pattern. The markup is read tag by tag instead, the way a browser tokenizes it, and written
// out again from what is allowed: SVG's own drawing elements, attributes that aren't event handlers, links that
// don't run script, every value escaped so the browser reads exactly the value checked.

/** SVG elements that draw, group, define or describe: anything else is left out with its content. */
const ELEMENTS = new Set(
  [
    "svg",
    "g",
    "defs",
    "symbol",
    "use",
    "title",
    "desc",
    "path",
    "rect",
    "circle",
    "ellipse",
    "line",
    "polyline",
    "polygon",
    "text",
    "tspan",
    "textPath",
    "linearGradient",
    "radialGradient",
    "stop",
    "clipPath",
    "mask",
    "pattern",
    "marker",
    "image",
    "a",
    "switch",
    "style",
    "view",
    "filter",
    "feBlend",
    "feColorMatrix",
    "feComponentTransfer",
    "feComposite",
    "feConvolveMatrix",
    "feDiffuseLighting",
    "feDisplacementMap",
    "feDistantLight",
    "feDropShadow",
    "feFlood",
    "feFuncA",
    "feFuncB",
    "feFuncG",
    "feFuncR",
    "feGaussianBlur",
    "feImage",
    "feMerge",
    "feMergeNode",
    "feMorphology",
    "feOffset",
    "fePointLight",
    "feSpecularLighting",
    "feSpotLight",
    "feTile",
    "feTurbulence",
    "animate",
    "animateTransform",
    "animateMotion",
    "mpath",
    "set",
  ].map((name) => name.toLowerCase()),
);

/** Attributes that point somewhere, whose value must not run script. */
const LINKS = new Set(["href", "xlink:href", "src"]);

/** Pictures an <image> or <feImage> may hold inline. */
const RASTER_DATA = /^\s*data:image\/(png|jpe?g|gif|webp|avif)[;,]/i;

type Tag = { name: string; attrs: [string, string | null][]; selfClosing: boolean; end: number };

/** Reads the start tag at `at` (source[at] is "<") as a browser's tokenizer does, slashes between attributes included. */
function readTag(source: string, at: number): Tag {
  let i = at + 1;
  const nameEnd = /[\s/>]/.exec(source.slice(i));
  const name = source.slice(i, nameEnd ? i + nameEnd.index : source.length);
  i += name.length;
  const attrs: [string, string | null][] = [];
  let selfClosing = false;
  while (i < source.length) {
    const char = source[i] as string;
    if (char === ">") return { name, attrs, selfClosing, end: i + 1 };
    if (/\s/.test(char)) {
      i++;
      continue;
    }
    if (char === "/") {
      i++;
      selfClosing = source[i] === ">";
      continue;
    }
    selfClosing = false;
    // An attribute name runs to whitespace, a slash, an equals sign or the end of the tag; its first character may be "=".
    let nameAt = i + 1;
    while (nameAt < source.length && !/[\s/>=]/.test(source[nameAt] as string)) nameAt++;
    const attr = source.slice(i, nameAt);
    i = nameAt;
    while (i < source.length && /\s/.test(source[i] as string)) i++;
    if (source[i] !== "=") {
      attrs.push([attr, null]);
      continue;
    }
    i++;
    while (i < source.length && /\s/.test(source[i] as string)) i++;
    const quote = source[i];
    let value: string;
    if (quote === '"' || quote === "'") {
      const close = source.indexOf(quote, i + 1);
      value = source.slice(i + 1, close === -1 ? source.length : close);
      i = close === -1 ? source.length : close + 1;
    } else {
      let valueEnd = i;
      while (valueEnd < source.length && !/[\s>]/.test(source[valueEnd] as string)) valueEnd++;
      value = source.slice(i, valueEnd);
      i = valueEnd;
    }
    attrs.push([attr, value]);
  }
  return { name, attrs, selfClosing, end: source.length };
}

/** Whether an <animate> or <set> would write a link or an event handler, which is how script gets in after loading. */
function animatesScript(tag: Tag): boolean {
  const target = tag.attrs.find(([name]) => name.toLowerCase() === "attributename")?.[1];
  const attribute = decodeEntities(target ?? "")
    .trim()
    .toLowerCase();
  return LINKS.has(attribute) || attribute.startsWith("on");
}

/** The tag's attributes as they may be written: no event handlers, no links that run script, values escaped. */
function writeAttrs(tag: Tag): string {
  const element = tag.name.toLowerCase();
  let out = "";
  for (const [name, raw] of tag.attrs) {
    const lower = name.toLowerCase();
    if (lower.startsWith("on") || !/^[a-zA-Z_:][\w:.-]*$/.test(name)) continue;
    if (raw === null) {
      out += ` ${name}`;
      continue;
    }
    const value = decodeEntities(raw);
    if (LINKS.has(lower)) {
      const picture = (element === "image" || element === "feimage") && RASTER_DATA.test(value);
      if (!picture && isScriptUrl(value)) continue;
    }
    out += ` ${name}="${escapeAttr(value)}"`;
  }
  return out;
}

/** SVG markup with only what draws: no scripts, event handlers, foreign content or links that run script. */
export function sanitizeSvg(svg: string): string {
  let out = "";
  let i = 0;
  // An element left out takes its content with it: its name and how deep inside it the reader is.
  let skipping: { name: string; depth: number } | null = null;
  const text = (raw: string) => {
    if (!skipping && raw) out += escapeText(decodeEntities(raw));
  };
  while (i < svg.length) {
    const lt = svg.indexOf("<", i);
    if (lt === -1) {
      text(svg.slice(i));
      break;
    }
    text(svg.slice(i, lt));
    if (svg.startsWith("<!--", lt)) {
      const end = svg.indexOf("-->", lt + 4);
      i = end === -1 ? svg.length : end + 3;
      continue;
    }
    if (svg.startsWith("<![CDATA[", lt)) {
      const end = svg.indexOf("]]>", lt + 9);
      if (!skipping) out += escapeText(svg.slice(lt + 9, end === -1 ? svg.length : end));
      i = end === -1 ? svg.length : end + 3;
      continue;
    }
    if (svg[lt + 1] === "!" || svg[lt + 1] === "?") {
      const end = svg.indexOf(">", lt);
      i = end === -1 ? svg.length : end + 1;
      continue;
    }
    if (svg[lt + 1] === "/") {
      const end = svg.indexOf(">", lt);
      const name = svg.slice(lt + 2, end === -1 ? svg.length : end).trim();
      i = end === -1 ? svg.length : end + 1;
      const lower = name.toLowerCase();
      if (skipping) {
        if (lower === skipping.name && --skipping.depth === 0) skipping = null;
      } else if (ELEMENTS.has(lower)) out += `</${name}>`;
      continue;
    }
    if (!/[a-zA-Z]/.test(svg[lt + 1] ?? "")) {
      text("<");
      i = lt + 1;
      continue;
    }
    const tag = readTag(svg, lt);
    i = tag.end;
    const lower = tag.name.toLowerCase();
    if (skipping) {
      if (lower === skipping.name && !tag.selfClosing) skipping.depth++;
      continue;
    }
    if (!ELEMENTS.has(lower) || ((lower === "animate" || lower === "set") && animatesScript(tag))) {
      if (!tag.selfClosing) skipping = { name: lower, depth: 1 };
      continue;
    }
    out += `<${tag.name}${writeAttrs(tag)}${tag.selfClosing ? "/" : ""}>`;
  }
  return out;
}
