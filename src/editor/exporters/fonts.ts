import { teamFontFile } from "../fonts";
import { type Woff2Font, woff2ToSfnt } from "./woff2";

// The font files behind the text in an export: team uploads (served from R2) and Google Fonts (the css2 API, one
// face per weight and style, split by unicode range). SVG exports embed them as @font-face with data: URLs; PDF
// exports read them with fontkit and draw the glyph outlines.

export type FontUse = { face: string; weight: number; style: "normal" | "italic"; text: string };

type Face = { url: string; unicodeRange: string | null; family: string; weight: number; style: string };

const cssCache = new Map<string, Promise<Face[]>>();
const fileCache = new Map<string, Promise<ArrayBuffer | null>>();

function fetchFile(url: string): Promise<ArrayBuffer | null> {
  let pending = fileCache.get(url);
  if (!pending) {
    pending = fetch(url)
      .then((response) => (response.ok ? response.arrayBuffer() : null))
      .catch(() => null);
    fileCache.set(url, pending);
  }
  return pending;
}

type Axis = { axisTag: string; minValue: number; maxValue: number; defaultValue: number };

/**
 * A variable font (fontkit's, TrueType or CFF2) set to a weight, as the browser draws it. Its variation coordinates
 * are set in place, before any glyph is read: fontkit's getVariation reopens the bytes as TrueType, which breaks on a
 * WOFF2 file (openFont rewrites those first). Static fonts come back as they are.
 */
export function atWeight<T>(font: T, weight: number): T {
  const axes = (font as unknown as { fvar?: { axis: Axis[] } }).fvar?.axis;
  if (!axes?.some((axis) => axis.axisTag.trim() === "wght")) return font;
  (font as unknown as { variationCoords: number[] }).variationCoords = axes.map((axis) =>
    axis.axisTag.trim() === "wght" ? Math.max(axis.minValue, Math.min(axis.maxValue, weight)) : axis.defaultValue,
  );
  return font;
}

/**
 * Opens a font file with fontkit's `create` at a weight: a variable WOFF2 file is rewritten as TrueType first
 * (woff2.ts), since fontkit varies only TrueType glyphs; anything else opens as it is.
 */
export function openFont<F>(create: (bytes: Uint8Array) => F, bytes: Uint8Array, weight: number): F {
  let font = create(bytes);
  const variable = (font as unknown as { fvar?: unknown }).fvar;
  if (variable && (font as unknown as { type?: string }).type === "WOFF2") {
    const sfnt = woff2ToSfnt(font as unknown as Woff2Font);
    if (sfnt) font = create(sfnt);
  }
  return atWeight(font, weight);
}

/** Parses a unicode-range descriptor ("U+0000-00FF, U+0131") and tests a code point against it. */
export function inUnicodeRange(range: string | null, code: number): boolean {
  if (!range) return true;
  return range.split(",").some((part) => {
    const match = /U\+([0-9a-f?]+)(?:-([0-9a-f]+))?/i.exec(part.trim());
    if (!match?.[1]) return false;
    if (match[1].includes("?")) {
      const low = Number.parseInt(match[1].replace(/\?/g, "0"), 16);
      const high = Number.parseInt(match[1].replace(/\?/g, "F"), 16);
      return code >= low && code <= high;
    }
    const low = Number.parseInt(match[1], 16);
    const high = match[2] ? Number.parseInt(match[2], 16) : low;
    return code >= low && code <= high;
  });
}

/** The @font-face blocks of a stylesheet, as face records. */
export function parseFontFaces(css: string): Face[] {
  const out: Face[] = [];
  for (const block of css.matchAll(/@font-face\s*{([^}]*)}/g)) {
    const body = block[1] ?? "";
    const url = /url\((['"]?)([^'")]+)\1\)/.exec(body)?.[2];
    if (!url) continue;
    const family = /font-family:\s*['"]?([^;'"]+)['"]?/.exec(body)?.[1]?.trim() ?? "";
    const weight = Number.parseInt(/font-weight:\s*(\d+)/.exec(body)?.[1] ?? "400", 10);
    const style = /font-style:\s*(\w+)/.exec(body)?.[1] ?? "normal";
    const unicodeRange = /unicode-range:\s*([^;]+)/.exec(body)?.[1]?.trim() ?? null;
    out.push({ url, family, weight, style, unicodeRange });
  }
  return out;
}

function googleFaces(face: string, weight: number, style: string): Promise<Face[]> {
  const key = `${face}|${weight}|${style}`;
  let pending = cssCache.get(key);
  if (!pending) {
    const family = encodeURIComponent(face).replace(/%20/g, "+");
    const url = `https://fonts.googleapis.com/css2?family=${family}:ital,wght@${style === "italic" ? 1 : 0},${weight}&display=swap`;
    pending = fetch(url)
      .then((response) => (response.ok ? response.text() : ""))
      .then(parseFontFaces)
      .catch(() => []);
    cssCache.set(key, pending);
  }
  return pending;
}

/** The faces that draw `use`: a team upload, or the Google Fonts subsets its characters need. */
async function facesFor(use: FontUse): Promise<Face[]> {
  const team = teamFontFile(use.face, use.weight, use.style);
  if (team) return [{ url: team.url, family: use.face, weight: use.weight, style: use.style, unicodeRange: null }];
  const faces = await googleFaces(use.face, use.weight, use.style);
  const codes = Array.from(new Set(Array.from(use.text, (char) => char.codePointAt(0) ?? 32)));
  return faces.filter((face) => codes.some((code) => inUnicodeRange(face.unicodeRange, code)));
}

function base64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function mimeFor(url: string, buffer: ArrayBuffer): { mime: string; format: string } {
  const head = new Uint8Array(buffer.slice(0, 4));
  const tag = String.fromCharCode(...head);
  if (tag === "wOF2") return { mime: "font/woff2", format: "woff2" };
  if (tag === "wOFF") return { mime: "font/woff", format: "woff" };
  if (tag === "OTTO") return { mime: "font/otf", format: "opentype" };
  void url;
  return { mime: "font/ttf", format: "truetype" };
}

/** @font-face rules with the font files inlined, for an SVG that renders the same anywhere. */
export async function embeddedFontCss(uses: FontUse[]): Promise<string> {
  const rules: string[] = [];
  const seen = new Set<string>();
  for (const use of uses) {
    for (const face of await facesFor(use)) {
      const key = `${use.face}|${face.url}|${use.weight}|${use.style}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const buffer = await fetchFile(face.url);
      if (!buffer) continue;
      const { mime, format } = mimeFor(face.url, buffer);
      rules.push(
        `@font-face{font-family:"${use.face.replace(/"/g, "")}";font-weight:${use.weight};font-style:${use.style};src:url(data:${mime};base64,${base64(buffer)}) format("${format}")${face.unicodeRange ? `;unicode-range:${face.unicodeRange}` : ""}}`,
      );
    }
  }
  return rules.join("\n");
}

/** The font file that draws one character of `use`, for outlining. */
export async function fontFileFor(
  use: Omit<FontUse, "text">,
  char: string,
): Promise<{ url: string; data: ArrayBuffer } | null> {
  const faces = await facesFor({ ...use, text: char });
  const face = faces[0];
  if (!face) return null;
  const data = await fetchFile(face.url);
  return data ? { url: face.url, data } : null;
}
