// Builds the icon library's data (src/lib/icons/data/*.json) from the icon packages, so the editor and the MCP
// server search and insert icons without shipping any package's code. Run after updating lucide-static,
// @hugeicons/core-free-icons, @tabler/icons or @iconify-json/reicon:
//
//   bun scripts/icon-data.ts
//
// Each file holds one set: its licence and package, then one row per icon, [name, search words, React component,
// inner SVG markup]. Lucide's and Tabler's words are their own tags; Hugeicons' are the aliases its package exports
// each icon under; Reicon's are its categories.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const root = join(import.meta.dirname, "..");
const out = join(root, "src", "lib", "icons", "data");

type Element = [string, Record<string, string | number>];

const kebab = (name: string) => name.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`);
const escapeAttr = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function markup(elements: Element[], drop: (name: string, value: string | number) => boolean): string {
  return elements
    .map(([tag, attrs]) => {
      const parts = Object.entries(attrs)
        .filter(([name, value]) => name !== "key" && !drop(name, value))
        .map(([name, value]) => `${kebab(name)}="${escapeAttr(String(value))}"`);
      return `<${tag}${parts.length ? ` ${parts.join(" ")}` : ""}/>`;
    })
    .join("");
}

/** lucide-react's own naming: "arrow-down-0-1" is ArrowDown01. */
const lucideComponent = (name: string) =>
  name
    .split(/[-_\s]+/)
    .map((part) => (part ? part[0]?.toUpperCase() + part.slice(1) : ""))
    .join("");

function lucide() {
  const base = dirname(require.resolve("lucide-static/package.json"));
  const pkg = JSON.parse(readFileSync(join(base, "package.json"), "utf8")) as { version: string };
  const nodes = JSON.parse(readFileSync(join(base, "icon-nodes.json"), "utf8")) as Record<string, Element[]>;
  const tags = JSON.parse(readFileSync(join(base, "tags.json"), "utf8")) as Record<string, string[]>;
  const icons = Object.keys(nodes)
    .sort()
    .map((name) => [
      name,
      [...new Set((tags[name] ?? []).map((tag) => tag.toLowerCase()))].join(" "),
      lucideComponent(name),
      markup(nodes[name] ?? [], () => false),
    ]);
  return {
    set: "lucide",
    label: "Lucide",
    version: pkg.version,
    license: "ISC",
    package: "lucide-react",
    strokeWidth: 2,
    icons,
  };
}

async function hugeicons() {
  const base = dirname(require.resolve("@hugeicons/core-free-icons/package.json"));
  const pkg = JSON.parse(readFileSync(join(base, "package.json"), "utf8")) as { version: string };
  const index = readFileSync(join(base, "dist", "esm", "index.js"), "utf8");
  const module = (await import("@hugeicons/core-free-icons")) as unknown as Record<string, Element[]>;
  const rows: string[][] = [];
  // export { default as Braces, default as FirstBracketIcon } from './FirstBracketIcon.js';
  for (const match of index.matchAll(/export \{([^}]+)\} from '\.\/(\w+)\.js';/g)) {
    const file = match[2] as string;
    const names = [...(match[1] as string).matchAll(/default as (\w+)/g)].map((m) => m[1] as string);
    const component = names.includes(file) ? file : (names.find((name) => name.endsWith("Icon")) ?? file);
    const elements = module[component];
    if (!Array.isArray(elements)) continue;
    const name = kebab(component.replace(/Icon$/, ""))
      .replace(/^-/, "")
      .replace(/(\D)(\d)/g, "$1-$2");
    const aliases = names
      .filter((alias) => alias !== component && !alias.endsWith("FreeIcons") && !alias.endsWith("Icon"))
      .map((alias) => kebab(alias).replace(/^-/, "").replace(/-/g, " "));
    // The root strokes in currentColor like Lucide's, so each element's own stroke="currentColor" goes; the few
    // filled shapes that draw no stroke say so. Coordinates keep three decimals (a thousandth of a 24 px grid).
    const body = markup(
      elements.map(([tag, attrs]) => [tag, "stroke" in attrs ? attrs : { ...attrs, stroke: "none" }] as Element),
      (attr, value) =>
        attr === "strokeWidth" ||
        attr === "strokeLinecap" ||
        attr === "strokeLinejoin" ||
        (attr === "stroke" && value === "currentColor") ||
        (attr === "opacity" && value === "1"),
    ).replace(/-?\d*\.\d{4,}(e-?\d+)?/g, (number) => String(Number(Number(number).toFixed(3))));
    rows.push([name, [...new Set(aliases)].join(" "), component, body]);
  }
  rows.sort((a, b) => (a[0] as string).localeCompare(b[0] as string));
  return {
    set: "hugeicons",
    label: "Hugeicons",
    version: pkg.version,
    license: "MIT",
    package: "@hugeicons/react",
    strokeWidth: 1.5,
    icons: rows,
  };
}

/** Tabler's outline set: elements like Lucide's, stroked from the root. @tabler/icons-react names them IconArrowUp. */
function tabler() {
  const base = dirname(require.resolve("@tabler/icons/package.json"));
  const pkg = JSON.parse(readFileSync(join(base, "package.json"), "utf8")) as { version: string };
  const nodes = JSON.parse(readFileSync(join(base, "tabler-nodes-outline.json"), "utf8")) as Record<string, Element[]>;
  const meta = JSON.parse(readFileSync(join(base, "icons.json"), "utf8")) as Record<
    string,
    { tags?: (string | number)[]; category?: string }
  >;
  const icons = Object.keys(nodes)
    .sort()
    .map((name) => [
      name,
      [...new Set([...(meta[name]?.tags ?? []), meta[name]?.category ?? ""].map((tag) => String(tag).toLowerCase()))]
        .filter(Boolean)
        .join(" "),
      `Icon${lucideComponent(name)}`,
      markup(nodes[name] ?? [], () => false),
    ]);
  return {
    set: "tabler",
    label: "Tabler",
    version: pkg.version,
    license: "MIT",
    package: "@tabler/icons-react",
    strokeWidth: 2,
    icons,
  };
}

/**
 * Reicon's outline weight, as reicon-react draws it (the Filled weight is a prop, which copied code would lose, so
 * it is left out), with its Iconify package's categories as search words. Most outlines are filled shapes with the
 * stroke baked in, so the set is `filled`: the SVG root fills in currentColor (@straye/doc iconSvg).
 */
function reicon() {
  const base = dirname(require.resolve("reicon-react/package.json"));
  const pkg = JSON.parse(readFileSync(join(base, "package.json"), "utf8")) as { version: string };
  const iconify = dirname(require.resolve("@iconify-json/reicon/package.json"));
  const categories = (
    JSON.parse(readFileSync(join(iconify, "metadata.json"), "utf8")) as { categories?: Record<string, string[]> }
  ).categories;
  const words = new Map<string, string[]>();
  for (const [category, names] of Object.entries(categories ?? {}))
    for (const name of names) words.set(name, [...(words.get(name) ?? []), category.toLowerCase()]);
  const rows: string[][] = [];
  for (const file of readdirSync(join(base, "icons")).filter((each) => each.endsWith(".js"))) {
    const source = readFileSync(join(base, "icons", file), "utf8");
    // const Archive2 = createIcon('Archive2', { O: `<g ...>...</g>`, F: `...` }); and @see .../icons/archive2
    const component = /createIcon\('(\w+)'/.exec(source)?.[1];
    const outline = /\bO: `([^`]*)`/.exec(source)?.[1];
    const name = /reicon\.dev\/icons\/([\w-]+)/.exec(source)?.[1];
    if (!component || !outline || !name) continue;
    const body = outline
      .replace(/\s*\n\s*/g, "")
      .replace(/^<g fill="currentColor">([\s\S]*)<\/g>$/, "$1")
      .replace(/-?\d*\.\d{4,}(e-?\d+)?/g, (number) => String(Number(Number(number).toFixed(3))));
    rows.push([name, (words.get(name) ?? []).join(" "), component, body]);
  }
  rows.sort((a, b) => (a[0] as string).localeCompare(b[0] as string));
  return {
    set: "reicon",
    label: "Reicon",
    version: pkg.version,
    license: "MIT",
    package: "reicon-react",
    strokeWidth: 1.5,
    icons: rows,
  };
}

for (const data of [lucide(), await hugeicons(), tabler(), reicon()]) {
  const file = join(out, `${data.set}.json`);
  const text = JSON.stringify(data);
  writeFileSync(file, `${text}\n`);
  console.log(`${data.set}: ${data.icons.length} icons, ${(text.length / 1024).toFixed(0)} KB -> ${file}`);
}
