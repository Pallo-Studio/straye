import { withAnimationStyles } from "./animation";
import { AnimationCode, type AnimationOutput } from "./animation-code";
import { camelToKebab, parseStyleAttribute, serializeStyles } from "./css";
import type { CanvasDoc } from "./doc";
import {
  type Embed,
  embedHelpers,
  embedHtmlLayer,
  embedHtmlScripts,
  embedImports,
  embedJsx,
  embedKinds,
  embedTailwindClasses,
} from "./embed";
import { mediaStack, splitsFills } from "./fills";
import { escapeAttr, type HtmlChild, parseHtml } from "./html";
import { type IconRef, iconImports, iconJsx, unmodifiedIcon } from "./icon";
import { PrototypeCode, textLinkWriter, withPrototypeHeader } from "./prototype-code";
import { hasBlocks, nodeRuns } from "./rich-text";
import { jsxText, runsHtml, runsJsx } from "./rich-text-code";
import { type ElementCode, SemanticCode } from "./semantics";
import { type ShaderFill, shaderImports, shaderJsx } from "./shader";
import { preserves3d, withTransformCss } from "./transform";
import type { NodeData, Styles } from "./types";
import { VIDEO_DEFAULTS, videoJsx, videoTailwindClasses } from "./video";

// Nodes back to code: HTML with inline styles (what paste and `write_html` read, so it round-trips) and JSX with
// inline style objects (`get_jsx` in inline-styles mode).

/**
 * The CSS a node actually renders with, beyond its own style map. Shared by the canvas renderer and the exporters,
 * so what you see is what you copy.
 *   - A frame that holds absolutely placed children becomes their containing block.
 *   - Text keeps its line breaks.
 *   - Hidden nodes render as display: none.
 */
export function effectiveStyles(
  doc: CanvasDoc,
  node: NodeData,
  options: { topLevel?: "canvas" | "export"; code?: boolean } = {},
): Styles {
  // In code the fill stack splits like on the canvas: fills above a shader or video go on its overlay element
  // (shaderElementJsx). HTML keeps the whole stack, with each one's place in data-shader and data-video.
  // The transform and camera fields compile in (transform.ts), as on the canvas.
  // Its animations as the animation longhands (animation.ts); the code's AnimationCode moves them where they play.
  const own = withAnimationStyles(
    withTransformCss(node, options.code && splitsFills(node) ? mediaStack(node).below : node.styles),
    node.animation,
    false,
  );
  const styles: Styles = { ...own };
  if (node.parentId === null) {
    if (options.topLevel === "export") {
      delete styles.left;
      delete styles.top;
      delete styles.position;
    } else {
      styles.position = "absolute";
    }
  }
  if (node.type === "frame" && !styles.position) {
    const placesChildren = doc.childIds(node.id).some((id) => doc.node(id)?.styles.position === "absolute");
    if (placesChildren) styles.position = "relative";
  }
  if (node.type === "text" && !styles.whiteSpace) styles.whiteSpace = "pre-wrap";
  // A shader fill is a layer filling the node at z-index -1: the node is its containing block and isolates it.
  if ((node.shader || node.video || node.embed) && node.type !== "text" && !preserves3d(node)) {
    if (!styles.position) styles.position = "relative";
    styles.isolation = "isolate";
  }
  if (node.hidden) styles.display = "none";
  return styles;
}

/**
 * The shader fills the code for some nodes draws, for the import line it needs. An SVG node is its markup in code,
 * so neither its own fill nor anything under it (a boolean group's operands) draws one.
 */
export function shaderFillsIn(doc: CanvasDoc, ids: string[]): ShaderFill[] {
  const out: ShaderFill[] = [];
  const walk = (id: string) => {
    const node = doc.node(id);
    if (!node || node.type === "text") return;
    if (node.type === "svg" && node.svg) return;
    if (node.shader) out.push(node.shader);
    for (const child of doc.childIds(id)) walk(child);
  };
  for (const id of doc.roots(ids)) walk(id);
  return out;
}

/** The embeds the code for some nodes draws (the code then needs their runtimes' imports, embed.ts). */
export function embedsIn(doc: CanvasDoc, ids: string[]): Embed[] {
  const out: Embed[] = [];
  const walk = (id: string) => {
    const node = doc.node(id);
    if (!node || node.type === "text") return;
    if (node.type === "svg" && node.svg) return;
    if (node.embed && !preserves3d(node)) out.push(node.embed);
    for (const child of doc.childIds(id)) walk(child);
  };
  for (const id of doc.roots(ids)) walk(id);
  return out;
}

/**
 * A node's fill layers in stack order, bottom first: its shader as a @paper-design/shaders-react element (token
 * colours resolved at run time, see shaderJsx) and its video as a <video>, each followed by the overlay holding the
 * fills stacked above it, then its embed (a RiveEmbed or a <Spline>, embed.ts) over them all. styles is the node's style map as
 * the code shows it; tailwind writes classes where it can.
 */
export function shaderElementJsx(
  _doc: CanvasDoc,
  node: NodeData,
  depth: number,
  styles: Styles = node.styles,
  options: {
    tailwind?: (styles: Styles) => { classes: string[]; rest: Styles };
    /** Expressions (component props) drawn in place of the shader, the video or the embed, in its place in the stack. */
    props?: { shader?: string; video?: string; embed?: string };
  } = {},
): string {
  // A frame keeping nested layers 3D draws no fill layers (transform.ts).
  if (preserves3d(node)) return "";
  const pad = "  ".repeat(depth);
  const props = options.props ?? {};
  // A prop stands for a fill the main may not have: it takes the place the instance's would, the top by default.
  const stacked = {
    ...node,
    shader: node.shader ?? (props.shader ? ({ shader: "", params: {} } as ShaderFill) : undefined),
    video: node.video ?? (props.video ? { ...VIDEO_DEFAULTS, src: "" } : undefined),
  };
  const embed = props.embed
    ? `${pad}{${props.embed}}`
    : node.embed
      ? embedJsx(node.embed, pad, options.tailwind ? { className: embedTailwindClasses() } : {})
      : "";
  const layers = mediaStack(stacked, styles)
    .layers.flatMap(({ kind, overlay }) => {
      const out: string[] = [];
      if (props[kind]) out.push(`${pad}{${props[kind]}}`);
      else if (kind === "shader" && node.shader) out.push(shaderJsx(node.shader, pad));
      else if (kind === "video" && node.video)
        out.push(videoJsx(node.video, pad, options.tailwind ? { className: videoTailwindClasses(node.video) } : {}));
      if (overlay) {
        const style = { position: "absolute", inset: "0", zIndex: "-1", borderRadius: "inherit", ...overlay };
        if (options.tailwind) {
          const { classes, rest } = options.tailwind(style);
          const attrs = [
            classes.length ? `className=${JSON.stringify(classes.join(" "))}` : "",
            Object.keys(rest).length ? `style={${styleObject(rest)}}` : "",
          ].filter(Boolean);
          out.push(`${pad}<div ${attrs.join(" ")} />`);
        } else out.push(`${pad}<div style={${styleObject(style)}} />`);
      }
      return out;
    })
    .join("\n");
  return [layers, embed].filter(Boolean).join("\n");
}

/**
 * Code with the imports it needs above it: shaders-react for shaders, the icon packages for unmodified icons, and
 * the Rive React runtime with the RiveEmbed component for Rive embeds, and @splinetool/react-spline for Spline ones.
 */
export function withShaderImports(doc: CanvasDoc, ids: string[], code: string): string {
  const kinds = embedKinds(embedsIn(doc, ids));
  const imports = [shaderImports(shaderFillsIn(doc, ids)), iconImports(iconsIn(doc, ids)), embedImports(kinds)]
    .filter(Boolean)
    .join("\n");
  const helpers = embedHelpers(kinds);
  const body = helpers ? `${helpers}\n\n${code}` : code;
  return imports ? `${imports}\n\n${body}` : body;
}

/** The unmodified library icons under some nodes, which code draws with their package's component. */
export function iconsIn(doc: CanvasDoc, ids: string[]): IconRef[] {
  const out: IconRef[] = [];
  const walk = (id: string) => {
    const node = doc.node(id);
    if (!node || node.hidden) return;
    const icon = unmodifiedIcon(node);
    if (icon) {
      out.push(icon);
      return;
    }
    for (const child of doc.childIds(id)) walk(child);
  };
  for (const id of doc.roots(ids)) walk(id);
  return out;
}

/** The styles an icon component takes as props (size, colour), and the rest, which go on its style prop. */
const ICON_PROPS = new Set(["width", "height", "color"]);

/** An unmodified icon as its package's component, with any styles beyond size and colour as a style prop. */
export function iconElementJsx(
  icon: IconRef,
  styles: Styles,
  depth: number,
  tailwind?: (styles: Styles) => { classes: string[]; rest: Styles },
): string {
  let rest: Styles = Object.fromEntries(
    Object.entries(styles).filter(
      ([prop, value]) => !ICON_PROPS.has(prop) && !(prop === "flexShrink" && value === "0"),
    ),
  );
  let className: string | undefined;
  if (tailwind && Object.keys(rest).length) {
    const converted = tailwind(rest);
    if (converted.classes.length) className = converted.classes.join(" ");
    rest = converted.rest;
  }
  const line = iconJsx(icon, styles, indent(depth), className ? { className } : {});
  return Object.keys(rest).length ? line.replace(/ \/>$/, ` style={${styleObject(rest)}} />`) : line;
}

const indent = (depth: number) => "  ".repeat(depth);

export function toHtml(doc: CanvasDoc, ids: string[], code: ElementCode = new SemanticCode(doc, "html")): string {
  // Each layer's tag and attributes (semantics.ts): the HTML says what the boxes are, and paste reads it back. A
  // whole page passes its PrototypeCode, for links between pages (seo-code.ts), which also carries its animations
  // into the page's stylesheet. Layers alone come with a <style> of the keyframes they play (animation-code.ts).
  const animation = code instanceof PrototypeCode ? null : new AnimationCode(doc, "html");
  const writer: ElementCode = animation
    ? {
        styles: (node, styles) => animation.styles(node, code.styles(node, styles)),
        decorate: (element, node) => animation.decorate(code.decorate(element, node), node),
        allowsInlineLinks: (id) => code.allowsInlineLinks(id),
        ...(code.pathOf ? { pathOf: code.pathOf } : {}),
      }
    : code;
  const markup = doc
    .roots(ids)
    .map((id) => writer.decorate(nodeHtml(doc, id, 0, true, writer), doc.requireNode(id)))
    .join("\n");
  const block = animation?.htmlBlock();
  // Embeds play from their pinned runtimes, loaded once after the markup (embed.ts).
  const scripts = embedHtmlScripts(embedKinds(embedsIn(doc, ids)));
  const withEmbeds = scripts ? `${markup}\n${scripts}` : markup;
  return block ? `${block}\n${withEmbeds}` : withEmbeds;
}

function nodeHtml(doc: CanvasDoc, id: string, depth: number, top: boolean, code: ElementCode): string {
  const node = doc.requireNode(id);
  const styles = code.styles(node, effectiveStyles(doc, node, { topLevel: "export" }));
  if (top && node.parentId !== null && styles.position === "absolute") {
    delete styles.left;
    delete styles.top;
    delete styles.position;
  }
  const attrs = [`layer-name="${escapeAttr(node.name)}"`];
  if (node.locked) attrs.push("data-locked");
  // Text holding lists: its paragraphs and lists paste back as this one text (html.ts).
  if (node.type === "text" && hasBlocks(node.runs)) attrs.push("data-straye-text");
  if (node.video && node.type !== "text") attrs.push(`data-video="${escapeAttr(JSON.stringify(node.video))}"`);
  if (node.shader && node.type !== "text") attrs.push(`data-shader="${escapeAttr(JSON.stringify(node.shader))}"`);
  // An embed: its settings (pasted back by html.ts) and what draws it (Rive's canvas, played by riveHtmlScript, or a
  // <spline-viewer>).
  const embed = node.embed && node.type !== "text" && node.type !== "svg" && !preserves3d(node);
  if (embed) attrs.push(`data-${node.embed?.kind}="${escapeAttr(JSON.stringify(node.embed))}"`);
  const style = serializeStyles(styles);

  if (node.type === "svg" && node.svg) {
    return indent(depth) + withSvgAttrs(node.svg, [...attrs, ...(style ? [`style="${escapeAttr(style)}"`] : [])]);
  }
  if (style) attrs.push(`style="${escapeAttr(style)}"`);
  const open = `<div ${attrs.join(" ")}>`;
  if (node.type === "text") {
    // Formatted runs as spans and inline links (rich-text-code.ts); plain text stays bare.
    const text = runsHtml(nodeRuns(node), textLinkWriter(doc, code, id));
    return `${indent(depth)}${open}${text}</div>`;
  }
  const children = doc.childIds(id);
  const canvas = embed && node.embed ? [`${indent(depth + 1)}${embedHtmlLayer(node.embed)}`] : [];
  if (children.length === 0 && !canvas.length) return `${indent(depth)}${open}</div>`;
  const inner = [
    ...canvas,
    ...children.map((child) => code.decorate(nodeHtml(doc, child, depth + 1, false, code), doc.requireNode(child))),
  ].join("\n");
  return `${indent(depth)}${open}\n${inner}\n${indent(depth)}</div>`;
}

/** Adds attributes to the root <svg> tag of a markup string. */
function withSvgAttrs(svg: string, attrs: string[]): string {
  const trimmed = svg.trim();
  return trimmed.replace(/^<svg\b/i, `<svg ${attrs.join(" ")}`);
}

// ---- JSX ----

const JSX_ATTR: Record<string, string> = {
  class: "className",
  for: "htmlFor",
  tabindex: "tabIndex",
  "xlink:href": "xlinkHref",
  "xml:space": "xmlSpace",
  "xmlns:xlink": "xmlnsXlink",
};

function jsxAttrName(name: string): string {
  if (JSX_ATTR[name]) return JSX_ATTR[name];
  if (name.startsWith("data-") || name.startsWith("aria-")) return name;
  return name.replace(/[-:]([a-z])/g, (_, char: string) => char.toUpperCase());
}

export function styleObject(styles: Styles): string {
  const entries = Object.entries(styles);
  if (entries.length === 0) return "{}";
  return `{ ${entries.map(([prop, value]) => `${/^[a-zA-Z_$][\w$]*$/.test(prop) ? prop : JSON.stringify(prop)}: ${JSON.stringify(value)}`).join(", ")} }`;
}

export function toJsx(
  doc: CanvasDoc,
  ids: string[],
  options: { header?: boolean; animation?: AnimationOutput } = {},
): string {
  // The prototype's links and hover variants, where they map onto plain code (prototype-code.ts), and the layers'
  // animations as CSS or Motion (animation-code.ts).
  const proto = new PrototypeCode(doc, "inline", ids, { animation: options.animation });
  const body = doc
    .roots(ids)
    .map((id) => nodeJsx(doc, id, 0, true, proto))
    .join("\n");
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
  const style = Object.keys(styles).length ? ` style={${styleObject(styles)}}` : "";
  const done = (element: string) => proto.decorate(element, node);

  if (node.type === "svg" && node.svg) {
    const icon = unmodifiedIcon(node);
    if (icon) return done(iconElementJsx(icon, styles, depth));
    const [root] = parseHtml(node.svg).filter((child) => child.kind === "element");
    if (root && root.kind === "element") return done(svgJsx(root, depth, styles));
  }
  if (node.type === "text") {
    const body = runsJsx(nodeRuns(node), textLinkWriter(doc, proto.semantic, id), (runStyles) =>
      Object.keys(runStyles).length ? ` style={${styleObject(runStyles)}}` : "",
    );
    return done(`${indent(depth)}<div${style}>${body}</div>`);
  }
  const children = doc.childIds(id);
  const shader = shaderElementJsx(doc, node, depth + 1);
  if (children.length === 0 && !shader) return done(`${indent(depth)}<div${style} />`);
  const inner = [shader, ...children.map((child) => nodeJsx(doc, child, depth + 1, false, proto))]
    .filter(Boolean)
    .join("\n");
  return done(`${indent(depth)}<div${style}>\n${inner}\n${indent(depth)}</div>`);
}

/** An SVG node's markup as JSX with the given styles (as the caller worked them out), or null without markup. */
export function svgNodeJsx(node: NodeData, depth: number, styles: Styles): string | null {
  const [root] = parseHtml(node.svg ?? "").filter((child) => child.kind === "element");
  return root && root.kind === "element" ? svgJsx(root, depth, styles) : null;
}

function svgJsx(element: HtmlChild & { kind: "element" }, depth: number, extra?: Styles): string {
  const attrs: string[] = [];
  for (const [name, value] of Object.entries(element.attrs)) {
    if (name === "style") continue;
    attrs.push(`${jsxAttrName(name)}=${JSON.stringify(value)}`);
  }
  const styles = { ...parseStyleAttribute(element.attrs.style ?? ""), ...(extra ?? {}) };
  if (Object.keys(styles).length) attrs.push(`style={${styleObject(styles)}}`);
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

/** A style map as a CSS declaration block, for "copy CSS". */
export function toCss(styles: Styles): string {
  return Object.entries(styles)
    .map(([prop, value]) => `${camelToKebab(prop)}: ${value};`)
    .join("\n");
}
