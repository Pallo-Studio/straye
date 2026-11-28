import type { CanvasDoc } from "./doc";
import { hasBlocks } from "./rich-text";
import type { NodeData, Styles } from "./types";
import { isScriptUrl } from "./url";

// Semantic HTML for layers. The canvas draws every layer as a box (a div), but the code a design hands off should
// say what each box is: a heading, a link, a list, an image with alt text. Each node may store `semantics` (its tag
// and the attributes that go with it); a node that stores no tag gets one inferred from its name and content, so a
// text layer called "Heading 1" comes out as an <h1> and a frame called "Nav" as a <nav>. The stored tag is the truth
// for code; the canvas keeps drawing divs, so a tag never changes the layout people see.

export const HTML_TAGS = [
  "div",
  "section",
  "header",
  "nav",
  "main",
  "footer",
  "article",
  "aside",
  "address",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "span",
  "strong",
  "em",
  "small",
  "code",
  "blockquote",
  "a",
  "button",
  "label",
  "ul",
  "ol",
  "li",
  "figure",
  "figcaption",
  "img",
  "time",
] as const;
export type HtmlTag = (typeof HTML_TAGS)[number];

/** What a layer is in HTML: its tag and the attributes that matter for search engines and assistive technology. */
export type Semantics = {
  /** Absent: inferred (inferTag), which is div when nothing suggests otherwise. */
  tag?: HtmlTag;
  /** Links: where they go. */
  href?: string;
  /** Links: "_blank" opens a new tab. */
  target?: "_blank" | "_self";
  /** Links: space separated link types ("noopener", "nofollow", "sponsored"). */
  rel?: string;
  /** Images: the text alternative. */
  alt?: string;
  /** Images: purely decorative (alt="", hidden from assistive technology); for SVGs, aria-hidden. */
  decorative?: boolean;
  /** Images: lazy loading defers ones below the fold; eager for the hero. */
  loading?: "lazy" | "eager";
  /** Images: the picture's own size, as width and height attributes, so the page doesn't shift while it loads. */
  width?: number;
  height?: number;
  /** An accessible name where the visible text doesn't give one (icon buttons, landmarks). */
  ariaLabel?: string;
  /** An ARIA role where no element says it. */
  role?: string;
  /** The language of this part of the page, when it differs from the page's. */
  lang?: string;
  /** <time>: the machine readable date ("2026-10-01"). */
  dateTime?: string;
};

export const SEMANTIC_KEYS = [
  "tag",
  "href",
  "target",
  "rel",
  "alt",
  "decorative",
  "loading",
  "width",
  "height",
  "ariaLabel",
  "role",
  "lang",
  "dateTime",
] as const satisfies readonly (keyof Semantics)[];
export type SemanticKey = (typeof SEMANTIC_KEYS)[number];

/** Tags whose content may only be phrasing content (text and inline elements): a div inside one becomes a span. */
const PHRASING_ONLY = new Set<string>([
  "a",
  "button",
  "label",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "span",
  "strong",
  "em",
  "small",
  "code",
  "time",
  "figcaption",
]);

/**
 * What may stand inside a tag that holds only phrasing content. Anything else there (a <p> or a heading in a button)
 * is written as a span. A link is left out of the holders this applies to: its content is whatever its parent allows,
 * so a card's heading may sit in the card's link.
 */
const PHRASING_CONTENT = new Set<string>(["span", "strong", "em", "small", "code", "time", "a", "button", "label"]);

/** Elements that are interactive themselves, which can't hold another interactive element. */
const INTERACTIVE = new Set<string>(["a", "button", "label"]);

/** Tags a text layer can take (it holds only text, so no lists, images or sectioning around children). */
export const TEXT_TAGS: HtmlTag[] = [
  "div",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "span",
  "strong",
  "em",
  "small",
  "code",
  "a",
  "button",
  "label",
  "li",
  "blockquote",
  "figcaption",
  "time",
  "address",
  "section",
  "header",
  "footer",
  "nav",
  "main",
  "article",
  "aside",
];

export const isHtmlTag = (value: unknown): value is HtmlTag =>
  typeof value === "string" && (HTML_TAGS as readonly string[]).includes(value);

export const isHeading = (tag: string | null | undefined): boolean => !!tag && /^h[1-6]$/.test(tag);

/** What a tag is, in a few words, for the inspector. */
export const TAG_LABELS: Record<HtmlTag, string> = {
  div: "Box",
  section: "Section",
  header: "Header",
  nav: "Navigation",
  main: "Main content",
  footer: "Footer",
  article: "Article",
  aside: "Aside",
  address: "Address",
  form: "Form",
  h1: "Heading 1",
  h2: "Heading 2",
  h3: "Heading 3",
  h4: "Heading 4",
  h5: "Heading 5",
  h6: "Heading 6",
  p: "Paragraph",
  span: "Inline",
  strong: "Strong",
  em: "Emphasis",
  small: "Small print",
  code: "Code",
  blockquote: "Quote",
  a: "Link",
  button: "Button",
  label: "Label",
  ul: "List",
  ol: "Numbered list",
  li: "List item",
  figure: "Figure",
  figcaption: "Caption",
  img: "Image",
  time: "Time",
};

/** Kept here rather than imported from html.ts, which imports this module for parsing. */
const escapeAttr = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---- Validation ----

const ROLE = /^[a-z]+( [a-z]+)*$/;
const LANG = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{1,8})*$/;
const REL = /^[a-z-]+( [a-z-]+)*$/;

/** A semantics value as given (by an agent, a paste or the inspector) made safe to store; throws on a bad field. */
export function normalizeSemantics(input: unknown): Semantics {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Semantics must be an object.");
  const out: Semantics = {};
  for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
    if (raw === undefined || raw === null || raw === "") continue;
    if (!(SEMANTIC_KEYS as readonly string[]).includes(key)) throw new Error(`Unknown semantics field: ${key}.`);
    const value = normalizeField(key as SemanticKey, raw);
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

/** One field, checked; undefined when the value means "unset". */
export function normalizeField(key: SemanticKey, raw: unknown): Semantics[SemanticKey] | undefined {
  const text = (max: number) => {
    if (typeof raw !== "string") throw new Error(`${key} must be a string.`);
    const value = raw.replace(/\s+/g, " ").trim();
    if (value.length > max) throw new Error(`${key} is longer than ${max} characters.`);
    return value || undefined;
  };
  switch (key) {
    case "tag": {
      const tag = typeof raw === "string" ? raw.trim().toLowerCase() : raw;
      if (!isHtmlTag(tag)) throw new Error(`Unknown tag: ${String(raw)}. Use one of ${HTML_TAGS.join(", ")}.`);
      return tag;
    }
    case "href": {
      const value = text(2048);
      // A link may point anywhere but at script.
      if (value && isScriptUrl(value)) throw new Error("href can't be a javascript:, vbscript: or data: URL.");
      return value;
    }
    case "target":
      if (raw !== "_blank" && raw !== "_self") throw new Error('target must be "_blank" or "_self".');
      return raw;
    case "rel": {
      const value = text(100)?.toLowerCase();
      if (value && !REL.test(value)) throw new Error('rel is space separated link types, like "noopener nofollow".');
      return value;
    }
    case "alt":
      return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, 1000) : text(1000);
    case "decorative":
      if (typeof raw !== "boolean") throw new Error("decorative must be true or false.");
      return raw || undefined;
    case "loading":
      if (raw !== "lazy" && raw !== "eager") throw new Error('loading must be "lazy" or "eager".');
      return raw;
    case "width":
    case "height": {
      const n = typeof raw === "string" ? Number(raw) : raw;
      if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > 100000)
        throw new Error(`${key} must be a positive number of pixels.`);
      return Math.round(n);
    }
    case "ariaLabel":
      return text(500);
    case "role": {
      const value = text(60)?.toLowerCase();
      if (value && !ROLE.test(value)) throw new Error('role must be ARIA role names, like "region" or "img".');
      return value;
    }
    case "lang": {
      const value = text(35);
      if (value && !LANG.test(value)) throw new Error('lang must be a language tag, like "en" or "pt-BR".');
      return value;
    }
    case "dateTime":
      return text(100);
  }
}

// ---- Inference ----

/** A layer name as words: lower case, single spaced, without trailing copy numbers ("Card title 2"). */
function words(name: string): string {
  return name
    .toLowerCase()
    .replace(/[_\-/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const HEADING_NAMES: [RegExp, HtmlTag][] = [
  [/^(h|heading |headline )([1-6])$/, "h1"],
  [/^(headline|page title|hero title|hero heading|hero headline|display|display heading)$/, "h1"],
  [/^(title|heading|section title|section heading)$/, "h2"],
  [/^(subheading|sub heading|card title|card heading)$/, "h3"],
];

const TEXT_NAMES: [RegExp, HtmlTag][] = [
  [/^(paragraph|body|body text|body copy|copy|description|lead|intro|summary)( \d+)?$/, "p"],
  [/^(quote|blockquote|pull quote)$/, "blockquote"],
  [/^(caption|figure caption|figcaption)$/, "figcaption"],
];

const FRAME_NAMES: [RegExp, HtmlTag][] = [
  [/^(nav|navigation|navbar|nav bar|menu|main nav|main navigation|primary navigation|site navigation)$/, "nav"],
  [/^(header|site header|page header|top bar|topbar|masthead)$/, "header"],
  [/^(footer|site footer|page footer)$/, "footer"],
  [/^(main|main content)$/, "main"],
  [/^(aside|sidebar|side bar)$/, "aside"],
  [/^(article|post|blog post)$/, "article"],
  [/^(section|.+ section)$/, "section"],
  [/^(list|.+ list|links)$/, "ul"],
  [/^(numbered list|ordered list|steps)$/, "ol"],
  [/^(list item|.+ list item)$/, "li"],
  [/^(figure)$/, "figure"],
  [/^(form|.+ form)$/, "form"],
  [/^(quote|blockquote|pull quote)$/, "blockquote"],
];

/** Interactive names, for text and frames alike. */
const ACTION_NAMES: [RegExp, HtmlTag][] = [
  [/^(link|.+ link)$/, "a"],
  [/^(button|cta|.+ button|.+ cta)$/, "button"],
];

/** The one picture a frame shows, when it is an image fill and nothing else: its URL, size and position. */
export function imageFill(node: NodeData): { src: string; fit: string; position: string } | null {
  if (node.type !== "frame" && node.type !== "rectangle") return null;
  const value = (node.styles.backgroundImage ?? "").trim();
  const match = /^url\(\s*(["']?)([^"')]+)\1\s*\)$/.exec(value);
  if (!match?.[2]) return null;
  const size = (node.styles.backgroundSize ?? "cover").trim();
  const fit = size === "contain" ? "contain" : size === "100% 100%" ? "fill" : "cover";
  return { src: match[2], fit, position: (node.styles.backgroundPosition ?? "center").trim() };
}

function headingFromName(name: string): HtmlTag | null {
  const n = words(name);
  const level = /^(?:h|heading |headline )([1-6])$/.exec(n);
  if (level) return `h${level[1]}` as HtmlTag;
  for (const [pattern, tag] of HEADING_NAMES) if (pattern.test(n)) return tag;
  return null;
}

/**
 * The tag a layer gets when it stores none, from its name, its content and where it sits. `parentTag` is its
 * parent's tag in code, and `inInteractive` whether an ancestor is a link or a button (which can't nest).
 */
export function inferTag(
  node: NodeData,
  context: { parentTag: string | null; hasChildren: boolean; inInteractive: boolean },
): HtmlTag | null {
  if (node.type === "svg" || node.parentId === null) return null;
  const n = words(node.name);
  if (context.parentTag === "ul" || context.parentTag === "ol") return "li";
  if (!context.inInteractive) for (const [pattern, tag] of ACTION_NAMES) if (pattern.test(n)) return tag;
  if (node.type === "text") {
    const heading = headingFromName(node.name);
    if (heading) return heading;
    for (const [pattern, tag] of TEXT_NAMES) {
      if (!pattern.test(n)) continue;
      if (tag === "figcaption" && context.parentTag !== "figure") return "p";
      return tag;
    }
    return null;
  }
  if (!context.hasChildren && imageFill(node)) return "img";
  for (const [pattern, tag] of FRAME_NAMES) {
    if (!pattern.test(n)) continue;
    if (tag === "li" && context.parentTag !== "ul" && context.parentTag !== "ol") continue;
    return tag;
  }
  return null;
}

// ---- A layer in code ----

export type CodeElement = {
  /** The tag the code writes, after validity fixes (a div inside a button is a span). */
  tag: string;
  /** Whether it was stored (false: inferred or the default). */
  stored: boolean;
  /** Attribute name and value pairs, in HTML spelling ("aria-label"), values as strings. */
  attrs: [string, string][];
  /** For <img>: the picture its fill shows. */
  image?: { src: string; fit: string; position: string };
  /** A div made a span inside phrasing content: it needs display: block to keep its layout. */
  inlineBlock?: boolean;
};

/** HTML attribute spelling to JSX's. */
const JSX_NAMES: Record<string, string> = { datetime: "dateTime" };

/** What an HTML writer asks of each layer: SemanticCode, or PrototypeCode in "html" for a page with its links. */
export type ElementCode = Pick<SemanticCode, "styles" | "decorate" | "allowsInlineLinks"> & LinkPaths;

/** Where links to a frame go, when the writer knows better than the frame's own page path (a site's plan). */
export type LinkPaths = { pathOf?: (frame: NodeData) => string | null };

/**
 * Works out each layer's element for the code generators, top down with a cache, and rewrites what they write.
 * Generators build `<div ...>` elements as before; `styles` adjusts a layer's style map before it is written (an
 * image's fill becomes object-fit) and `decorate` renames the element and adds its attributes.
 */
/** What working out layers' elements reads: a doc, or the editor's cache of one (which reads no Yjs maps). */
export type SemanticSource = Pick<CanvasDoc, "node" | "childIds">;

export class SemanticCode {
  private cache = new Map<string, CodeElement>();

  constructor(
    readonly doc: SemanticSource,
    private readonly format: "html" | "jsx",
    /** Reads this layer as if it stored no tag: what Auto would give it (the inspector's tag menu). */
    private readonly autoFor: string | null = null,
  ) {}

  /** The element a layer is in code. */
  element(id: string): CodeElement {
    const cached = this.cache.get(id);
    if (cached) return cached;
    const node = this.doc.node(id);
    const out = node ? this.work(node) : { tag: "div", stored: false, attrs: [] };
    this.cache.set(id, out);
    return out;
  }

  private work(node: NodeData): CodeElement {
    const parent = node.parentId ? this.element(node.parentId) : null;
    let inPhrasing = false;
    let inStrictPhrasing = false;
    let inInteractive = false;
    for (let at = node.parentId; at; at = this.doc.node(at)?.parentId ?? null) {
      const tag = this.element(at).tag;
      if (PHRASING_ONLY.has(tag)) inPhrasing = true;
      if (PHRASING_ONLY.has(tag) && tag !== "a") inStrictPhrasing = true;
      if (INTERACTIVE.has(tag)) inInteractive = true;
    }
    const { tag: storedTag, ...rest } = node.semantics ?? {};
    const sem: Semantics = node.id === this.autoFor ? rest : { ...rest, tag: storedTag };
    const hasChildren = this.doc.childIds(node.id).length > 0;
    // A component set only holds its variants on the canvas, and its name ("Button") is what each variant
    // ("State=Hover") is in code: the set takes no tag from it, and its variants infer theirs from it.
    const set = node.component && node.parentId ? this.doc.node(node.parentId) : null;
    const named = set?.componentSet ? { ...node, name: set.name } : node;
    let tag: string =
      sem.tag ??
      (node.componentSet ? null : inferTag(named, { parentTag: parent?.tag ?? null, hasChildren, inInteractive })) ??
      "div";
    const stored = !!sem.tag;
    const attrs: [string, string][] = [];
    const out: CodeElement = { tag, stored, attrs };
    if (node.type === "svg") {
      // An SVG is its own element: it only takes accessibility attributes.
      out.tag = "svg";
      if (sem.decorative) attrs.push(["aria-hidden", "true"]);
      else if (sem.ariaLabel) attrs.push(["role", sem.role ?? "img"], ["aria-label", sem.ariaLabel]);
      return out;
    }
    if (tag === "img") {
      const image = imageFill(node);
      if (image && !hasChildren) {
        out.image = image;
        attrs.push(["src", image.src]);
        if (sem.decorative) attrs.push(["alt", ""]);
        else if (sem.alt !== undefined) attrs.push(["alt", sem.alt]);
        if (sem.width) attrs.push(["width", String(sem.width)]);
        if (sem.height) attrs.push(["height", String(sem.height)]);
        if (sem.loading) attrs.push(["loading", sem.loading]);
      } else {
        // An image tag can't hold children or draw several fills: the box stays a div that says it is an image.
        tag = "div";
        out.tag = tag;
        if (sem.decorative) attrs.push(["aria-hidden", "true"]);
        else attrs.push(["role", "img"], ...(sem.alt ? ([["aria-label", sem.alt]] as [string, string][]) : []));
      }
    } else if ((tag === "div" && inPhrasing) || (inStrictPhrasing && !PHRASING_CONTENT.has(tag))) {
      out.tag = "span";
      out.inlineBlock = true;
    } else if (node.type === "text" && hasBlocks(node.runs) && PHRASING_ONLY.has(tag)) {
      // Text holding lists writes paragraphs and lists (rich-text-code.ts), which a <p> or a heading can't hold.
      tag = "div";
      out.tag = tag;
    }
    if (out.tag === "a") {
      if (sem.href) attrs.push(["href", sem.href]);
      if (sem.target) attrs.push(["target", sem.target]);
      const rel = sem.rel ?? (sem.target === "_blank" ? "noopener noreferrer" : undefined);
      if (rel) attrs.push(["rel", rel]);
    }
    if (out.tag === "button") attrs.push(["type", "button"]);
    if (out.tag === "time" && sem.dateTime) attrs.push(["datetime", sem.dateTime]);
    if (sem.role && !attrs.some(([name]) => name === "role")) attrs.push(["role", sem.role]);
    if (sem.ariaLabel && out.tag !== "img" && !attrs.some(([name]) => name === "aria-label"))
      attrs.push(["aria-label", sem.ariaLabel]);
    if (sem.lang) attrs.push(["lang", sem.lang]);
    return out;
  }

  /**
   * Whether a text layer's inline links (rich-text.ts) can be <a> elements: not when the layer or anything around it
   * is a link or a button, since a link inside one is invalid HTML and breaks clicks.
   */
  allowsInlineLinks(id: string): boolean {
    for (let at: string | null = id; at; at = this.doc.node(at)?.parentId ?? null)
      if (INTERACTIVE.has(this.element(at).tag)) return false;
    return true;
  }

  /** A layer's styles as its element needs them: an image's fill becomes the picture's fit. */
  styles(node: NodeData, styles: Styles): Styles {
    const element = this.element(node.id);
    if (element.image) {
      const out = { ...styles };
      for (const prop of ["backgroundImage", "backgroundSize", "backgroundPosition", "backgroundRepeat"])
        delete out[prop];
      if (element.image.fit !== "fill") out.objectFit = element.image.fit;
      if (!/^(center|50% 50%|center center)$/.test(element.image.position)) out.objectPosition = element.image.position;
      return out;
    }
    if (element.inlineBlock && !styles.display) return { ...styles, display: "block" };
    return styles;
  }

  /** The attributes as code writes them: HTML attributes, or JSX props. */
  attrText(id: string): string {
    return this.element(id)
      .attrs.map(([name, value]) => {
        if (this.format === "html") return `${name}="${escapeAttr(value)}"`;
        const prop = JSX_NAMES[name] ?? name;
        if ((name === "width" || name === "height") && /^\d+$/.test(value)) return `${prop}={${value}}`;
        return `${prop}=${JSON.stringify(value)}`;
      })
      .join(" ");
  }

  /**
   * Rewrites a generated element for its layer: `<div ...>...</div>` becomes the layer's tag with its attributes
   * (an <img> loses its children and closes itself), and an SVG's root gets its accessibility attributes.
   */
  decorate(element: string, node: NodeData): string {
    const info = this.element(node.id);
    const attrs = this.attrText(node.id);
    const match = /^(\s*)<([A-Za-z][\w.]*)/.exec(element);
    if (!match) return element;
    const [, indent, from] = match as unknown as [string, string, string];
    const add = attrs ? ` ${attrs}` : "";
    if (from !== "div") {
      // An SVG (or a component usage): only attributes, on its first tag.
      return attrs && from === "svg" ? element.replace(/^(\s*)<svg\b/, `$1<svg${add}`) : element;
    }
    if (info.tag === "img") {
      const open = element.slice(match[0].length);
      const head = /^[^>]*?(?=\s*\/?>)/.exec(open)?.[0] ?? "";
      return this.format === "jsx" ? `${indent}<img${add}${head} />` : `${indent}<img${add}${head}>`;
    }
    if (info.tag === "div" && !attrs) return element;
    let out = element.replace(/^(\s*)<div\b/, `$1<${info.tag}${add}`);
    if (!/\/>\s*$/.test(out)) out = out.replace(/<\/div>(\s*)$/, `</${info.tag}>$1`);
    return out;
  }
}

/** One layer's tag in code (stored, else inferred), for the inspector and the audit. */
export function codeTag(doc: CanvasDoc, id: string, code = new SemanticCode(doc, "html")): string {
  return code.element(id).tag;
}
