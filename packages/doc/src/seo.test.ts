import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { CanvasDoc } from "./doc";
import { setPageSeo } from "./semantics-ops";
import {
  defaultSlug,
  headHtml,
  headTags,
  jsonLdPreset,
  normalizeSeo,
  pagePathOf,
  resolveSeo,
  scriptJson,
  withPageMetadata,
} from "./seo";
import { toHtmlDocument, withFrameMetadata } from "./seo-code";

function setup() {
  const doc = new CanvasDoc(new Y.Doc());
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId, { name: "Pricing", styles: { width: 1440, height: 900 } });
  return { doc, pageId, board };
}

const full = {
  title: "Northwind pricing, plans for every stage",
  description: "Three plans for founders: a launch site, a growth site and a studio retainer, all on a fixed price.",
  canonical: "https://northwind.studio/pricing",
  lang: "en",
  siteName: "Northwind",
  twitterSite: "northwind",
  themeColor: "#296FF0",
  favicon: "https://northwind.studio/favicon.png",
  socialImage: { url: "https://northwind.studio/og.png", width: 1200, height: 630, frameId: "f1" },
  jsonLd: [
    { preset: "Organization", json: '{"@context":"https://schema.org","@type":"Organization","name":"Northwind"}' },
  ],
};

describe("page SEO values", () => {
  it("normalizes, and refuses what would break the head", () => {
    expect(normalizeSeo({ title: "  Hi   there ", robots: "index", follow: true, twitterSite: "nw" })).toEqual({
      title: "Hi there",
      twitterSite: "@nw",
    });
    expect(normalizeSeo({ slug: "/blog/launch/" })).toEqual({ slug: "blog/launch" });
    expect(normalizeSeo({ slug: "blog//launch" })).toEqual({ slug: "blog/launch" });
    // A browser folds dot segments away before asking, so such a page could never be reached.
    expect(() => normalizeSeo({ slug: "a/./b" })).toThrow(/"\."/);
    expect(() => normalizeSeo({ slug: ".." })).toThrow(/"\."/);
    expect(normalizeSeo({ slug: "v1.2" })).toEqual({ slug: "v1.2" });
    expect(() => normalizeSeo({ canonical: "/pricing" })).toThrow(/full URL/);
    expect(() => normalizeSeo({ favicon: "javascript:alert(1)" })).toThrow(/script/);
    expect(() => normalizeSeo({ jsonLd: [{ preset: "Organization", json: "{nope" }] })).toThrow(/not valid JSON/);
    expect(() => normalizeSeo({ jsonLd: [{ preset: "Recipe", json: "{}" }] })).toThrow(/preset/);
    expect(() => normalizeSeo({ robots: "maybe" })).toThrow(/noindex/);
    expect(() => normalizeSeo({ keywords: "a, b" })).toThrow(/Unknown page SEO field/);
  });

  it("names pages the way prototype links do", () => {
    expect(defaultSlug("Home")).toBe("");
    expect(defaultSlug("About us")).toBe("about-us");
    expect(pagePathOf({ name: "Home" })).toBe("/");
    expect(pagePathOf({ name: "Pricing" })).toBe("/pricing");
    expect(pagePathOf({ name: "Pricing", seo: { slug: "plans" } })).toBe("/plans");
    // A slug stored before dot segments were refused reads as the address a browser would ask for.
    expect(pagePathOf({ name: "Dots", seo: { slug: "a/./b" } })).toBe("/a/b");
    expect(pagePathOf({ name: "Up", seo: { slug: ".." } })).toBe("/");
  });

  it("falls back to the frame name for the title and to search text for social cards", () => {
    const seo = resolveSeo({ name: "Pricing", seo: { description: "Plans." } });
    expect(seo).toMatchObject({ title: "Pricing", socialTitle: "Pricing", socialDescription: "Plans.", robots: null });
    expect(resolveSeo({ name: "x", seo: { robots: "noindex", follow: false } }).robots).toBe("noindex, nofollow");
  });

  it("stores on top-level frames only, merging and clearing fields", () => {
    const { doc, board } = setup();
    const [child] = doc.writeHtml("<div></div>", { parentId: board }) as [string];
    expect(() => setPageSeo(doc, child, { title: "x" })).toThrow(/top-level frame/);
    setPageSeo(doc, board, { title: "One", description: "Two" });
    setPageSeo(doc, board, { description: null, lang: "en" });
    expect(doc.node(board)?.seo).toEqual({ title: "One", lang: "en" });
    setPageSeo(doc, board, null);
    expect(doc.node(board)?.seo).toBeUndefined();
  });

  it("fills JSON-LD presets from the page", () => {
    const context = {
      name: "Pro plan",
      url: "https://n.studio/",
      description: "d",
      image: "https://n.studio/og.png",
      siteName: "Northwind",
    };
    expect(jsonLdPreset("Organization", context)).toMatchObject({ "@type": "Organization", name: "Northwind" });
    expect(jsonLdPreset("Product", context)).toMatchObject({
      "@type": "Product",
      name: "Pro plan",
      offers: { "@type": "Offer" },
    });
    expect(jsonLdPreset("FAQPage", context)).toMatchObject({
      "@type": "FAQPage",
      mainEntity: [{ "@type": "Question" }],
    });
    for (const preset of ["WebSite", "Article", "LocalBusiness"] as const)
      expect(jsonLdPreset(preset, context)["@type"]).toBe(preset);
  });
});

describe("head generation", () => {
  it("writes title, description, robots, canonical, social cards and JSON-LD", () => {
    const tags = headTags(resolveSeo({ name: "Pricing", seo: normalizeSeo({ ...full, robots: "noindex" }) }));
    const html = headHtml(tags, "");
    expect(html).toContain("<title>Northwind pricing, plans for every stage</title>");
    expect(html).toContain('<meta name="description" content="Three plans');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain('<link rel="canonical" href="https://northwind.studio/pricing">');
    expect(html).toContain('<meta name="theme-color" content="#296FF0">');
    expect(html).toContain('<link rel="icon" href="https://northwind.studio/favicon.png">');
    expect(html).toContain('<meta property="og:image" content="https://northwind.studio/og.png">');
    expect(html).toContain('<meta property="og:image:width" content="1200">');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain('<meta name="twitter:site" content="@northwind">');
    expect(html).toContain('<script type="application/ld+json">{"@context":"https://schema.org"');
  });

  it("draws a page's shader fills with the script it is given", () => {
    const { doc, board } = setup();
    const [hero, card] = doc.writeHtml(
      '<section layer-name="Hero section" style="height: 400px"></section><div layer-name="Card" style="height: 100px"></div>',
      { parentId: board },
    ) as [string, string];
    doc.setShader([hero, card], { shader: "mesh-gradient", params: { colors: ["#111111", "#296FF0"] } });
    const page = toHtmlDocument(doc, board, { shaderScript: "window.drawn = true;" });
    const canvases = page.match(
      /<canvas aria-hidden="true" data-straye-shader="[^"]*&quot;fragment&quot;:&quot;f1&quot;/g,
    );
    expect(canvases).toHaveLength(2);
    // One copy of the fragment shader for both, and the runtime once.
    expect(page.match(/<script type="application\/json" id="straye-fragments">\{"f1":"#version 300 es/g)).toHaveLength(
      1,
    );
    expect(page).toContain("<script>window.drawn = true;</script>");
    // Without the runtime there's nothing to draw them, so no canvas.
    expect(toHtmlDocument(doc, board)).not.toMatch(/<canvas|straye-fragments/);
  });

  it("can't be broken out of by a script tag in JSON-LD", () => {
    expect(scriptJson({ name: "</script><script>alert(1)</script>" })).not.toContain("</script>");
  });

  it("writes a whole page document with lang, head, tokens and the frame", () => {
    const { doc, board } = setup();
    doc.createTokens([{ name: "color-ink", type: "color", light: "#111111", dark: "#EEEEEE" }]);
    doc.writeHtml('<h1 style="color: var(--color-ink)">Plans</h1>', { parentId: board });
    setPageSeo(doc, board, { ...full, themeColor: "var(--color-ink)" });
    const page = toHtmlDocument(doc, board);
    expect(page.startsWith('<!DOCTYPE html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8">')).toBe(true);
    expect(page).toContain('<meta name="theme-color" content="#111111">');
    expect(page).toContain(":root { --color-ink: #111111; }");
    expect(page).toContain("@media (prefers-color-scheme: dark) { :root { --color-ink: #EEEEEE; } }");
    // Every page copies as classes and a stylesheet, with or without breakpoints.
    expect(page).toMatch(/<h1 class="[\w-]+">Plans<\/h1>/);
    expect(page).toMatch(/\.[\w-]+ \{[^}]*color: var\(--color-ink\);/);
    expect(page).not.toMatch(/\slayer-name=/);
    expect(page.trimEnd().endsWith("</html>")).toBe(true);
  });
});

describe("React metadata", () => {
  const code =
    'import { MeshGradient } from "@paper-design/shaders-react";\n\nfunction Card() {\n  return <div />;\n}\n\n<main>\n  <Card />\n</main>\n';

  it("writes a Next.js page module with metadata, viewport and JSON-LD", () => {
    const out = withPageMetadata(code, resolveSeo({ name: "Pricing", seo: normalizeSeo(full) }), "next");
    expect(out.indexOf("import { MeshGradient }")).toBeLessThan(out.indexOf("export const metadata"));
    expect(out).toContain('import type { Metadata, Viewport } from "next";');
    expect(out).toContain('title: "Northwind pricing, plans for every stage",');
    expect(out).toContain('canonical: "https://northwind.studio/pricing",');
    expect(out).toContain('card: "summary_large_image",');
    expect(out).toContain('export const viewport: Viewport = {\n  themeColor: "#296FF0",\n};');
    expect(out).toContain("const jsonLd = {");
    expect(out).toContain('type="application/ld+json"');
    expect(out).toContain("function Card()");
    expect(out).toContain("export default function Page() {");
    expect(out).toContain("        <Card />");
  });

  it("writes a TanStack Start route with a head option", () => {
    const { doc, board } = setup();
    setPageSeo(doc, board, full);
    const out = withFrameMetadata(doc, board, code, "tanstack");
    expect(out).toContain('import { createFileRoute } from "@tanstack/react-router";');
    expect(out).toContain('export const Route = createFileRoute("/pricing")({');
    expect(out).toContain('title: "Northwind pricing, plans for every stage",');
    expect(out).toContain('property: "og:image",');
    expect(out).toContain('rel: "canonical",');
    expect(out).toContain('type: "application/ld+json",');
    expect(out).toContain("component: Page,");
  });
});
