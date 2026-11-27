// Regenerates src/editor/font-catalog.json, the full Google Fonts list the font picker searches, from Google's
// public metadata (no API key). Run with: bun scripts/google-fonts.ts
//
// Each entry is [family, category, weights, italic], ordered by popularity. `weights` is "min..max" for a variable
// family (its wght axis) or a comma list for static ones, so the loader can ask the css2 API for exactly those.

import { writeFile } from "node:fs/promises";

type Family = {
  family: string;
  category: string;
  fonts: Record<string, unknown>;
  axes: { tag: string; min: number; max: number }[];
  popularity: number;
  isBrandFont?: boolean;
};

const CATEGORY: Record<string, string> = {
  "Sans Serif": "sans",
  Serif: "serif",
  Display: "display",
  Handwriting: "handwriting",
  Monospace: "mono",
};

const response = await fetch("https://fonts.google.com/metadata/fonts");
if (!response.ok) throw new Error(`Google Fonts metadata: ${response.status}`);
const { familyMetadataList } = (await response.json()) as { familyMetadataList: Family[] };

// Brand fonts (Google Sans and the like) are listed but not served by the css2 API.
const rows = familyMetadataList
  .filter((font) => !font.isBrandFont)
  .sort((a, b) => a.popularity - b.popularity)
  .map((font) => {
    const keys = Object.keys(font.fonts);
    const wght = font.axes.find((axis) => axis.tag === "wght");
    const weights = wght
      ? `${wght.min}..${wght.max}`
      : Array.from(new Set(keys.map((key) => Number.parseInt(key, 10)).filter(Number.isFinite)))
          .sort((a, b) => a - b)
          .join(",");
    const italic = keys.some((key) => key.endsWith("i")) ? 1 : 0;
    return [font.family, CATEGORY[font.category] ?? "sans", weights || "400", italic];
  });

const out = new URL("../src/editor/font-catalog.json", import.meta.url);
await writeFile(out, `${JSON.stringify(rows)}\n`);
console.log(`Wrote ${rows.length} families to ${out.pathname}`);
