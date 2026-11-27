import type { ToolDefinition } from "./tool-definitions";

// Tools for SEO, semantic HTML and accessibility (packages/doc semantics.ts, seo.ts, audit.ts), in the same style
// as the core tools in tool-definitions.ts: snake_case, a fileId on every call, batches through `updates`, JSON
// results.

const FILE_ID = { type: "string", description: "Which file to act on (its ID, as list_files or open_file give it)." };
const SCHEMA = "https://json-schema.org/draft/2020-12/schema";

const TAGS = [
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
];

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

const SEMANTICS_SCHEMA = {
  type: "object",
  properties: {
    tag: nullable({
      type: "string",
      enum: TAGS,
      description: "The HTML element. null goes back to the default the layer's name suggests (div when none).",
    }),
    href: nullable({ type: "string", maxLength: 2048, description: "Links: where it goes (/pricing, https://...)." }),
    target: nullable({ type: "string", enum: ["_blank", "_self"], description: 'Links: "_blank" opens a new tab.' }),
    rel: nullable({ type: "string", maxLength: 100, description: 'Links: "noopener", "nofollow", "sponsored"...' }),
    alt: nullable({ type: "string", maxLength: 1000, description: "Images: the text alternative." }),
    decorative: nullable({
      type: "boolean",
      description: 'Images: purely decorative (alt=""); SVGs: aria-hidden. Decorative images need no alt.',
    }),
    loading: nullable({ type: "string", enum: ["lazy", "eager"], description: "Images: lazy below the fold." }),
    width: nullable({ type: "number", exclusiveMinimum: 0, description: "Images: the picture's own width in px." }),
    height: nullable({ type: "number", exclusiveMinimum: 0, description: "Images: the picture's own height in px." }),
    ariaLabel: nullable({ type: "string", maxLength: 500, description: "An accessible name (aria-label)." }),
    role: nullable({ type: "string", maxLength: 60, description: "An ARIA role, where no element says it." }),
    lang: nullable({
      type: "string",
      maxLength: 35,
      description: "This part's language, like \"fr\", when not the page's.",
    }),
    dateTime: nullable({ type: "string", maxLength: 100, description: '<time>: machine readable, like "2026-10-01".' }),
  },
  additionalProperties: false,
};

const SOCIAL_IMAGE = {
  type: "object",
  properties: {
    url: {
      type: "string",
      minLength: 1,
      description: "An https URL of the image (an uploaded asset's URL works too). Omit it to render frameId instead.",
    },
    width: { type: "number", description: "Optional. Its width in px (1200 for the usual card)." },
    height: { type: "number", description: "Optional. Its height in px (630 for the usual card)." },
    alt: { type: "string", description: "Optional. og:image:alt." },
    frameId: {
      type: "string",
      description:
        "A frame to render as the image: without url, it is drawn at 1200 by 630 (scaled to cover, kept to the top), stored with the file and used. With url, the frame it was rendered from.",
    },
  },
  additionalProperties: false,
};

const SEO_SCHEMA = {
  type: "object",
  properties: {
    title: nullable({ type: "string", maxLength: 300, description: "The <title>. 30 to 60 characters reads best." }),
    description: nullable({
      type: "string",
      maxLength: 1000,
      description: "The meta description. 70 to 160 characters reads best.",
    }),
    slug: nullable({
      type: "string",
      maxLength: 300,
      description:
        'The page path without its leading slash ("pricing"; "" for the home page). Defaults from the frame name.',
    }),
    canonical: nullable({ type: "string", maxLength: 2048, description: "The canonical URL, in full (https://...)." }),
    robots: nullable({ type: "string", enum: ["index", "noindex"], description: "noindex keeps it out of search." }),
    follow: nullable({ type: "boolean", description: "false adds nofollow." }),
    socialTitle: nullable({
      type: "string",
      maxLength: 300,
      description: "og:title and twitter:title. Defaults to title.",
    }),
    socialDescription: nullable({
      type: "string",
      maxLength: 1000,
      description: "og:description and twitter:description. Defaults to description.",
    }),
    socialImage: nullable(SOCIAL_IMAGE),
    favicon: nullable({ type: "string", maxLength: 2048, description: "The icon's URL." }),
    themeColor: nullable({ type: "string", maxLength: 100, description: "The theme-color meta. Tokens are resolved." }),
    lang: nullable({ type: "string", maxLength: 35, description: 'The page language for <html lang>, like "en".' }),
    siteName: nullable({ type: "string", maxLength: 300, description: "og:site_name, and the name presets use." }),
    twitterSite: nullable({ type: "string", maxLength: 30, description: 'The site\'s X handle, like "@northwind".' }),
    jsonLd: nullable({
      type: "array",
      items: {
        type: "object",
        properties: {
          preset: {
            type: "string",
            enum: ["Organization", "WebSite", "Product", "Article", "LocalBusiness", "FAQPage", "Custom"],
          },
          json: {
            anyOf: [{ type: "string" }, { type: "object" }],
            description: "The JSON-LD, as a JSON string or an object.",
          },
        },
        required: ["json"],
        additionalProperties: false,
      },
      description: "JSON-LD blocks, replacing the page's. Use addJsonLdPresets to start from a preset.",
    }),
  },
  additionalProperties: false,
};

export const SEO_TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "get_page_seo",
    description:
      "Get a page's SEO: the settings stored on its top-level frame, what they resolve to (the title falls back to the frame's name, social fields to the search ones), the length limits, and the <head> they produce.\n- nodeId is the page's top-level frame or any layer inside it.\n- Copy as HTML on that frame writes this head into a full document; get_jsx with metadata writes it as a Next.js metadata export or a TanStack Start head option.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        nodeId: { type: "string", description: "The page's top-level frame, or a layer inside it." },
        fileId: FILE_ID,
      },
      required: ["nodeId", "fileId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "set_page_seo",
    description:
      "Set a page's SEO on its top-level frame: title, description, slug, canonical, robots, social title, description and image, favicon, theme colour, language, site name, X handle and JSON-LD.\n- Fields merge with what the page has; null clears one. replace: true starts from nothing.\n- socialImage takes a url, or a frameId alone to render that frame at 1200 by 630 and keep it with the file (as the editor's Page SEO, Social, does).\n- addJsonLdPresets appends JSON-LD blocks from presets (Organization, WebSite, Product, Article, LocalBusiness, FAQPage) filled from the page; edit them with jsonLd afterwards.\n- Returns the stored settings and any audit findings about them.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        nodeId: { type: "string", description: "The page's top-level frame, or a layer inside it." },
        seo: SEO_SCHEMA,
        replace: { type: "boolean", description: "Optional. Replace the page's settings instead of merging." },
        addJsonLdPresets: {
          type: "array",
          items: {
            type: "string",
            enum: ["Organization", "WebSite", "Product", "Article", "LocalBusiness", "FAQPage"],
          },
          description: "Optional. Presets to append as JSON-LD blocks.",
        },
        fileId: FILE_ID,
      },
      required: ["nodeId", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "set_semantics",
    description:
      "Set what layers are in HTML: their tag (h1 to h6, p, a, button, nav, header, main, section, footer, ul, li, img and more), link href, target and rel, image alt text, decorative, loading and size hints, aria-label, role, lang and datetime. Copied code and get_jsx use them; the canvas keeps drawing boxes, so nothing moves.\n- Fields merge; null clears one. A cleared tag goes back to the default the layer's name suggests (a text named Heading 1 is an h1, a frame named Nav a nav, an image fill with no children an img).\n- Text layers take text tags (no img, ul or form); SVGs take no tag, only ariaLabel, role and decorative.\n- On layers inside an instance these are overrides, like update_styles.\n- write_html reads the same from HTML: <h1>, <a href>, <img alt>, aria-label and the rest are kept.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        updates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              nodeIds: { type: "array", items: { type: "string" }, minItems: 1, description: "The layers to change." },
              semantics: SEMANTICS_SCHEMA,
            },
            required: ["nodeIds", "semantics"],
            additionalProperties: false,
          },
          description: "Changes to apply, in order. Each sets the same fields on all its nodeIds.",
        },
        fileId: FILE_ID,
      },
      required: ["updates", "fileId"],
      additionalProperties: false,
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "audit_page",
    description:
      "Audit a page (a top-level frame) for SEO and accessibility, the way its code will be written: one h1, heading levels in order, alt text on images that aren't decorative, links and buttons with text (not \"click here\"), links with an href, title and description length, a social image, the page language, text contrast against its background in light and dark (WCAG AA errors, AAA notes; text over images is skipped), and tap targets at 24 px or more on phone sized pages.\n- Each finding has a severity (error, warning, info), a message, a hint and the nodeId to fix; fix with set_semantics, set_page_seo or update_styles, then audit again.\n- Sizes come from styles here; the editor's SEO tab measures the canvas.",
    inputSchema: {
      $schema: SCHEMA,
      type: "object",
      properties: {
        nodeId: {
          type: "string",
          description: "The page's top-level frame, or a layer inside it. Omit for the frame the user has selected.",
        },
        minSeverity: {
          type: "string",
          enum: ["error", "warning", "info"],
          description: 'Optional. Leave out findings below this. Defaults to "info" (everything).',
        },
        fileId: FILE_ID,
      },
      required: ["fileId"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];
