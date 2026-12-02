// Renders the page modules (site/src/pages, from assemble.ts) to static HTML in site/dist, one folder per route.
// Each page holds both of its artboards, desktop and phone, and CSS shows the one that fits the screen. Buttons and
// nav items become links by their text (LINKS). Run: bun site/scripts/build.ts
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Window } from "happy-dom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CLIENT, type DocPage, CSS as INTERACTIVE_CSS, interact, slugify } from "./interact";

const root = new URL("../", import.meta.url).pathname;
const APP = "https://app.straye.dev";
const REPO = "https://github.com/Pallo-Studio/straye";

type Route = { path: string; desktop: string; phone: string; title: string; description: string; doc?: DocPage };
const ROUTES: Route[] = [
  {
    path: "/",
    desktop: "home--home",
    phone: "home--home-phone",
    title: "Straye: the open-source Paper alternative",
    description:
      "Design on a real HTML canvas with your team and your agents. Host it yourself for free, or let us run it for $12 an editor.",
  },
  {
    path: "/pricing",
    desktop: "pricing--pricing",
    phone: "pricing--pricing-phone",
    title: "Pricing | Straye",
    description: "Free for two editors. Pro is $12 an editor a month, Agency $20. Viewers are always free.",
  },
  {
    path: "/self-host",
    desktop: "self-host--self-host",
    phone: "self-host--self-host-phone",
    title: "Self-host | Straye",
    description: "Run Straye on your own machine with docker compose: free and open source under the AGPL-3.0.",
  },
  {
    path: "/contact",
    desktop: "contact--contact",
    phone: "contact--contact-phone",
    title: "Contact | Straye",
    description: "Questions about Straye, billing or self-hosting? Talk to us.",
  },
  {
    path: "/privacy",
    desktop: "privacy--privacy",
    phone: "privacy--privacy-phone",
    title: "Privacy | Straye",
    description: "How Straye handles your data.",
  },
  {
    path: "/terms",
    desktop: "terms--terms",
    phone: "terms--terms-phone",
    title: "Terms | Straye",
    description: "The terms for using Straye.",
  },
  {
    path: "/licence",
    desktop: "licence--licence",
    phone: "licence--phone",
    title: "Licence | Straye",
    description: "Straye is open source under the AGPL-3.0, with a separately licensed ee/ directory.",
  },
  {
    path: "/changelog",
    desktop: "changelog--changelog",
    phone: "changelog--phone",
    title: "Changelog | Straye",
    description: "What's new in Straye.",
  },

  {
    path: "/404",
    desktop: "auth-404--404",
    phone: "auth-404--phone",
    title: "Page not found | Straye",
    description: "That page doesn't exist.",
  },
];

/** The docs, one page per topic (site/docs/*.md, in sidebar order): the first is /docs, the rest /docs/<slug>. */
const DOCS: DocPage[] = readdirSync(`${root}docs`)
  .filter((file) => file.endsWith(".md"))
  .sort()
  .map((file, i) => {
    const text = readFileSync(`${root}docs/${file}`, "utf8");
    const [, head = "", body = ""] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
    const meta = Object.fromEntries(
      head.split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()]),
    );
    const slug = slugify(meta.title ?? file);
    return {
      slug,
      path: i === 0 ? "/docs" : `/docs/${slug}`,
      section: meta.section ?? "",
      title: meta.title ?? "",
      lede: meta.lede ?? "",
      body,
    };
  });
for (const doc of DOCS)
  ROUTES.splice(ROUTES.length - 1, 0, {
    path: doc.path,
    desktop: "docs--docs",
    phone: "docs--phone",
    title: `${doc.title} | Straye docs`,
    description: doc.lede,
    doc,
  });

/** Where a button or nav item with this exact text goes. Text with no entry stays as designed, not a link. */
const LINKS: Record<string, string> = {
  "Sign in": `${APP}/sign-in`,
  "Start free": `${APP}/sign-up`,
  "Start designing free": `${APP}/sign-up`,
  "Get Pro": `${APP}/sign-up`,
  "Get Agency": `${APP}/sign-up`,
  "Create account": `${APP}/sign-up`,
  "See pricing": "/pricing",
  "Back to home": "/",
  "Read the docs": "/docs",
  Pricing: "/pricing",
  Product: "/",
  Features: "/",
  Straye: "/",
  "straye.dev": "/",
  Agents: "/docs",
  Docs: "/docs",
  "Self-host": "/self-host",
  "Self-host guide": "/self-host",
  "Self-host on GitHub": REPO,
  "Get it on GitHub": REPO,
  "Read the guide": "/self-host",
  "Self-host, free under AGPL-3.0": "/self-host",
  Changelog: "/changelog",
  Contact: "/contact",
  "Talk to us": "/contact",
  Privacy: "/privacy",
  Terms: "/terms",
  Licence: "/licence",
  "Open source": "/licence",
  "Pallo Studio": "https://pallo.studio",
};

const tokens = JSON.parse(readFileSync(`${root}export/tokens.json`, "utf8")) as { name: string; value: string }[];
const CSS = `:root{${tokens.map((t) => `${t.name}:${/^--font-/.test(t.name) ? `"${t.value}"` : t.value}`).join(";")}}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:var(--color-canvas);color:var(--color-text);font-family:"Geist",system-ui,sans-serif;-webkit-font-smoothing:antialiased;overflow-x:hidden}
p,h1,h2,h3,h4,ul,ol,figure{margin:0;padding:0}
ul,ol{list-style:none}
button{font:inherit;color:inherit;cursor:pointer}
a{color:inherit;text-decoration:none}
a[data-link]:hover{opacity:.82}
.layout-phone{display:none}
/* The phone artboards hide the nav's links and Sign in on their nav instances (only the logo and Start free show);
   the export keeps every layer of the component, so the phone nav is narrowed here. */
.layout-phone [data-component=SiteNav] ul,.layout-phone [data-component=SiteNav] a[href$="/sign-in"]{display:none!important}
.layout-phone [data-component=SiteNav]>*{width:auto!important}
/* Their footer instances stack the brand above the three link columns. */
.layout-phone [data-component=SiteFooter]>div:first-child{flex-direction:column!important;gap:32px!important}
.layout-phone [data-component=SiteFooter]>div:first-child>div:last-child{gap:4px!important}
/* The plan cards' buttons: Free's is the outline button and Agency's the black one on the canvas (instance overrides
   the export drops); both are the design's own button styles. */
[data-component=PlanCard] a[data-link="Start free"]{background:linear-gradient(180deg,#ffffff,#f7f7f7)!important;box-shadow:0 0 0 1px #E4E4E7,0 1px 2px rgba(40,40,40,0.08)!important}
[data-component=PlanCard] a[data-link="Start free"] span{color:var(--color-text)!important}
[data-component=PlanCard] a[data-link="Get Agency"]{background:linear-gradient(180deg,#3a3a3a -30%,#1d1d1d 50%)!important;box-shadow:0 0 0 1px #1d1d1d,0 1px 2px rgba(0,0,0,0.2),inset 0 1px 0 rgba(255,255,255,0.12)!important}
@media (max-width:1219px){.layout-desktop{display:none}.layout-phone{display:block}}`;

/** Turns the element holding exactly `text` (grown to its widest wrapper that holds nothing else) into a link. */
// biome-ignore lint/suspicious/noExplicitAny: happy-dom's document.
function link(document: any) {
  const all = [...document.body.querySelectorAll("*")];
  for (const element of all) {
    const text = element.textContent?.trim() ?? "";
    const href = LINKS[text];
    if (!href || element.children.length) continue;
    if (element.closest("a, [data-nolink], form")) continue;
    // The button or pill around the text, not just the text: the widest ancestor that holds this text alone.
    let target = element;
    while (
      target.parentElement &&
      target.parentElement !== document.body &&
      target.parentElement.textContent?.trim() === text &&
      !target.parentElement.closest("a")
    )
      target = target.parentElement;
    const anchor = document.createElement("a");
    anchor.setAttribute("href", href);
    anchor.setAttribute("data-link", text);
    for (const attribute of [...target.attributes])
      if (attribute.name !== "type") anchor.setAttribute(attribute.name, attribute.value);
    anchor.innerHTML = target.innerHTML;
    target.replaceWith(anchor);
  }
}

/** A route's social card: public/og/<slug>.png, made by scripts/og.mjs from og.json. */
const ogSlug = (path: string) => (path === "/" ? "home" : path.slice(1).replace(/\//g, "-"));

function page(route: Route, body: string): string {
  const url = `https://straye.dev${route.path === "/" ? "" : route.path}`;
  const card = existsSync(`${root}public/og/${ogSlug(route.path)}.png`) ? ogSlug(route.path) : "home";
  const image = `https://straye.dev/og/${card}.png`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${route.title}</title>
<meta name="description" content="${route.description}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Straye">
<meta property="og:title" content="${route.title}">
<meta property="og:description" content="${route.description}">
<meta property="og:url" content="${url}">
<meta property="og:locale" content="en_GB">
<meta property="og:image" content="${image}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${route.title}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${route.title}">
<meta name="twitter:description" content="${route.description}">
<meta name="twitter:image" content="${image}">
<meta name="twitter:image:alt" content="${route.title}">
<meta name="theme-color" content="#296FF0">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@100..900&family=Geist+Mono:wght@100..900&display=swap" rel="stylesheet">
<style>${CSS}${INTERACTIVE_CSS}</style>
</head>
<body>
${body}
<script>${CLIENT}</script>
</body>
</html>
`;
}

const dist = `${root}dist`;
// Emptied rather than removed, so a dev server watching the folder keeps it.
mkdirSync(dist, { recursive: true });
for (const name of readdirSync(dist)) rmSync(`${dist}/${name}`, { recursive: true, force: true });
for (const route of ROUTES) {
  const render = async (slug: string) => {
    const module = (await import(`${root}src/pages/${slug}.tsx`)) as { default: () => unknown };
    return renderToStaticMarkup(createElement(module.default as never));
  };
  // Both layouts in one document: the working parts go in first (interact.ts), then links by text.
  const window = new Window();
  const document = window.document;
  document.body.innerHTML = `<div class="layout-desktop">${await render(route.desktop)}</div><div class="layout-phone">${await render(route.phone)}</div>`;
  interact(document, { path: route.path, ...(route.doc ? { doc: route.doc, docs: DOCS } : {}) });
  link(document);
  const html = page(route, document.body.innerHTML);
  window.close();
  // pricing.html rather than pricing/index.html: Workers Static Assets serves it at /pricing with no redirect.
  const out = route.path === "/" ? `${dist}/index.html` : `${dist}${route.path}.html`;
  mkdirSync(out.slice(0, out.lastIndexOf("/")), { recursive: true });
  writeFileSync(out, html);
  console.log(`${route.path} -> ${out.slice(root.length)} (${Math.round(html.length / 1024)} KB)`);
}
// The pages' titles and descriptions, for the social card renderer (scripts/og.mjs).
writeFileSync(
  `${root}og.json`,
  `${JSON.stringify(
    ROUTES.filter((r) => r.path !== "/404").map((r) => ({
      slug: ogSlug(r.path),
      title: r.path === "/" ? "The open-source Paper alternative" : r.title.replace(/ \| Straye( docs)?$/, ""),
      eyebrow: r.doc ? `Docs · ${r.doc.section}` : "",
      description: r.description,
    })),
    null,
    2,
  )}\n`,
);
// Site-only files (the social cards): public/ as it is.
cpSync(`${root}public`, dist, { recursive: true });
for (const file of ["favicon.svg", "favicon-32.png", "apple-touch-icon.png"])
  copyFileSync(`${root}../public/${file}`, `${dist}/${file}`);
writeFileSync(`${dist}/robots.txt`, "User-agent: *\nAllow: /\nSitemap: https://straye.dev/sitemap.xml\n");
writeFileSync(
  `${dist}/sitemap.xml`,
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${ROUTES.filter(
    (r) => r.path !== "/404",
  )
    .map((r) => `  <url><loc>https://straye.dev${r.path === "/" ? "/" : r.path}</loc></url>`)
    .join("\n")}\n</urlset>\n`,
);
