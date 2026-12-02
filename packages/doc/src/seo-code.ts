import { screenFit } from "./breakpoints";
import type { CanvasDoc } from "./doc";
import { toHtml } from "./export";
import { escapeStyleText } from "./html";
import { PrototypeCode } from "./prototype-code";
import { fontFamilies, resolveTokenRefs, WORLD_STYLE } from "./render";
import { HtmlShaders, responsiveHtml } from "./responsive-code";
import { headHtml, headTags, type MetadataFramework, resolveSeo, withPageMetadata } from "./seo";
import type { NodeData } from "./types";

// A page as a whole HTML document (Copy as HTML on a top-level frame) and copied React with the page's head. The
// head comes from the frame's page SEO (seo.ts); the body is the frame as Copy as HTML writes it.

/**
 * The frame whose SEO a page has: the frame itself, or for a breakpoint its base design, so the head (and the title
 * a page without one falls back to, its name) is the same at every width.
 */
export function seoPage(doc: CanvasDoc, frameId: string): NodeData {
  return doc.requireNode(doc.rawNode(frameId)?.breakpoint?.baseId ?? frameId);
}

const attr = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The page's theme colour with tokens resolved (a meta tag can't read CSS variables). */
function themeColor(doc: CanvasDoc, value: string): string {
  return value ? resolveTokenRefs(value, doc.tokenDeclarations("light")) : "";
}

const indentLines = (text: string, by: string) =>
  text
    .split("\n")
    .map((line) => (line ? `${by}${line}` : line))
    .join("\n");

/** What browsers draw differently from the canvas, undone: margins on text, link colours, button chrome. Published
 * sites (site-code.ts) carry the same. */
export const PAGE_RESET: [selector: string, body: string][] = [
  ["*, *::before, *::after", "box-sizing: border-box;"],
  ["img", "display: block;"],
  ["a", "color: inherit; text-decoration: none;"],
  ["button", "font: inherit; color: inherit; background: none; border: 0; padding: 0; text-align: inherit;"],
  ["ul, ol", "list-style: none; margin: 0; padding: 0;"],
  ["h1, h2, h3, h4, h5, h6, p, figure, blockquote", "margin: 0; font: inherit;"],
];

/**
 * A page without a phone layout on a narrower screen (breakpoints.ts screenFit): the body zooms to the screen's width
 * over the layout's design width, so the page lays out at exactly its design width and draws scaled down. Zoom, not a
 * transform: it scales layout too, so the document scrolls its scaled length, sticky and fixed layers stay put, and
 * hit testing, focus rings and scroll offsets all agree with what is drawn. The factor is the screen's width divided
 * by the design's, a ratio of two lengths CSS can't divide yet, so it is tan(atan2(width, design)). The screen's width
 * is the root's container width (100cqw), which leaves out a classic scrollbar where 100vw would count it. Browsers
 * without zoom, trigonometry or container units skip the rule and the page narrows to the screen instead.
 */
export function screenFitRules(fit: { width: number; until: number | null } | null): string[] {
  if (!fit) return [];
  const zoom = `body { zoom: min(1, tan(atan2(100cqw, ${fit.width}px))); }`;
  return [
    `/* No phone layout: narrower than ${fit.width}px, the page is its ${fit.width}px design scaled to the screen */`,
    "@supports (zoom: tan(atan2(100cqw, 1px))) {",
    "  html { container-type: inline-size; }",
    fit.until === null ? `  ${zoom}` : `  @media (width < ${fit.until}px) { ${zoom} }`,
    "}",
  ];
}

/** The file's tokens as custom properties, the dark values under prefers-color-scheme. */
export function tokenRules(doc: CanvasDoc): string[] {
  const tokens = (mode: "light" | "dark") =>
    Object.entries(doc.tokenDeclarations(mode))
      .map(([name, value]) => `${name}: ${value};`)
      .join(" ");
  const light = tokens("light");
  const dark = tokens("dark");
  const rules = light ? [`:root { ${light} }`] : [];
  if (dark && dark !== light) rules.push(`@media (prefers-color-scheme: dark) { :root { ${dark} } }`);
  return rules;
}

/** A page's theme colour with tokens resolved, for a meta tag. */
export function pageThemeColor(doc: CanvasDoc, value: string): string {
  return themeColor(doc, value);
}

const css = (styles: Record<string, string>) =>
  Object.entries(styles)
    .map(([prop, value]) => `${prop.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}: ${value};`)
    .join(" ");

/**
 * A top-level frame as a complete page: doctype, html lang, a head with the page's title, meta tags, social cards and
 * JSON-LD, its fonts and its tokens (with the dark values under prefers-color-scheme), and the frame as the body.
 * Every page is classes and a stylesheet (responsive-code.ts), a design with breakpoints with its media queries.
 * Shader fills are canvases a script draws: `shaderScript` is that script (src/lib/shader-runtime.ts), which the app
 * builds since the renderer lives there; without it a shader fill is left out.
 */
export function toHtmlDocument(doc: CanvasDoc, frameId: string, options: { shaderScript?: string } = {}): string {
  const frame = seoPage(doc, frameId);
  const seo = resolveSeo(frame);
  // The prototype's links between pages, hover states and sticky layers, as the page's markup and stylesheet.
  const proto = new PrototypeCode(doc, "html", [frameId]);
  const shaders = options.shaderScript ? new HtmlShaders(doc.tokenDeclarations("light")) : undefined;
  const responsive = responsiveHtml(doc, [frameId], proto, { page: true, shaders });
  const markup = responsive ? responsive.markup : toHtml(doc, [frameId], proto);
  const fragments = shaders?.fragments() ?? {};
  // In a <script>, "</" would end it early; JSON reads "<\/" the same.
  const scripts = Object.keys(fragments).length
    ? [
        `    <script type="application/json" id="straye-fragments">${JSON.stringify(fragments).replace(/<\//g, "<\\/")}</script>`,
        `    <script>${(options.shaderScript ?? "").replace(/<\/script/gi, "<\\/script")}</script>`,
      ].join("\n")
    : "";
  const leftOut = proto.leftOut();
  const tags = headTags(seo, { themeColor: themeColor(doc, seo.themeColor) });
  const fonts = fontFamilies(doc, [frameId])
    .map(
      (family) =>
        `    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${attr(encodeURIComponent(family).replace(/%20/g, "+"))}:wght@100..900&amp;display=swap">`,
    )
    .join("\n");
  const base = css({ ...WORLD_STYLE, margin: "0" });
  const style = [
    ...tokenRules(doc).map((rule) => `      ${rule}`),
    `      body { ${base} }`,
    ...PAGE_RESET.map(([selector, body]) => `      ${selector} { ${body} }`),
    responsive
      ? `      /* ${responsive.summary.replace(/\*\//g, "")} */\n${indentLines(responsive.css, "      ")}`
      : "",
    ...(responsive ? screenFitRules(screenFit(doc, responsive.frameId)).map((line) => `      ${line}`) : []),
    proto.css() ? `      /* Hover states from the prototype */\n${indentLines(proto.css(), "      ")}` : "",
    proto.animationCss() ? `      /* Animations */\n${indentLines(proto.animationCss(), "      ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const note = leftOut.length
    ? `<!-- Prototype interactions left out (they need app state: overlays, timers, keys, variant changes):\n${leftOut
        .map((line) => `  ${line.replace(/--/g, "-")}`)
        .join("\n")}\n-->\n`
    : "";
  const body = `${note}${markup}`
    .replace(/(\s)layer-name="/g, '$1data-layer-name="')
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
  const lang = seo.lang ? ` lang="${attr(seo.lang)}"` : "";
  return [
    "<!DOCTYPE html>",
    `<html${lang}>`,
    "  <head>",
    '    <meta charset="utf-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    headHtml(tags),
    fonts,
    "    <style>",
    escapeStyleText(style),
    "    </style>",
    "  </head>",
    "  <body>",
    body,
    scripts,
    // In-view animations start from a small observer, standing in for the canvas (animation-code.ts).
    proto.animationScript() ? `    <script>\n${indentLines(proto.animationScript(), "      ")}\n    </script>` : "",
    "  </body>",
    "</html>",
    "",
  ]
    .filter((line) => line !== "")
    .join("\n")
    .concat("\n");
}

/** Copied React (or Tailwind) for a page, as a page module for a framework, with the frame's head. */
export function withFrameMetadata(doc: CanvasDoc, frameId: string, code: string, framework: MetadataFramework): string {
  const frame = seoPage(doc, frameId);
  const seo = resolveSeo(frame);
  // The page draws as the canvas does, as the HTML document does: with the file's tokens and the same reset, so the
  // app's own styles still win. Zero specificity alone isn't enough: Tailwind 4 keeps its utilities in a cascade
  // layer, and any rule outside a layer beats every rule inside one, so an unlayered reset would undo text-[72px],
  // underline and pl-[1.5em]. The reset goes in the base layer, under Tailwind's utilities and any unlayered CSS.
  const fonts = fontFamilies(doc, [frameId]);
  const pageCss = [
    ...(fonts.length
      ? [`/* Fonts: ${fonts.join(", ")}. Load them in the app, with next/font or a stylesheet link. */`]
      : []),
    ...tokenRules(doc),
    "@layer base {",
    ...PAGE_RESET.map(([selector, body]) => `  :where(${selector}) { ${body} }`),
    "}",
  ].join("\n");
  return withPageMetadata(code, seo, framework, { themeColor: themeColor(doc, seo.themeColor), pageCss });
}
