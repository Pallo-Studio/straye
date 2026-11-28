import { findFont, loadCatalog } from "../../../editor/fonts";
import type { RenderFont } from "./room-rpc";

// get_font_family_info: which families an agent can use and in which weights. Straye draws text with Google
// Fonts (the full catalogue the font picker searches, then any Google family by name), the fonts every browser has,
// and the team's own uploads, which come first.

type Face = {
  style: string;
  weight: number;
  isItalic: boolean;
  axes?: Record<string, { tag: string; min: number; max: number }>;
  coordinates?: Record<string, number>;
};

const STYLE_NAMES: Record<number, string> = {
  100: "Thin",
  200: "ExtraLight",
  300: "Light",
  400: "Regular",
  500: "Medium",
  600: "SemiBold",
  700: "Bold",
  800: "ExtraBold",
  900: "Black",
  1000: "ExtraBlack",
};

const styleName = (weight: number, italic: boolean) => {
  const base = STYLE_NAMES[weight] ?? String(weight);
  if (!italic) return base;
  return weight === 400 ? "Italic" : `${base} Italic`;
};

/** Families every browser draws without a download, with the weights they reliably have. */
const SYSTEM: Record<string, number[]> = {
  "system-ui": [100, 200, 300, 400, 500, 600, 700, 800, 900],
  "sans-serif": [400, 700],
  serif: [400, 700],
  monospace: [400, 700],
  arial: [400, 700],
  helvetica: [400, 700],
  "helvetica neue": [400, 700],
  georgia: [400, 700],
  "times new roman": [400, 700],
  "courier new": [400, 700],
  verdana: [400, 700],
  tahoma: [400, 700],
};

function faces(weights: number[], range: [number, number] | null, italics: boolean): Face[] {
  const out: Face[] = [];
  for (const isItalic of italics ? [false, true] : [false]) {
    for (const weight of weights) {
      out.push({
        style: styleName(weight, isItalic),
        weight,
        isItalic,
        ...(range
          ? { axes: { wght: { tag: "wght", min: range[0], max: range[1] } }, coordinates: { wght: weight } }
          : {}),
      });
    }
  }
  return out;
}

/** Asks Google Fonts which weights of a family it serves. Null when Google doesn't have the family. */
async function probeGoogle(name: string): Promise<Face[] | null> {
  const family = encodeURIComponent(name).replace(/%20/g, "+");
  const response = await fetch(`https://fonts.googleapis.com/css2?family=${family}`, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36" },
  });
  if (!response.ok) return null;
  const weights = [100, 200, 300, 400, 500, 600, 700, 800, 900];
  const found = await Promise.all(
    weights.map(async (weight) => {
      const each = await fetch(`https://fonts.googleapis.com/css2?family=${family}:wght@${weight}`, {
        headers: { "User-Agent": "Mozilla/5.0 Chrome/130" },
      });
      return each.ok ? weight : null;
    }),
  );
  const available = found.filter((weight): weight is number => weight !== null);
  return faces(available.length ? available : [400], null, false);
}

export async function fontFamilyInfo(names: string[], teamFonts: RenderFont[] = []) {
  await loadCatalog();
  const errors: string[] = [];
  const fontsPerFamily: Record<string, Face[]> = {};
  await Promise.all(
    names.map(async (raw) => {
      const name = raw.trim();
      // The team's own uploads come first, as the font picker lists them: exactly the weights and styles uploaded.
      const uploads = teamFonts.filter((font) => font.family.toLowerCase() === name.toLowerCase());
      if (uploads.length) {
        fontsPerFamily[uploads[0]?.family ?? name] = uploads
          .map((font) => ({ weight: font.weight, isItalic: font.style === "italic" }))
          .sort((a, b) => Number(a.isItalic) - Number(b.isItalic) || a.weight - b.weight)
          .map(({ weight, isItalic }) => ({ style: styleName(weight, isItalic), weight, isItalic }));
        return;
      }
      const system = SYSTEM[name.toLowerCase()];
      if (system) {
        fontsPerFamily[name] = faces(system, null, true);
        return;
      }
      const known = findFont(name);
      if (known) {
        const range = known.range ?? null;
        const weights = range
          ? Array.from({ length: Math.floor((range[1] - range[0]) / 100) + 1 }, (_, i) => range[0] + i * 100)
          : (known.weights ?? [400]);
        fontsPerFamily[known.name] = faces(weights, range, known.italic === true);
        return;
      }
      const probed = await probeGoogle(name).catch(() => null);
      if (probed) fontsPerFamily[name] = probed;
      else errors.push(`Font family "${name}" is not available.`);
    }),
  );
  return {
    ...(errors.length ? { errors } : {}),
    ...(Object.keys(fontsPerFamily).length ? { fontsPerFamily } : {}),
  };
}
