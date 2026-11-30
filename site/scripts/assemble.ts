// Turns the canvas exports (site/export, from export.ts and instances.ts) into page modules (site/src/pages).
//
// The canvas's JSX export writes a page's components as empty stubs, and an instance as a bare `<Name />`, so every
// instance would show the main component's content. Here each stub gets the component's real body (from whichever
// export has it, usually the Components page), every text the component writes becomes overridable by position, and
// each instance is given the texts it holds on the canvas (instances.txt), so three plan cards stay Free, Pro and
// Agency. Run: bun site/scripts/assemble.ts
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url).pathname;
const index = JSON.parse(readFileSync(`${root}export/index.json`, "utf8")) as {
  page: string;
  id: string;
  name: string;
  width: number;
  file: string;
}[];

/** `function Name({ style }: NameProps) { return ( BODY ); }` blocks, with their props types. */
const DEFINITION =
  /type (\w+)Props = \{[^}]*\};\s*function (\w+)\(\{ style \}: \w+Props\) \{\s*return \(\n([\s\S]*?)\n {2}\);\n\}/g;

const bodies = new Map<string, string>();
const sources = (file: string) => readFileSync(`${root}export/${file}`, "utf8");
// The Components page first: its bodies are the masters. A page that defines a component (CTA band on Home) fills gaps.
for (const entry of [...index].sort((a, b) => Number(b.page === "components") - Number(a.page === "components"))) {
  for (const match of sources(entry.file).matchAll(DEFINITION)) {
    const [, , name, body] = match as unknown as [string, string, string, string];
    if (body.trim() && !bodies.has(name)) bodies.set(name, body);
  }
}

/** Every icon any export imports, by module: component bodies come from other exports than the page's own. */
const iconImports = new Map<string, Set<string>>();
for (const entry of index)
  for (const match of sources(entry.file).matchAll(/^import \{([^}]*)\} from "([^"]+)";$/gm)) {
    const names = iconImports.get(match[2] as string) ?? new Set<string>();
    for (const name of (match[1] as string).split(",")) if (name.trim()) names.add(name.trim());
    iconImports.set(match[2] as string, names);
  }
const IMPORTS = [...iconImports].map(
  ([module, names]) => `import { ${[...names].sort().join(", ")} } from "${module}";\n`,
);

const TEXT = />([^<>{}]*[^<>{}\s][^<>{}]*)</g;
// A component tag, not one written inside a string (a code sample on the page quotes `<PlanCard plan=\"Pro\" />`).
const TAG = (names: string[]) => new RegExp(`<(${names.join("|")})\\b([^>\\\\]*?)/>`, "g");
const components = [...bodies.keys()];

/** The texts a component writes, in order, with nested components' texts in their place. */
function flatTexts(name: string, seen = new Set<string>()): { own: boolean; text: string }[] {
  const body = bodies.get(name) ?? "";
  if (seen.has(name)) return [];
  const out: { own: boolean; text: string }[] = [];
  const tokens = new RegExp(`${TEXT.source}|<(${components.join("|")})\\b[^>]*/>`, "g");
  for (const token of body.matchAll(tokens)) {
    if (token[1] !== undefined) out.push({ own: true, text: token[1] });
    else
      for (const nested of flatTexts(token[2] as string, new Set([...seen, name]))) out.push({ ...nested, own: false });
  }
  return out;
}

/** A component's definition with each text it writes swapped for `texts[i] ?? default`. */
function definition(name: string): string {
  let position = 0;
  const body = (bodies.get(name) ?? "").replace(TEXT, (_whole, text: string) => {
    const i = position++;
    return `>{pick(texts, ${i}, ${JSON.stringify(text)})}<`;
  });
  // The root carries the component's name, for the few fixes the export can't express (build.ts CSS).
  const tagged = body.replace(/^(\s*<[a-z]+)/, `$1 data-component="${name}"`);
  return `function ${name}({ style, texts }: { style?: CSSProperties; texts?: (string | undefined)[] }) {\n  return (\n${tagged}\n  );\n}\n`;
}

/** Texts held by each instance on an artboard, in tree order, from instances.txt. */
const held = new Map<string, string[][]>();
let artboard = "";
for (const line of readFileSync(`${root}export/instances.txt`, "utf8").split("\n")) {
  if (line.startsWith("## ")) {
    artboard = line.slice(3).trim();
    held.set(artboard, []);
  } else if (line.includes(" :: ")) held.get(artboard)?.push(JSON.parse(line.slice(line.indexOf(" :: ") + 4)));
}

mkdirSync(`${root}src/pages`, { recursive: true });
const report: string[] = [];
for (const entry of index.filter((item) => item.page !== "components")) {
  const source = sources(entry.file);
  const imports = IMPORTS;
  // The artboard's own markup: everything after the last definition, without its fixed width.
  const markup = source
    .replace(/^import [^\n]+\n/gm, "")
    .replace(DEFINITION, "")
    .replace(/^type \w+Props = \{[^}]*\};\s*/gm, "")
    .trim()
    .replace(/width: "(1440|390)px"/, 'width: "100%"');
  const instances = held.get(entry.id) ?? [];
  // Tags and instances are both in page order, but a main component placed on the page (Home's CTA band) is a tag
  // with no instance: each tag takes the next instance holding as many texts as the component writes.
  let next = 0;
  let n = 0;
  let mismatched = 0;
  const page = markup.replace(TAG(components), (whole, name: string, attributes: string) => {
    n++;
    const flat = flatTexts(name);
    let at = next;
    while (at < instances.length && instances[at]?.length !== flat.length) at++;
    const texts = instances[at];
    if (!texts) {
      mismatched++;
      return whole;
    }
    next = at + 1;
    const own = flat.flatMap((item, i) => (item.own ? [texts[i] === item.text ? undefined : texts[i]] : []));
    if (own.every((text) => text === undefined)) return whole;
    return `<${name}${attributes} texts={${JSON.stringify(own)}} />`;
  });
  // Every component the page uses, with the ones they use in turn.
  const used = new Set<string>();
  const visit = (text: string) => {
    for (const match of text.matchAll(TAG(components)))
      if (!used.has(match[1] as string)) {
        used.add(match[1] as string);
        visit(bodies.get(match[1] as string) ?? "");
      }
  };
  visit(page);
  const imported = new Set(
    imports.flatMap((line) => (/\{([^}]*)\}/.exec(line)?.[1] ?? "").split(",").map((s) => s.trim())),
  );
  const missing = [
    ...new Set(
      [...[page, ...[...used].map((name) => bodies.get(name) ?? "")].join("\n").matchAll(/<([A-Z]\w+)\b/g)]
        .map((m) => m[1] as string)
        .filter((name) => !bodies.has(name) && !imported.has(name)),
    ),
  ];
  const slug = entry.file.replace(/\.jsx\.txt$/, "");
  writeFileSync(
    `${root}src/pages/${slug}.tsx`,
    `// Generated by site/scripts/assemble.ts from the canvas export ${entry.file}. Don't edit: re-export instead.
/* biome-ignore-all lint: generated from the design */
import type { CSSProperties } from "react";
${imports.join("")}
const pick = (texts: (string | undefined)[] | undefined, i: number, text: string) => texts?.[i] ?? text;

${[...used].map(definition).join("\n")}
export default function Page() {
  return (
${page}
  );
}
`,
  );
  report.push(
    `${slug}: ${n} instances, ${instances.length} on canvas, ${mismatched} without overrides applied${missing.length ? `, unresolved ${missing.join(",")}` : ""}`,
  );
}
console.log(report.join("\n"));
