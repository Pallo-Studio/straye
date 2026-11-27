// Fonts for the canvas: the full Google Fonts catalogue (font-catalog.json, loaded on first use), the team's
// uploaded fonts, and a loader that adds each Google family the canvas uses as one stylesheet, asking for exactly
// the weights the family has. Team fonts arrive as @font-face rules from TeamFonts (team-fonts.tsx) instead.

export type FontCategory = "sans" | "serif" | "mono" | "display" | "handwriting";

export type FontFamily = {
  name: string;
  category: FontCategory;
  /** A variable font's weight range. */
  range?: [number, number];
  /** A static font's weights. */
  weights?: number[];
  italic?: boolean;
};

/** A catalogue row: [family, category, "100..900" or "400,700", italic 0 or 1]. */
export type CatalogRow = [string, string, string, number];

export function parseCatalogRow([name, category, weights, italic]: CatalogRow): FontFamily {
  const font: FontFamily = { name, category: category as FontCategory, italic: italic === 1 };
  const range = /^(\d+)\.\.(\d+)$/.exec(weights);
  if (range) font.range = [Number(range[1]), Number(range[2])];
  else font.weights = weights.split(",").map(Number).filter(Number.isFinite);
  return font;
}

let catalog: FontFamily[] | null = null;
const byName = new Map<string, FontFamily>();
let catalogPending: Promise<FontFamily[]> | null = null;

/** The whole catalogue, most popular first. Loaded once, as its own chunk, the first time anything asks. */
export function loadCatalog(): Promise<FontFamily[]> {
  catalogPending ??= import("./font-catalog.json").then((module) => {
    const rows = (module.default ?? module) as unknown as CatalogRow[];
    catalog = rows.map(parseCatalogRow);
    for (const font of catalog) byName.set(font.name.toLowerCase(), font);
    return catalog;
  });
  return catalogPending;
}

/** The catalogue if it has loaded, else empty. */
export function catalogFonts(): FontFamily[] {
  return catalog ?? [];
}

/** Families shown before the catalogue has arrived, and the loader's guess for them. */
const COMMON: FontFamily[] = [
  { name: "Inter", category: "sans", range: [100, 900], italic: true },
  { name: "Geist", category: "sans", range: [100, 900], italic: true },
  { name: "Geist Mono", category: "mono", range: [100, 900], italic: true },
];

/** Fonts every browser has; never fetched. */
const SYSTEM = new Set([
  "arial",
  "helvetica",
  "helvetica neue",
  "georgia",
  "times new roman",
  "times",
  "courier new",
  "courier",
  "verdana",
  "tahoma",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "sans-serif",
  "serif",
  "monospace",
  "cursive",
  "inherit",
]);

export const WEIGHT_NAMES: Record<number, string> = {
  100: "Thin",
  200: "Extra light",
  300: "Light",
  400: "Regular",
  500: "Medium",
  600: "Semibold",
  700: "Bold",
  800: "Extra bold",
  900: "Black",
  1000: "Extra black",
};

export function findFont(name: string): FontFamily | undefined {
  const lower = name.toLowerCase();
  return byName.get(lower) ?? COMMON.find((font) => font.name.toLowerCase() === lower);
}

/** The weights a family offers, as the picker lists them: a team font's uploads, or the catalogue's. */
export function weightsOf(name: string): number[] {
  const team = teamFonts.filter((font) => font.family.toLowerCase() === name.toLowerCase());
  if (team.length) return Array.from(new Set(team.map((font) => font.weight))).sort((a, b) => a - b);
  const font = findFont(name);
  if (!font) return [100, 200, 300, 400, 500, 600, 700, 800, 900];
  if (!font.range) return font.weights?.length ? font.weights : [400];
  const out: number[] = [];
  for (let w = Math.ceil(font.range[0] / 100) * 100; w <= font.range[1]; w += 100) out.push(w);
  if (!out.length) out.push(font.range[0]);
  return out;
}

/** "'Inter', sans-serif" to "Inter". */
export function primaryFamily(value: string | undefined): string | null {
  if (!value) return null;
  const first = value
    .split(",")[0]
    ?.trim()
    .replace(/^["']|["']$/g, "");
  if (!first || first.startsWith("var(")) return null;
  return first;
}

/** Case-insensitive search over the catalogue: names that start with the query first, then the rest. */
export function searchFonts(fonts: FontFamily[], query: string, category?: FontCategory | null): FontFamily[] {
  const q = query.trim().toLowerCase();
  const pool = category ? fonts.filter((font) => font.category === category) : fonts;
  if (!q) return pool;
  const starts: FontFamily[] = [];
  const contains: FontFamily[] = [];
  for (const font of pool) {
    const name = font.name.toLowerCase();
    if (name.startsWith(q)) starts.push(font);
    else if (name.includes(q)) contains.push(font);
  }
  return [...starts, ...contains];
}

// ---- Team fonts ----

/** A font file the team uploaded: one weight and style of a family, served from R2. */
export type TeamFont = { id: string; family: string; weight: number; style: "normal" | "italic"; url: string };

let teamFonts: TeamFont[] = [];

export function setTeamFonts(list: TeamFont[]) {
  teamFonts = list;
}

/**
 * @font-face rules for team fonts. The editor puts them in the document; the MCP render page (no DOM, no React)
 * puts them in its own stylesheet, which is why they live here.
 */
export function fontFaceCss(fonts: Pick<TeamFont, "family" | "weight" | "style" | "url">[]): string {
  return fonts
    .map((font) => {
      const format = /\.woff2$/.test(font.url)
        ? "woff2"
        : /\.woff$/.test(font.url)
          ? "woff"
          : /\.otf$/.test(font.url)
            ? "opentype"
            : "truetype";
      return `@font-face{font-family:"${font.family.replace(/"/g, "")}";src:url("${font.url}") format("${format}");font-weight:${font.weight};font-style:${font.style};font-display:swap}`;
    })
    .join("\n");
}

export function getTeamFonts(): TeamFont[] {
  return teamFonts;
}

export function isTeamFamily(name: string): boolean {
  const lower = name.toLowerCase();
  return teamFonts.some((font) => font.family.toLowerCase() === lower);
}

/** The uploaded file that draws a family at a weight and style: the same style first, then the nearest weight. */
export function teamFontFile(family: string, weight: number, style: string): TeamFont | null {
  const lower = family.toLowerCase();
  const faces = teamFonts.filter((font) => font.family.toLowerCase() === lower);
  if (!faces.length) return null;
  const sameStyle = faces.filter((font) => font.style === style);
  const pool = sameStyle.length ? sameStyle : faces;
  return pool.reduce((best, font) => (Math.abs(font.weight - weight) < Math.abs(best.weight - weight) ? font : best));
}

// ---- Loading ----

/** The css2 URL for a family with every weight it has (and its italics, for variable families that have them). */
export function googleUrl(font: FontFamily | undefined, name: string): string {
  const family = encodeURIComponent(name).replace(/%20/g, "+");
  if (!font) return `https://fonts.googleapis.com/css2?family=${family}&display=swap`;
  if (font.range) {
    const range = `${font.range[0]}..${font.range[1]}`;
    return font.italic
      ? `https://fonts.googleapis.com/css2?family=${family}:ital,wght@0,${range};1,${range}&display=swap`
      : `https://fonts.googleapis.com/css2?family=${family}:wght@${range}&display=swap`;
  }
  const weights = font.weights?.length ? font.weights : [400];
  return `https://fonts.googleapis.com/css2?family=${family}:wght@${weights.join(";")}&display=swap`;
}

/** The Google Fonts stylesheet for a family, or null for a font every browser has. Used by the MCP render page. */
export function googleFontUrl(name: string): string | null {
  if (SYSTEM.has(name.toLowerCase())) return null;
  return googleUrl(findFont(name), findFont(name)?.name ?? name);
}
const loaded = new Map<string, HTMLLinkElement>();

/** Adds a stylesheet for each family not yet requested. Safe to call on every render. */
export function ensureFonts(families: Iterable<string>) {
  if (typeof document === "undefined") return;
  const pending: string[] = [];
  for (const name of families) {
    const key = name.toLowerCase();
    // Team fonts come in through their own @font-face rules (TeamFonts), never from Google.
    if (SYSTEM.has(key) || loaded.has(key) || isTeamFamily(name)) continue;
    const font = findFont(name);
    // Common families already have weight metadata. Only unfamiliar families wait for the catalogue.
    if (!font && !catalog) {
      pending.push(name);
      continue;
    }
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = googleUrl(font, font?.name ?? name);
    link.dataset.strayeFont = name;
    link.crossOrigin = "anonymous";
    document.head.appendChild(link);
    loaded.set(key, link);
  }
  if (pending.length)
    void loadCatalog()
      .then(() => ensureFonts(pending))
      .catch(() => {});
}

// ---- Picker previews ----

const previews = new Map<string, Promise<string | null>>();
let previewStyle: HTMLStyleElement | null = null;

/**
 * A tiny face for showing a family's name in its own font in the picker: css2 with `text=` returns just those
 * glyphs. It is renamed to "Straye preview <name>", so it can never stand in for the real family on the canvas.
 */
export function previewFamily(name: string): Promise<string | null> {
  let pending = previews.get(name);
  if (!pending) {
    const family = encodeURIComponent(name).replace(/%20/g, "+");
    const alias = `Straye preview ${name}`;
    pending = fetch(`https://fonts.googleapis.com/css2?family=${family}&text=${encodeURIComponent(name)}&display=swap`)
      .then((response) => (response.ok ? response.text() : ""))
      .then((css) => {
        if (!css) return null;
        previewStyle ??= Object.assign(document.createElement("style"), { id: "straye-font-previews" });
        if (!previewStyle.isConnected) document.head.appendChild(previewStyle);
        previewStyle.append(css.replace(/font-family:\s*['"][^'"]+['"]/g, `font-family: "${alias}"`));
        return alias;
      })
      .catch(() => null);
    previews.set(name, pending);
  }
  return pending;
}
