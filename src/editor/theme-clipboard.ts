import { type CanvasDoc, cleanTokenName, escapeAttr, isTokenType, type Token, type TokenType } from "@straye/doc";

// File, Theme: Copy theme and Paste theme. A copied theme carries the tokens twice: as CSS custom
// properties (for code, and for pasting from anywhere that writes CSS variables) and, in the HTML flavour, as
// the controller's own list with each token's type, so a paste into another file is exact. Pasting CSS guesses each type
// from its Tailwind v4 namespace, then from its value.

const MARKER = "data-straye-theme";

type TokenInput = { name: string; type: TokenType; light: string; dark: string; description?: string };

/** The tokens as clipboard content: CSS as text, and the exact list inside the HTML. */
export function themeClipboard(tokens: Token[]): { html: string; text: string } {
  const light = tokens.map((token) => `  --${token.name}: ${token.light};`).join("\n");
  const darks = tokens.filter((token) => token.dark !== token.light);
  const dark = darks.map((token) => `  --${token.name}: ${token.dark};`).join("\n");
  const text = darks.length ? `:root {\n${light}\n}\n\n[data-theme="dark"] {\n${dark}\n}\n` : `:root {\n${light}\n}\n`;
  const list: TokenInput[] = tokens.map(({ name, type, light: l, dark: d, description }) => ({
    name,
    type,
    light: l,
    dark: d,
    ...(description ? { description } : {}),
  }));
  return { html: `<div ${MARKER}="${escapeAttr(JSON.stringify(list))}"></div><pre>${escapeAttr(text)}</pre>`, text };
}

/** Longest namespaces first, so font-weight- wins over font-. */
const NAMESPACES: [string, TokenType][] = [
  ["font-weight-", "fontWeight"],
  ["breakpoint-", "breakpoint"],
  ["container-", "container"],
  ["tracking-", "letterSpacing"],
  ["spacing-", "spacing"],
  ["leading-", "lineHeight"],
  ["opacity-", "opacity"],
  ["radius-", "radius"],
  ["color-", "color"],
  ["font-", "fontFamily"],
  ["text-", "fontSize"],
];

/** A token's type from its name's namespace, else from what its value looks like. */
export function guessTokenType(name: string, value: string): TokenType {
  for (const [prefix, type] of NAMESPACES) if (name.startsWith(prefix)) return type;
  const v = value.trim();
  if (/^(#|rgb|hsl|oklch|oklab|lab|lch|color\()/i.test(v)) return "color";
  if (/^\d+(\.\d+)?%$/.test(v)) return "opacity";
  if (/^[1-9]00$/.test(v)) return "fontWeight";
  if (/^-?\d*\.?\d+em$/.test(v)) return "letterSpacing";
  if (/^-?\d*\.?\d+(px|rem)$/.test(v)) return "spacing";
  return "fontFamily";
}

/** Custom properties in a CSS block's body. */
function declarations(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const match of body.matchAll(/--([\w-]+)\s*:\s*([^;]+);?/g))
    out.set(cleanTokenName(match[1] ?? ""), (match[2] ?? "").trim());
  return out;
}

/** A pasted theme: Straye's exact list when the HTML carries it, else the CSS variables in the text. */
export function parseTheme(content: { html: string; text: string }): TokenInput[] {
  const marked = new RegExp(`${MARKER}="([^"]*)"`).exec(content.html)?.[1];
  if (marked) {
    try {
      const list = JSON.parse(
        marked
          .replace(/&quot;/g, '"')
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&amp;/g, "&"),
      ) as TokenInput[];
      if (Array.isArray(list)) return list.filter((token) => token.name && isTokenType(token.type));
    } catch {
      // Fall through to the CSS.
    }
  }
  const css = content.text || content.html.replace(/<[^>]+>/g, " ");
  const light = new Map<string, string>();
  const dark = new Map<string, string>();
  // Blocks for the dark theme (a data-theme or .dark selector, or a dark media query); everything else is light.
  for (const match of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const selector = match[1] ?? "";
    const target = /dark/i.test(selector) ? dark : light;
    for (const [name, value] of declarations(match[2] ?? "")) target.set(name, value);
  }
  if (!light.size && !dark.size) for (const [name, value] of declarations(css)) light.set(name, value);
  const names = new Set([...light.keys(), ...dark.keys()]);
  return Array.from(names, (name) => {
    const l = light.get(name) ?? dark.get(name) ?? "";
    return { name, type: guessTokenType(name, l), light: l, dark: dark.get(name) ?? l };
  }).filter((token) => token.name && token.light);
}

/** Adds the pasted tokens: new names are created, existing ones take the pasted values. */
export function applyTheme(doc: CanvasDoc, tokens: TokenInput[]): { created: number; updated: number } {
  const fresh = tokens.filter((token) => !doc.token(token.name));
  const existing = tokens.filter((token) => doc.token(token.name));
  const { created } = doc.createTokens(fresh);
  if (existing.length)
    doc.setTokens(
      existing.map((token) => ({
        name: token.name,
        light: token.light,
        dark: token.dark,
        ...(token.description !== undefined ? { description: token.description } : {}),
      })),
    );
  return { created: created.length, updated: existing.length };
}
