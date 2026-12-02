import { AnimationCode, type AnimationOutput } from "./animation-code";
import { type BreakpointFrame, breakpointFrames, rangeLabel } from "./breakpoints";
import { PATH_SEP } from "./components";
import { camelToKebab } from "./css";
import type { CanvasDoc } from "./doc";
import { type EmbedKind, embedHelpers, embedHtmlLayer, embedHtmlScripts, embedImports } from "./embed";
import { effectiveStyles, shaderElementJsx, styleObject, svgNodeJsx } from "./export";
import { mediaStack } from "./fills";
import { escapeAttr, escapeStyleText } from "./html";
import { type IconRef, iconImports, iconJsx, unmodifiedIcon } from "./icon";
import { PrototypeCode, textLinkWriter, withPrototypeHeader } from "./prototype-code";
import { fillImageUrl, resolveTokenRefs, SHADER_LAYER_STYLE } from "./render";
import { nodeRuns, type TextRun } from "./rich-text";
import { runsHtml, runsJsx } from "./rich-text-code";
import { type ElementCode, SemanticCode } from "./semantics";
import { shaderDraw, shaderImports } from "./shader";
import { stylesToTailwind, svgNodeTailwindJsx } from "./tailwind";
import type { NodeData, Styles } from "./types";
import { type VideoFill, videoLayerStyle } from "./video";

// Copy as code for a responsive design: one component for the base and all its breakpoints. Each layer's styles
// in each frame are compared with the frame it inherits from, and only what changed goes into that frame's media
// query (or Tailwind's max-* and min-* variants). Frames cascade the way the canvas resolves them (breakpoints.ts),
// so the code draws each frame's layout at its widths. Text that differs per breakpoint can't change through
// CSS, so each wording is its own element, shown only where it applies. The rest is what plain copy writes: shader
// and video fills, library icons as their components, and in React the prototype's links, hover states and sticky
// layers (prototype-code.ts), which breakpoints share with their base.

export type ResponsiveFormat = "html" | "react" | "tailwind";

/** A layer as code sees it: its node in each frame of the design, by frame id. */
export type Layer = {
  key: string;
  base: NodeData;
  byFrame: Map<string, NodeData>;
  /** The styles it renders with in each frame. */
  styles: Map<string, Styles>;
  /** Set on one wording of a text layer whose words change between frames. */
  text?: string;
  /** This wording's formatted runs (rich-text.ts), with `text`. */
  runs?: TextRun[];
  className: string;
  children: Layer[];
};

/** Values a property returns to when a breakpoint takes it off (display comes back as a block, like a div). */
const RESET: Record<string, string> = { display: "block" };

/** The frame of a responsive design that a selection is, or null when it isn't exactly one such frame. */
export function responsiveFrame(doc: CanvasDoc, ids: string[]): string | null {
  const roots = doc.roots(ids);
  const only = roots[0];
  if (roots.length !== 1 || !only) return null;
  const node = doc.rawNode(only);
  if (!node || node.parentId !== null || node.type !== "frame") return null;
  return breakpointFrames(doc, only).length > 1 ? only : null;
}

/**
 * The order rules apply in: the base, then the narrower frames widest first (max-width queries), then the wider
 * ones narrowest first (min-width queries). Each frame's styles are compared with the one before it in its run.
 */
function cascade(frames: BreakpointFrame[]): { frame: BreakpointFrame; parent: BreakpointFrame }[] {
  const base = frames.find((frame) => frame.base) as BreakpointFrame;
  const narrower = frames.filter((frame) => frame.from < base.from).sort((a, b) => b.from - a.from);
  const wider = frames.filter((frame) => frame.from > base.from).sort((a, b) => a.from - b.from);
  const out: { frame: BreakpointFrame; parent: BreakpointFrame }[] = [];
  for (const run of [narrower, wider])
    run.forEach((frame, i) => {
      out.push({ frame, parent: run[i - 1] ?? base });
    });
  return out;
}

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "") || "layer";

const pascal = (name: string) =>
  name
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("")
    .replace(/^(\d)/, "Page$1") || "Page";

function codeStyles(doc: CanvasDoc, node: NodeData, root: boolean): Styles {
  const styles = effectiveStyles(doc, node, { topLevel: "export", code: true });
  // The page fills the screen: each frame's width is only the width it was designed at.
  if (root) delete styles.width;
  return styles;
}

/** What changed from `parent` to `child`: new and changed values, and taken-off properties reset. */
export function styleDiff(parent: Styles, child: Styles): Styles {
  const out: Styles = {};
  for (const [prop, value] of Object.entries(child)) if (parent[prop] !== value) out[prop] = value;
  for (const prop of Object.keys(parent)) if (!(prop in child)) out[prop] = RESET[prop] ?? "revert";
  return out;
}

export class Builder {
  private names = new Set<string>();
  readonly frames: BreakpointFrame[];
  readonly order: { frame: BreakpointFrame; parent: BreakpointFrame }[];
  readonly base: BreakpointFrame;

  constructor(
    private doc: CanvasDoc,
    frameId: string,
    /** Each layer's styles as its element needs them: the prototype's and the HTML's (an image's fit, sticky layers). */
    private restyle: (node: NodeData, styles: Styles) => Styles = (_node, styles) => styles,
  ) {
    this.frames = breakpointFrames(doc, frameId);
    this.base = this.frames.find((frame) => frame.base) as BreakpointFrame;
    this.order = cascade(this.frames);
  }

  private unique(name: string): string {
    let out = name;
    for (let n = 2; this.names.has(out); n++) out = `${name}-${n}`;
    this.names.add(out);
    return out;
  }

  private idIn(frame: BreakpointFrame, key: string): string {
    if (!key) return frame.id;
    return frame.base ? key : `${frame.id}${PATH_SEP}${key}`;
  }

  /** The layer under `key` ("" for the page) and everything under it, in every frame. */
  layers(key: string, prefix: string | null): Layer[] {
    const base = this.doc.node(this.idIn(this.base, key));
    if (!base) return [];
    const root = key === "";
    const byFrame = new Map<string, NodeData>();
    const styles = new Map<string, Styles>();
    for (const frame of this.frames) {
      const node = this.doc.node(this.idIn(frame, key)) ?? base;
      byFrame.set(frame.id, node);
      const own = codeStyles(this.doc, node, root);
      styles.set(frame.id, this.restyle(node, own));
    }
    const own = slug(base.name);
    const className = this.unique(prefix === null ? own : `${prefix}-${own}`);
    const page = prefix ?? own;
    const children = base.type === "frame" ? this.doc.childIds(base.id).flatMap((id) => this.layers(id, page)) : [];
    const layer: Layer = { key, base, byFrame, styles, className, children };
    // A wording is its words and their formatting (rich-text.ts).
    const wording = (node: NodeData | undefined) => JSON.stringify(node ? nodeRuns(node) : []);
    const texts = [...new Set([...byFrame.values()].map(wording))];
    if (base.type !== "text" || texts.length < 2) return [layer];
    // One element per wording, hidden in the frames that say something else.
    return texts.map((key, i) => {
      const variant = new Map<string, Styles>();
      for (const frame of this.frames) {
        const own = { ...(styles.get(frame.id) as Styles) };
        if (wording(byFrame.get(frame.id)) !== key) own.display = "none";
        variant.set(frame.id, own);
      }
      const runs = JSON.parse(key) as TextRun[];
      const text = runs.map((run) => run.text).join("");
      return {
        ...layer,
        text,
        runs,
        styles: variant,
        className: i === 0 ? className : this.unique(`${className}-${i + 1}`),
      };
    });
  }

  /** Per frame in cascade order, the styles that change there. */
  diffs(layer: Layer): { frame: BreakpointFrame; styles: Styles }[] {
    return this.order
      .map(({ frame, parent }) => ({
        frame,
        styles: styleDiff(layer.styles.get(parent.id) as Styles, layer.styles.get(frame.id) as Styles),
      }))
      .filter((entry) => Object.keys(entry.styles).length > 0);
  }
}

export function walk(layers: Layer[], visit: (layer: Layer) => void) {
  for (const layer of layers) {
    visit(layer);
    walk(layer.children, visit);
  }
}

const indent = (depth: number) => "  ".repeat(depth);
const declarations = (styles: Styles, depth: number) =>
  Object.entries(styles)
    .map(([prop, value]) => `${indent(depth)}${camelToKebab(prop)}: ${value};`)
    .join("\n");

/** The stylesheet: every layer's styles in the base, then each frame's changes in its media query. */
export function stylesheet(builder: Builder, layers: Layer[]): string {
  const rules: string[] = [];
  walk(layers, (layer) => {
    const styles = layer.styles.get(builder.base.id) as Styles;
    if (Object.keys(styles).length) rules.push(`.${layer.className} {\n${declarations(styles, 1)}\n}`);
  });
  for (const { frame } of builder.order) {
    const inside: string[] = [];
    walk(layers, (layer) => {
      const change = builder.diffs(layer).find((entry) => entry.frame.id === frame.id);
      if (change) inside.push(`  .${layer.className} {\n${declarations(change.styles, 2)}\n  }`);
    });
    if (inside.length)
      rules.push(
        `/* ${frame.name}, ${rangeLabel(frame).toLowerCase()} */\n@media ${frame.media} {\n${inside.join("\n")}\n}`,
      );
  }
  return rules.join("\n\n");
}

/** A layer's words as runs: its wording's, else its base's. */
export function layerRuns(layer: Layer): TextRun[] {
  return layer.runs ?? nodeRuns(layer.base);
}

/** A video fill as an HTML <video> behind the layer's content (HTML has no shaders: those need React). */
function videoHtml(fill: VideoFill, depth: number): string {
  const attrs = [`src="${escapeAttr(fill.src)}"`];
  if (fill.poster) attrs.push(`poster="${escapeAttr(fill.poster)}"`);
  if (fill.autoplay) attrs.push("autoplay");
  if (fill.loop) attrs.push("loop");
  if (fill.muted) attrs.push("muted");
  attrs.push("playsinline");
  const style = Object.entries(videoLayerStyle(fill))
    .map(([prop, value]) => `${camelToKebab(prop)}: ${value}`)
    .join("; ");
  return `${indent(depth)}<video ${attrs.join(" ")} style="${escapeAttr(style)}"></video>`;
}

/**
 * The shader fills a page's HTML draws (seo-code.ts): each a canvas naming its fragment shader by key, since one
 * shader's source would otherwise repeat in every canvas that uses it. The page's script draws them.
 */
export class HtmlShaders {
  private keys = new Map<string, string>();

  constructor(
    private readonly tokens: Record<string, string>,
    /** Name each canvas's layer (data-straye-node), for the still frame a published site puts under it. */
    private readonly options: { nodeIds?: boolean } = {},
  ) {}

  canvas(node: NodeData, depth: number): string {
    if (!node.shader || node.type === "text") return "";
    const draw = shaderDraw(node.shader, (css) => resolveTokenRefs(css, this.tokens), fillImageUrl(node.styles));
    if (!draw) return "";
    let key = this.keys.get(draw.fragment);
    if (!key) {
      key = `f${this.keys.size + 1}`;
      this.keys.set(draw.fragment, key);
    }
    const style = Object.entries(SHADER_LAYER_STYLE)
      .map(([prop, value]) => `${camelToKebab(prop)}: ${value}`)
      .join("; ");
    const data = escapeAttr(JSON.stringify({ ...draw, fragment: key }));
    const named = this.options.nodeIds ? ` data-straye-node="${escapeAttr(node.id)}"` : "";
    return `${indent(depth)}<canvas aria-hidden="true"${named} data-straye-shader="${data}" style="${escapeAttr(style)}"></canvas>`;
  }

  /** The fragment shaders the canvases name, by key; empty when the page has no shader fills. */
  fragments(): Record<string, string> {
    return Object.fromEntries(Array.from(this.keys, ([fragment, key]) => [key, fragment]));
  }

  /** Whether any canvas was written. */
  get size(): number {
    return this.keys.size;
  }
}

/**
 * A layer's shader and video fills bottom first, each with the fills stacked over it (fills.ts), then its embed's
 * layer with its settings (Rive's canvas, which riveHtmlScript plays, or a <spline-viewer>).
 */
function mediaHtml(node: NodeData, depth: number, shaders: HtmlShaders | null): string[] {
  const embed =
    node.embed && node.type !== "text"
      ? [
          `${indent(depth)}${embedHtmlLayer(node.embed).replace(/^<([\w-]+) /, `<$1 data-${node.embed.kind}="${escapeAttr(JSON.stringify(node.embed))}" `)}`,
        ]
      : [];
  return [...mediaFills(node, depth, shaders), ...embed];
}

function mediaFills(node: NodeData, depth: number, shaders: HtmlShaders | null): string[] {
  return mediaStack(node).layers.flatMap(({ kind, overlay }) => {
    const out: string[] = [];
    if (kind === "video" && node.video) out.push(videoHtml(node.video, depth));
    // Without a page to run the shader script, a shader has nothing to draw it.
    else if (kind === "shader" && shaders) out.push(shaders.canvas(node, depth));
    if (overlay) {
      const style = Object.entries({ ...SHADER_LAYER_STYLE, ...overlay })
        .map(([prop, value]) => `${camelToKebab(prop)}: ${value}`)
        .join("; ");
      out.push(`${indent(depth)}<div aria-hidden="true" style="${escapeAttr(style)}"></div>`);
    }
    return out.filter(Boolean);
  });
}

function htmlMarkup(
  doc: CanvasDoc,
  layer: Layer,
  depth: number,
  code: ElementCode,
  shaders: HtmlShaders | null = null,
): string {
  const node = layer.base;
  const cls = `class="${escapeAttr(layer.className)}"`;
  // Each element as its layer's HTML says (semantics.ts): its tag and attributes, an image as an <img>.
  const done = (element: string) => code.decorate(element, node);
  if (node.type === "svg" && node.svg) return done(indent(depth) + node.svg.trim().replace(/^<svg\b/i, `<svg ${cls}`));
  if (node.type === "text")
    return done(`${indent(depth)}<div ${cls}>${runsHtml(layerRuns(layer), textLinkWriter(doc, code, node.id))}</div>`);
  const inner = [
    ...mediaHtml(node, depth + 1, shaders),
    ...layer.children.map((child) => htmlMarkup(doc, child, depth + 1, code, shaders)),
  ];
  if (!inner.length) return done(`${indent(depth)}<div ${cls}></div>`);
  return done(`${indent(depth)}<div ${cls}>\n${inner.join("\n")}\n${indent(depth)}</div>`);
}

type JsxOptions = {
  attrs: (layer: Layer) => string;
  svg: (node: NodeData, depth: number) => string | null;
  proto: PrototypeCode;
  tailwind: boolean;
};

function jsxMarkup(doc: CanvasDoc, layer: Layer, depth: number, options: JsxOptions): string {
  const node = layer.base;
  const own = options.attrs(layer);
  const done = (element: string) => options.proto.decorate(element, node);
  if (node.type === "svg" && node.svg) {
    // A library icon as its component, sized as the base draws it; the class carries what breakpoints change.
    const icon = unmodifiedIcon(node);
    if (icon) {
      const size = { width: node.styles.width ?? "", height: node.styles.height ?? "" };
      return done(iconJsx(icon, size, indent(depth)).replace(/ \/>$/, `${own} />`));
    }
    const markup = options.svg(node, depth);
    if (markup) return done(markup.replace(/<svg\b/, `<svg${own}`));
  }
  if (node.type === "text") {
    const runAttrs = (styles: Styles) => {
      if (!Object.keys(styles).length) return "";
      if (!options.tailwind) return ` style={${styleObject(styles)}}`;
      const { classes, rest } = stylesToTailwind(styles);
      const parts = [
        classes.length ? `className=${JSON.stringify(classes.join(" "))}` : "",
        Object.keys(rest).length ? `style={${styleObject(rest)}}` : "",
      ].filter(Boolean);
      return parts.length ? ` ${parts.join(" ")}` : "";
    };
    const links = textLinkWriter(doc, options.proto.semantic, node.id);
    return done(`${indent(depth)}<div${own}>${runsJsx(layerRuns(layer), links, runAttrs)}</div>`);
  }
  const media = shaderElementJsx(
    doc,
    node,
    depth + 1,
    node.styles,
    options.tailwind ? { tailwind: stylesToTailwind } : {},
  );
  const inner = [media, ...layer.children.map((child) => jsxMarkup(doc, child, depth + 1, options))].filter(Boolean);
  if (!inner.length) return done(`${indent(depth)}<div${own} />`);
  return done(`${indent(depth)}<div${own}>\n${inner.join("\n")}\n${indent(depth)}</div>`);
}

// ---- Tailwind ----

const THEME_BREAKPOINTS: Record<number, string> = { 640: "sm", 768: "md", 1024: "lg", 1280: "xl", 1536: "2xl" };

/** A frame's media query as a Tailwind variant: max-md for (width < 768px), min-[1600px] for (width >= 1600px). */
export function tailwindVariant(media: string): string {
  const match = /\(width\s*(<|>=)\s*(\d+)px\)/.exec(media);
  if (!match) return `[@media${media.replace(/\s+/g, "_")}]`;
  const width = Number(match[2]);
  const named = THEME_BREAKPOINTS[width];
  if (match[1] === "<") return named ? `max-${named}` : `max-[${width}px]`;
  return named ?? `min-[${width}px]`;
}

function arbitraryProperty(prop: string, value: string): string {
  return `[${camelToKebab(prop)}:${value.trim().replace(/_/g, "\\_").replace(/\s+/g, "_")}]`;
}

/** One property as classes; with `exact`, a property no class says (or one that is a default) as [prop:value]. */
function propClasses(prop: string, value: string, exact: boolean): string[] | null {
  const { classes, rest } = stylesToTailwind({ [prop]: value });
  if (Object.keys(rest).length || !classes.length) return exact ? [arbitraryProperty(prop, value)] : null;
  return classes;
}

function tailwindAttrs(builder: Builder, layer: Layer): string {
  const base = layer.styles.get(builder.base.id) as Styles;
  const diffs = builder.diffs(layer);
  const changing = new Set(diffs.flatMap((entry) => Object.keys(entry.styles)));
  const still: Styles = {};
  const classes: string[] = [];
  for (const [prop, value] of Object.entries(base)) {
    if (changing.has(prop)) classes.push(...(propClasses(prop, value, true) as string[]));
    else still[prop] = value;
  }
  // What no breakpoint changes reads best as the usual classes, with an inline style for the rest.
  const steady = stylesToTailwind(still);
  classes.unshift(...steady.classes);
  for (const { frame, styles } of diffs) {
    const variant = tailwindVariant(frame.media ?? "");
    for (const [prop, value] of Object.entries(styles))
      for (const cls of propClasses(prop, value, true) as string[]) classes.push(`${variant}:${cls}`);
  }
  const parts: string[] = [];
  if (classes.length) parts.push(`className=${JSON.stringify(classes.join(" "))}`);
  if (Object.keys(steady.rest).length) parts.push(`style={${styleObject(steady.rest)}}`);
  return parts.length ? ` ${parts.join(" ")}` : "";
}

const summaryOf = (builder: Builder) =>
  builder.frames
    .map((frame) => `${frame.name} ${rangeLabel(frame).toLowerCase()}${frame.base ? " (base)" : ` ${frame.media}`}`)
    .join(", ");

/**
 * A responsive design as HTML in parts: its stylesheet (the base's styles, then each breakpoint's media query) and its
 * markup, each layer the element its semantics make it (semantics.ts). A whole page document (seo-code.ts) puts the
 * stylesheet in its head, passes its PrototypeCode for links and its HtmlShaders for shader fills, and takes a page
 * without breakpoints too (`page`), so every page copies as classes and a stylesheet; Copy as HTML writes both in a
 * row. Null when the selection isn't such a frame.
 */
export function responsiveHtml(
  doc: CanvasDoc,
  ids: string[],
  code: ElementCode = new SemanticCode(doc, "html"),
  options: { page?: boolean; shaders?: HtmlShaders } = {},
): { frameId: string; summary: string; css: string; markup: string } | null {
  const only = doc.roots(ids)[0];
  const frameId =
    responsiveFrame(doc, ids) ??
    (options.page && ids.length === 1 && only && doc.isArtboard(only) && !doc.rawNode(only)?.breakpoint ? only : null);
  if (!frameId) return null;
  const builder = new Builder(doc, frameId, (node, styles) => code.styles(node, styles));
  const layers = builder.layers("", null);
  if (!layers[0]) return null;
  return {
    frameId,
    summary: summaryOf(builder),
    css: stylesheet(builder, layers),
    markup: layers.map((layer) => htmlMarkup(doc, layer, 0, code, options.shaders ?? null)).join("\n"),
  };
}

/**
 * A responsive design (one frame with breakpoints, given as the base or any breakpoint) as one piece of code with
 * media queries: HTML with a stylesheet, a React component with its stylesheet, or a React component with
 * Tailwind's responsive variants. Null when the selection isn't such a frame.
 */
export function responsiveCode(
  doc: CanvasDoc,
  ids: string[],
  format: ResponsiveFormat,
  settings: { animation?: AnimationOutput } = {},
): string | null {
  if (format === "html") {
    // The layers' animations: their keyframes and trigger rules join the stylesheet (animation-code.ts).
    const semantic = new SemanticCode(doc, "html");
    const animation = new AnimationCode(doc, "html");
    const parts = responsiveHtml(doc, ids, {
      styles: (node, styles) => animation.styles(node, semantic.styles(node, styles)),
      decorate: (element, node) => animation.decorate(semantic.decorate(element, node), node),
      allowsInlineLinks: (id) => semantic.allowsInlineLinks(id),
    });
    if (!parts) return null;
    const css = [parts.css, animation.css()].filter(Boolean).join("\n");
    const script = animation.script();
    const embeds = new Set<EmbedKind>();
    walk(new Builder(doc, parts.frameId, (_, styles) => styles).layers("", null), (layer) => {
      if (layer.base.embed && layer.base.type !== "text") embeds.add(layer.base.embed.kind);
    });
    const runtimes = embedHtmlScripts(embeds);
    return `<!-- ${parts.summary.replace(/--/g, "")} -->\n<style>\n${escapeStyleText(css)}\n</style>\n${parts.markup}\n${script ? `<script>\n${script}\n</script>\n` : ""}${runtimes ? `${runtimes}\n` : ""}`;
  }
  const frameId = responsiveFrame(doc, ids);
  if (!frameId) return null;
  // Breakpoints draw their base's layers, interactions and HTML elements included, so the base's are the design's.
  const proto = new PrototypeCode(doc, format === "tailwind" ? "tailwind" : "inline", [frameId], {
    animation: settings.animation,
  });
  const builder = new Builder(doc, frameId, (node, styles) => proto.styles(node, styles));
  const layers = builder.layers("", null);
  const page = layers[0];
  if (!page) return null;
  const summary = summaryOf(builder);
  const name = pascal(page.base.name);
  const shaders: Parameters<typeof shaderImports>[0] = [];
  const icons: IconRef[] = [];
  const embeds = new Set<EmbedKind>();
  walk(layers, (layer) => {
    if (layer.base.shader && layer.base.type !== "text") shaders.push(layer.base.shader);
    if (layer.base.embed && layer.base.type !== "text") embeds.add(layer.base.embed.kind);
    const icon = unmodifiedIcon(layer.base);
    if (icon) icons.push(icon);
  });
  const imports = [shaderImports(shaders), iconImports(icons), embedImports(embeds)].filter(Boolean).join("\n");
  const helper = embedHelpers(embeds);
  const head = `${imports ? `${imports}\n\n` : ""}${helper ? `${helper}\n\n` : ""}// ${summary}\n`;
  if (format === "react") {
    const css = stylesheet(builder, layers).replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
    const options: JsxOptions = {
      attrs: (l) => ` className=${JSON.stringify(l.className)}`,
      svg: (node, depth) => svgNodeJsx(node, depth, {}),
      proto,
      tailwind: false,
    };
    const body = layers.map((layer) => jsxMarkup(doc, layer, 3, options)).join("\n");
    const component = `const styles = \`\n${css}\n\`;\n\nexport default function ${name}() {\n  return (\n    <>\n      <style>{styles}</style>\n${body}\n    </>\n  );\n}\n`;
    return `${head}${withPrototypeHeader(proto, component)}`;
  }
  const options: JsxOptions = {
    attrs: (l) => tailwindAttrs(builder, l),
    svg: (node, depth) => svgNodeTailwindJsx(node, depth, {}),
    proto,
    tailwind: true,
  };
  const body = layers.map((layer) => jsxMarkup(doc, layer, 2, options)).join("\n");
  return `${head}${withPrototypeHeader(proto, `export default function ${name}() {\n  return (\n${body}\n  );\n}\n`)}`;
}
