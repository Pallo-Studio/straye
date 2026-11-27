import type { NodeData } from "./types";
import { isScriptUrl } from "./url";

// Page SEO: what a top-level frame (a page of the site) puts in its document's head. Stored on the frame as `seo`;
// copied HTML gets a full head from it, copied React a Next.js `metadata` export or a TanStack Start `head` option,
// and the audit (audit.ts) checks it.

export const JSON_LD_PRESETS = ["Organization", "WebSite", "Product", "Article", "LocalBusiness", "FAQPage"] as const;
export type JsonLdPreset = (typeof JSON_LD_PRESETS)[number];

/** One JSON-LD block: which preset it started from (or "Custom"), and its JSON as written. */
export type JsonLdBlock = { preset: JsonLdPreset | "Custom"; json: string };

/** The page's social image: a frame rendered at 1200 by 630 and uploaded, or an uploaded picture or URL. */
export type SocialImage = {
  url: string;
  /** The frame it was rendered from, so it can be rendered again after the design changes. */
  frameId?: string;
  width?: number;
  height?: number;
  /** When the frame was last rendered (ms). */
  renderedAt?: number;
  alt?: string;
};

export type PageSeo = {
  title?: string;
  description?: string;
  /** The page's path without its leading slash ("pricing"); "" is the home page. Absent: from the frame's name. */
  slug?: string;
  canonical?: string;
  /** "noindex" keeps the page out of search results. Absent: index. */
  robots?: "index" | "noindex";
  /** false adds nofollow. */
  follow?: boolean;
  socialTitle?: string;
  socialDescription?: string;
  socialImage?: SocialImage;
  favicon?: string;
  themeColor?: string;
  /** The page's language ("en", "pt-BR"), the html element's lang. */
  lang?: string;
  /** The site's name, for og:site_name and presets. */
  siteName?: string;
  /** X handle for twitter:site ("@northwind"). */
  twitterSite?: string;
  jsonLd?: JsonLdBlock[];
};

export const SEO_KEYS = [
  "title",
  "description",
  "slug",
  "canonical",
  "robots",
  "follow",
  "socialTitle",
  "socialDescription",
  "socialImage",
  "favicon",
  "themeColor",
  "lang",
  "siteName",
  "twitterSite",
  "jsonLd",
] as const satisfies readonly (keyof PageSeo)[];

/** The lengths search results and cards show before cutting off (characters). */
export const SEO_LIMITS = {
  title: { min: 30, max: 60 },
  description: { min: 70, max: 160 },
  socialTitle: { min: 0, max: 70 },
  socialDescription: { min: 0, max: 200 },
};

const LANG = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{1,8})*$/;
/** Script URLs a head field can't hold (a favicon may be a data: URL). */
const SCRIPT_SCHEMES = ["javascript", "vbscript"];

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-");
}

/** A page's slug from its frame's name, the way prototyping names page paths: "Home" (or "Index") is the root. */
export function defaultSlug(name: string): string {
  const slug = slugify(name);
  return slug === "home" || slug === "index" ? "" : slug;
}

/** The page's path: "/" for the home page, else "/<slug>". */
export function pagePathOf(frame: Pick<NodeData, "name" | "seo">): string {
  const slug = frame.seo?.slug ?? defaultSlug(frame.name);
  // Browsers fold "." and ".." segments and doubled slashes out of a URL before asking for it, so a path holding them
  // could never be reached; a slug stored before they were refused reads without them.
  return `/${slugSegments(slug).join("/")}`;
}

function slugSegments(slug: string): string[] {
  return slug.split("/").filter((segment) => segment && segment !== "." && segment !== "..");
}

/** Throws with what is wrong; drops empty fields. */
export function normalizeSeo(input: unknown): PageSeo {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Page SEO must be an object.");
  const out: PageSeo = {};
  for (const [key, raw] of Object.entries(input as Record<string, unknown>)) {
    if (raw === undefined || raw === null || raw === "") continue;
    if (!(SEO_KEYS as readonly string[]).includes(key)) throw new Error(`Unknown page SEO field: ${key}.`);
    const value = normalizeSeoField(key as keyof PageSeo, raw);
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

export function normalizeSeoField(key: keyof PageSeo, raw: unknown): PageSeo[keyof PageSeo] | undefined {
  const text = (max: number, oneLine = true) => {
    if (typeof raw !== "string") throw new Error(`${key} must be a string.`);
    const value = (oneLine ? raw.replace(/\s+/g, " ") : raw).trim();
    if (value.length > max) throw new Error(`${key} is longer than ${max} characters.`);
    return value || undefined;
  };
  const url = (max = 2048) => {
    const value = text(max);
    if (value && isScriptUrl(value, SCRIPT_SCHEMES)) throw new Error(`${key} can't be a script URL.`);
    return value;
  };
  switch (key) {
    case "title":
    case "socialTitle":
    case "siteName":
      return text(300);
    case "description":
    case "socialDescription":
      return text(1000);
    case "slug": {
      if (typeof raw !== "string") throw new Error("slug must be a string.");
      const value = raw.trim().replace(/^\/+|\/+$/g, "");
      if (!/^[a-z0-9\-._~/]*$/i.test(value)) throw new Error('slug is a URL path, like "pricing" or "blog/launch".');
      if (value.split("/").some((segment) => segment === "." || segment === ".."))
        throw new Error('slug can\'t have "." or ".." in it: browsers fold them away, so nobody could reach the page.');
      return slugSegments(value).join("/");
    }
    case "canonical":
    case "favicon": {
      const value = url();
      if (value && key === "canonical" && !/^https?:\/\//i.test(value))
        throw new Error("canonical must be a full URL, like https://example.com/pricing.");
      return value;
    }
    case "robots":
      if (raw !== "index" && raw !== "noindex") throw new Error('robots must be "index" or "noindex".');
      return raw === "index" ? undefined : raw;
    case "follow":
      if (typeof raw !== "boolean") throw new Error("follow must be true or false.");
      return raw ? undefined : false;
    case "themeColor":
      return text(100);
    case "lang": {
      const value = text(35);
      if (value && !LANG.test(value)) throw new Error('lang must be a language tag, like "en" or "pt-BR".');
      return value;
    }
    case "twitterSite": {
      const value = text(30);
      if (!value) return undefined;
      const handle = value.startsWith("@") ? value : `@${value}`;
      if (!/^@\w{1,15}$/.test(handle)) throw new Error('twitterSite is an X handle, like "@northwind".');
      return handle;
    }
    case "socialImage": {
      if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("socialImage must be an object with a url.");
      const image = raw as Record<string, unknown>;
      if (typeof image.url !== "string" || !image.url.trim()) throw new Error("socialImage needs a url.");
      if (isScriptUrl(image.url, SCRIPT_SCHEMES)) throw new Error("socialImage.url can't be a script URL.");
      const out: SocialImage = { url: image.url.trim() };
      if (typeof image.frameId === "string" && image.frameId) out.frameId = image.frameId;
      for (const side of ["width", "height", "renderedAt"] as const) {
        const n = image[side];
        if (typeof n === "number" && Number.isFinite(n) && n > 0) out[side] = Math.round(n);
      }
      if (typeof image.alt === "string" && image.alt.trim()) out.alt = image.alt.trim().slice(0, 420);
      return out;
    }
    case "jsonLd": {
      if (!Array.isArray(raw)) throw new Error("jsonLd must be a list of { preset, json } blocks.");
      return raw.map((block, i) => {
        const entry = (block ?? {}) as Record<string, unknown>;
        const preset = entry.preset ?? "Custom";
        if (preset !== "Custom" && !(JSON_LD_PRESETS as readonly unknown[]).includes(preset))
          throw new Error(`jsonLd[${i}].preset must be one of ${JSON_LD_PRESETS.join(", ")} or Custom.`);
        const json = typeof entry.json === "string" ? entry.json : JSON.stringify(entry.json ?? entry.data, null, 2);
        try {
          const parsed = JSON.parse(json);
          if (!parsed || typeof parsed !== "object") throw new Error("not an object");
        } catch (error) {
          throw new Error(`jsonLd[${i}] is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
        }
        return { preset: preset as JsonLdBlock["preset"], json };
      });
    }
  }
}

// ---- JSON-LD presets ----

export type PresetContext = { name: string; url: string; description: string; image: string; siteName: string };

/** Sample values the presets start from where the page has nothing better: the audit asks for real ones. */
export const JSON_LD_SAMPLES = ["https://example.com", "Author name", "1 Main Street", "+1 555 0100", "Question?"];

/** A preset's starting JSON, filled from the page where it can be. */
export function jsonLdPreset(preset: JsonLdPreset, context: PresetContext): Record<string, unknown> {
  const base = { "@context": "https://schema.org" };
  const url = context.url || "https://example.com/";
  const name = context.siteName || context.name;
  switch (preset) {
    case "Organization":
      return {
        ...base,
        "@type": "Organization",
        name,
        url,
        // The social image is a card, not a logo: this is a placeholder to point at the real one.
        logo: `${url.replace(/\/$/, "")}/logo.png`,
      };
    case "WebSite":
      return { ...base, "@type": "WebSite", name, url };
    case "Product":
      return {
        ...base,
        "@type": "Product",
        name: context.name,
        description: context.description,
        image: context.image ? [context.image] : [],
        brand: { "@type": "Brand", name },
        offers: {
          "@type": "Offer",
          price: "0.00",
          priceCurrency: "USD",
          availability: "https://schema.org/InStock",
          url,
        },
      };
    case "Article":
      return {
        ...base,
        "@type": "Article",
        headline: context.name,
        description: context.description,
        image: context.image ? [context.image] : [],
        datePublished: new Date().toISOString().slice(0, 10),
        author: { "@type": "Person", name: "Author name" },
      };
    case "LocalBusiness":
      return {
        ...base,
        "@type": "LocalBusiness",
        name,
        url,
        image: context.image || undefined,
        telephone: "+1 555 0100",
        address: {
          "@type": "PostalAddress",
          streetAddress: "1 Main Street",
          addressLocality: "City",
          postalCode: "00000",
          addressCountry: "US",
        },
      };
    case "FAQPage":
      return {
        ...base,
        "@type": "FAQPage",
        mainEntity: [
          { "@type": "Question", name: "Question?", acceptedAnswer: { "@type": "Answer", text: "Answer." } },
        ],
      };
  }
}

// ---- What the head holds ----

/** A page's SEO with every fallback applied: what the head, the previews and the audit read. */
export type ResolvedSeo = {
  title: string;
  description: string;
  path: string;
  canonical: string;
  robots: string | null;
  socialTitle: string;
  socialDescription: string;
  image: SocialImage | null;
  favicon: string;
  themeColor: string;
  lang: string;
  siteName: string;
  twitterSite: string;
  jsonLd: unknown[];
};

/** Fills a page's SEO from its frame: the title falls back to the frame's name, social fields to the search ones. */
export function resolveSeo(frame: Pick<NodeData, "name" | "seo">): ResolvedSeo {
  const seo = frame.seo ?? {};
  const title = seo.title ?? frame.name;
  const description = seo.description ?? "";
  const robots = [seo.robots === "noindex" ? "noindex" : null, seo.follow === false ? "nofollow" : null].filter(
    Boolean,
  );
  const jsonLd: unknown[] = [];
  for (const block of seo.jsonLd ?? []) {
    try {
      jsonLd.push(JSON.parse(block.json));
    } catch {
      // normalizeSeo refuses bad JSON; a block that still fails is left out rather than breaking the page.
    }
  }
  return {
    title,
    description,
    path: pagePathOf(frame),
    canonical: seo.canonical ?? "",
    robots: robots.length ? robots.join(", ") : null,
    socialTitle: seo.socialTitle ?? title,
    socialDescription: seo.socialDescription ?? description,
    image: seo.socialImage ?? null,
    favicon: seo.favicon ?? "",
    themeColor: seo.themeColor ?? "",
    lang: seo.lang ?? "",
    siteName: seo.siteName ?? "",
    twitterSite: seo.twitterSite ?? "",
    jsonLd,
  };
}

export type HeadTag =
  | { kind: "title"; text: string }
  | { kind: "meta"; name?: string; property?: string; content: string }
  | { kind: "link"; rel: string; href: string }
  | { kind: "jsonld"; data: unknown };

/** The head's tags, in the order a hand-written head would have them. Theme colours are resolved by the caller. */
export function headTags(seo: ResolvedSeo, options: { themeColor?: string } = {}): HeadTag[] {
  const out: HeadTag[] = [{ kind: "title", text: seo.title }];
  if (seo.description) out.push({ kind: "meta", name: "description", content: seo.description });
  if (seo.robots) out.push({ kind: "meta", name: "robots", content: seo.robots });
  if (seo.canonical) out.push({ kind: "link", rel: "canonical", href: seo.canonical });
  const theme = options.themeColor ?? seo.themeColor;
  if (theme) out.push({ kind: "meta", name: "theme-color", content: theme });
  if (seo.favicon) out.push({ kind: "link", rel: "icon", href: seo.favicon });
  out.push({ kind: "meta", property: "og:type", content: "website" });
  out.push({ kind: "meta", property: "og:title", content: seo.socialTitle });
  if (seo.socialDescription) out.push({ kind: "meta", property: "og:description", content: seo.socialDescription });
  if (seo.canonical) out.push({ kind: "meta", property: "og:url", content: seo.canonical });
  if (seo.siteName) out.push({ kind: "meta", property: "og:site_name", content: seo.siteName });
  if (seo.image) {
    out.push({ kind: "meta", property: "og:image", content: seo.image.url });
    if (seo.image.width) out.push({ kind: "meta", property: "og:image:width", content: String(seo.image.width) });
    if (seo.image.height) out.push({ kind: "meta", property: "og:image:height", content: String(seo.image.height) });
    if (seo.image.alt) out.push({ kind: "meta", property: "og:image:alt", content: seo.image.alt });
  }
  out.push({ kind: "meta", name: "twitter:card", content: seo.image ? "summary_large_image" : "summary" });
  if (seo.twitterSite) out.push({ kind: "meta", name: "twitter:site", content: seo.twitterSite });
  out.push({ kind: "meta", name: "twitter:title", content: seo.socialTitle });
  if (seo.socialDescription) out.push({ kind: "meta", name: "twitter:description", content: seo.socialDescription });
  if (seo.image) out.push({ kind: "meta", name: "twitter:image", content: seo.image.url });
  for (const data of seo.jsonLd) out.push({ kind: "jsonld", data });
  return out;
}

const attr = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** JSON for a <script> body: "</script>" and comment openers can't end the element early. */
export function scriptJson(data: unknown, space?: number): string {
  return JSON.stringify(data, null, space).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

/** The head's tags as HTML, one per line, indented. */
export function headHtml(tags: HeadTag[], indent = "    "): string {
  return tags
    .map((tag) => {
      if (tag.kind === "title") return `${indent}<title>${attr(tag.text)}</title>`;
      if (tag.kind === "meta")
        return `${indent}<meta ${tag.name ? `name="${attr(tag.name)}"` : `property="${attr(tag.property ?? "")}"`} content="${attr(tag.content)}">`;
      if (tag.kind === "link") return `${indent}<link rel="${attr(tag.rel)}" href="${attr(tag.href)}">`;
      return `${indent}<script type="application/ld+json">${scriptJson(tag.data)}</script>`;
    })
    .join("\n");
}

// ---- React frameworks ----

const literal = (value: unknown) => JSON.stringify(value);

function objectCode(value: unknown, depth: number): string {
  if (value === null || typeof value !== "object") return literal(value);
  const pad = "  ".repeat(depth + 1);
  const end = "  ".repeat(depth);
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    return `[\n${value.map((item) => `${pad}${objectCode(item, depth + 1)},`).join("\n")}\n${end}]`;
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  if (!entries.length) return "{}";
  return `{\n${entries
    .map(([key, v]) => `${pad}${/^[A-Za-z_$][\w$]*$/.test(key) ? key : literal(key)}: ${objectCode(v, depth + 1)},`)
    .join("\n")}\n${end}}`;
}

/** Next.js App Router metadata: `metadata` and `viewport` exports, and the JSON-LD the page renders. */
export function nextMetadataCode(seo: ResolvedSeo, options: { themeColor?: string } = {}): string {
  const metadata: Record<string, unknown> = { title: seo.title };
  if (seo.description) metadata.description = seo.description;
  if (seo.canonical) metadata.alternates = { canonical: seo.canonical };
  if (seo.robots)
    metadata.robots = { index: !seo.robots.includes("noindex"), follow: !seo.robots.includes("nofollow") };
  if (seo.favicon) metadata.icons = { icon: seo.favicon };
  const image = seo.image
    ? { url: seo.image.url, width: seo.image.width, height: seo.image.height, alt: seo.image.alt }
    : undefined;
  metadata.openGraph = {
    type: "website",
    title: seo.socialTitle,
    description: seo.socialDescription || undefined,
    url: seo.canonical || undefined,
    siteName: seo.siteName || undefined,
    images: image ? [image] : undefined,
  };
  metadata.twitter = {
    card: image ? "summary_large_image" : "summary",
    site: seo.twitterSite || undefined,
    title: seo.socialTitle,
    description: seo.socialDescription || undefined,
    images: image ? [image.url] : undefined,
  };
  const theme = options.themeColor ?? seo.themeColor;
  const lines = [
    `import type { Metadata${theme ? ", Viewport" : ""} } from "next";`,
    "",
    `export const metadata: Metadata = ${objectCode(metadata, 0)};`,
  ];
  if (theme) lines.push("", `export const viewport: Viewport = ${objectCode({ themeColor: theme }, 0)};`);
  return lines.join("\n");
}

/** TanStack Start (TanStack Router) head: the route option's meta, links and scripts. */
export function tanstackHeadCode(seo: ResolvedSeo, options: { themeColor?: string } = {}): string {
  const meta: Record<string, string>[] = [];
  const links: Record<string, string>[] = [];
  const scripts: Record<string, string>[] = [];
  for (const tag of headTags(seo, options)) {
    if (tag.kind === "title") meta.push({ title: tag.text });
    else if (tag.kind === "meta")
      meta.push(
        tag.name ? { name: tag.name, content: tag.content } : { property: tag.property ?? "", content: tag.content },
      );
    else if (tag.kind === "link") links.push({ rel: tag.rel, href: tag.href });
    else scripts.push({ type: "application/ld+json", children: JSON.stringify(tag.data) });
  }
  const head: Record<string, unknown> = { meta };
  if (links.length) head.links = links;
  if (scripts.length) head.scripts = scripts;
  return objectCode(head, 1);
}

export type MetadataFramework = "next" | "tanstack";

/**
 * Copied React with the page's head: imports lifted to the top, the head as the framework wants it, and the markup
 * as the page component. `code` is what Copy as React or Tailwind makes (component definitions, then the JSX).
 */
export function withPageMetadata(
  code: string,
  seo: ResolvedSeo,
  framework: MetadataFramework,
  options: { themeColor?: string; componentName?: string; pageCss?: string } = {},
): string {
  let lines = code.replace(/\n+$/, "").split("\n");
  // The page's base stylesheet (tokens and a reset, seo-code.ts), rendered first so the page draws as designed.
  const pageStyles = options.pageCss
    ? `// The file's tokens, and what browsers draw differently from the canvas undone (at zero specificity, so the\n// app's own styles win).\nconst pageStyles = \`\n${options.pageCss.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${")}\n\`;`
    : "";
  // Code that is a component already (a responsive design's, responsive-code.ts) becomes a definition the page
  // renders, so the page module has one default export and one head.
  const component = lines.map((line) => /^export default function (\w+)\(/.exec(line)?.[1]).find(Boolean);
  if (component) {
    lines = [...lines.map((line) => line.replace(/^export default function /, "function ")), `<${component} />`];
  }
  const imports = lines.filter((line) => /^import\s/.test(line));
  const rest = lines.filter((line) => !/^import\s/.test(line));
  // Definitions (component functions, a stylesheet constant) come first and end at a closing brace or semicolon at
  // the left margin; the markup is what follows, maybe wrapped in parentheses as get_jsx writes it.
  let end = -1;
  rest.forEach((line, i) => {
    if (/^(}|.*;\s*$|`;)/.test(line) && !/^\s/.test(line)) end = i;
  });
  // The prototype's hover rules (prototype-code.ts) ask to be rendered once on the page: the page module is that
  // page, so it renders them and works as pasted.
  const hovers = rest.some((line) => line.startsWith("const prototypeStyles = `"));
  const definitions = rest
    .slice(0, end + 1)
    .join("\n")
    .replace(" Render <style>{prototypeStyles}</style> once on the page.", " The page renders them.")
    .trim();
  let markupLines = rest.slice(end + 1);
  const joined = markupLines.join("\n").trim();
  if (joined.startsWith("(") && joined.endsWith(")")) markupLines = joined.slice(1, -1).split("\n");
  const margin = Math.min(
    ...markupLines.filter((line) => line.trim()).map((line) => /^\s*/.exec(line)?.[0].length ?? 0),
  );
  const markup = markupLines
    .map((line) => line.slice(Number.isFinite(margin) ? margin : 0))
    .join("\n")
    .trim();
  const name = options.componentName ?? (component === "Page" ? "PageRoute" : "Page");
  const jsonLd = seo.jsonLd.length
    ? `\n      <script\n        type="application/ld+json"\n        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\\\u003c") }}\n      />`
    : "";
  const styleTags = [pageStyles && "<style>{pageStyles}</style>", hovers && "<style>{prototypeStyles}</style>"];
  const body = [...styleTags.filter(Boolean), markup]
    .join("\n")
    .split("\n")
    .map((line) => `      ${line}`)
    .join("\n");
  const page =
    framework === "next" && jsonLd
      ? `function ${name}() {\n  return (\n    <>${jsonLd}\n${body}\n    </>\n  );\n}`
      : `function ${name}() {\n  return (\n    <>\n${body}\n    </>\n  );\n}`;
  const out: string[] = [];
  if (framework === "next") {
    const metadata = nextMetadataCode(seo, options);
    out.push(imports.length ? `${imports.join("\n")}\n${metadata}` : metadata);
    if (seo.jsonLd.length)
      out.push(`const jsonLd = ${objectCode(seo.jsonLd.length === 1 ? seo.jsonLd[0] : seo.jsonLd, 0)};`);
    if (pageStyles) out.push(pageStyles);
    if (definitions) out.push(definitions);
    out.push(`export default ${page}`);
    if (seo.lang) out.push(`// Set <html lang="${seo.lang}"> in the root layout.`);
  } else {
    out.push(['import { createFileRoute } from "@tanstack/react-router";', ...imports].join("\n"));
    out.push(
      `export const Route = createFileRoute(${literal(seo.path)})({\n  head: () => (${tanstackHeadCode(seo, options)}),\n  component: ${name},\n});`,
    );
    if (pageStyles) out.push(pageStyles);
    if (definitions) out.push(definitions);
    out.push(page);
    if (seo.lang) out.push(`// Set <html lang="${seo.lang}"> in the root route's shell.`);
  }
  return `${out.join("\n\n")}\n`;
}
