import type { Font } from "fontkit";
import type { EditorStore } from "../store";
import { extractScene } from "./extract";
import { embeddedFontCss, fontFileFor, openFont } from "./fonts";
import { deflate, type PdfImage, scenesToPdf } from "./pdf";
import { cssColor, type Scene, type SceneItem, type Word } from "./scene";
import { sceneToSvg } from "./svg";

// SVG and PDF exports of canvas nodes. Both measure the node from the canvas (extract.ts); SVG then embeds the
// fonts, PDF draws text as glyph outlines read with fontkit, which is loaded only when a PDF is made.

export async function exportSvg(store: EditorStore, id: string): Promise<string> {
  const { scene, fonts } = await extractScene(store, id);
  const fontCss = await embeddedFontCss(Array.from(fonts.values()));
  return sceneToSvg(scene, { fontCss });
}

/** A PDF with one page per node, in the order given. */
export async function exportPdf(store: EditorStore, ids: string[], title?: string): Promise<Uint8Array> {
  const scenes: Scene[] = [];
  const uses = new Map<string, { face: string; weight: number; style: "normal" | "italic"; text: string }>();
  for (const id of ids) {
    const { scene, fonts } = await extractScene(store, id, { rasterEffects: true, rasterScale: 2 });
    scenes.push(scene);
    for (const [key, use] of fonts) {
      const entry = uses.get(key);
      if (entry) entry.text += use.text;
      else uses.set(key, { ...use });
    }
  }
  const images = await decodeImages(scenes);
  const outline = await outliner(Array.from(uses.values()));
  return scenesToPdf(scenes, { images, outline }, { title: title ?? scenes[0]?.name, deflate });
}

/**
 * A text layer's glyphs as one path (Outline text), in the layer's own box: each word laid out by the browser,
 * outlined from its font file as the PDF does, with underlines and strike-throughs as bars. Null when the layer
 * draws no text; throws when a font can't be read, rather than outline it in the wrong letters.
 */
/**
 * Formatted text (runs in their own colours, @straye/doc rich-text.ts) also comes back as `layers`, one path per
 * colour in paint order, so the outline keeps its colours.
 */
export async function outlineText(
  store: EditorStore,
  id: string,
): Promise<{ d: string; fill: string; layers?: { d: string; fill: string }[] } | null> {
  const { scene, fonts } = await extractScene(store, id);
  const texts: Extract<SceneItem, { kind: "text" }>[] = [];
  const collect = (items: SceneItem[]) => {
    for (const item of items) {
      if (item.kind === "text") texts.push(item);
      else if (item.kind === "group") collect(item.children);
    }
  };
  collect(scene.items);
  if (!texts.length) return null;
  const outline = await outliner(Array.from(fonts.values()));
  const parts: string[] = [];
  const byFill = new Map<string, string[]>();
  for (const text of texts) {
    const own: string[] = [];
    for (const word of text.words) {
      const d = outline(text, word);
      if (d === null) throw new Error(`Couldn't read the font "${text.font.face}" to outline this text.`);
      own.push(d);
    }
    for (const line of text.decorations) {
      const top = round(line.y - line.thickness / 2);
      const bottom = round(line.y + line.thickness / 2);
      own.push(`M${round(line.x1)} ${top}H${round(line.x2)}V${bottom}H${round(line.x1)}Z`);
    }
    parts.push(...own);
    const fill = text.fill.kind === "color" ? cssColor(text.fill.color) : "#000000";
    byFill.set(fill, [...(byFill.get(fill) ?? []), ...own]);
  }
  const paint = texts[0]?.fill;
  const fill = paint?.kind === "color" ? cssColor(paint.color) : "#000000";
  const layers = [...byFill].map(([color, ds]) => ({ d: ds.join(""), fill: color }));
  return { d: parts.join(""), fill, ...(layers.length > 1 ? { layers } : {}) };
}

/**
 * Top-level frames on the page, in reading order for a combined PDF: top to bottom, then left to right, rows
 * grouped when their tops are close.
 */
export function readingOrder(store: EditorStore, ids: string[]): string[] {
  const boxes = ids
    .map((id) => ({ id, rect: store.rect(id) }))
    .filter((entry): entry is { id: string; rect: NonNullable<typeof entry.rect> } => !!entry.rect);
  return boxes
    .sort((a, b) => {
      const sameRow = Math.abs(a.rect.y - b.rect.y) < Math.min(a.rect.height, b.rect.height) / 2;
      return sameRow ? a.rect.x - b.rect.x : a.rect.y - b.rect.y;
    })
    .map((entry) => entry.id);
}

// ---- Pictures for the PDF ----

function hrefs(items: SceneItem[], out: Set<string>) {
  for (const item of items) {
    if ((item.kind === "image" || item.kind === "raster") && item.href) out.add(item.href);
    if (item.kind === "group") hrefs(item.children, out);
  }
}

const MAX_SIDE = 4096;

async function decodeImage(href: string): Promise<PdfImage | null> {
  const image = new Image();
  image.src = href;
  try {
    await image.decode();
  } catch {
    return null;
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight, 1));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(image, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  let opaque = true;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] !== 255) {
      opaque = false;
      break;
    }
  }
  if (opaque) {
    // Opaque pictures go in as JPEG: a fraction of the size, and PDF reads it natively.
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    if (blob) return { kind: "jpeg", width, height, data: new Uint8Array(await blob.arrayBuffer()) };
  }
  const rgb = new Uint8Array(width * height * 3);
  const alpha = new Uint8Array(width * height);
  for (let p = 0, i = 0; i < pixels.length; i += 4, p++) {
    rgb[p * 3] = pixels[i] as number;
    rgb[p * 3 + 1] = pixels[i + 1] as number;
    rgb[p * 3 + 2] = pixels[i + 2] as number;
    alpha[p] = pixels[i + 3] as number;
  }
  return { kind: "rgba", width, height, rgb, alpha: opaque ? undefined : alpha };
}

async function decodeImages(scenes: Scene[]): Promise<Map<string, PdfImage>> {
  const all = new Set<string>();
  for (const scene of scenes) hrefs(scene.items, all);
  const out = new Map<string, PdfImage>();
  await Promise.all(
    Array.from(all, async (href) => {
      const decoded = await decodeImage(href);
      if (decoded) out.set(href, decoded);
    }),
  );
  return out;
}

// ---- Glyph outlines ----

/** Loads every font the text needs and returns a function that outlines a word in scene coordinates. */
async function outliner(
  uses: { face: string; weight: number; style: "normal" | "italic"; text: string }[],
): Promise<(item: Extract<SceneItem, { kind: "text" }>, word: Word) => string | null> {
  const fontkit = await import("fontkit");
  const byUrl = new Map<string, Font | null>();
  // Per face, weight and style: which font draws each character.
  const table = new Map<string, Map<string, Font | null>>();
  for (const use of uses) {
    const key = `${use.face}|${use.weight}|${use.style}`;
    const chars = table.get(key) ?? new Map<string, Font | null>();
    table.set(key, chars);
    for (const char of new Set(Array.from(use.text))) {
      if (chars.has(char)) continue;
      const file = await fontFileFor(use, char);
      if (!file) {
        chars.set(char, null);
        continue;
      }
      // One variable file can serve several weights: each weight is its own instance.
      const key = `${file.url}|${use.weight}`;
      if (!byUrl.has(key)) {
        try {
          byUrl.set(
            key,
            openFont(
              (bytes) => fontkit.create(bytes as unknown as Buffer) as Font,
              new Uint8Array(file.data),
              use.weight,
            ),
          );
        } catch {
          byUrl.set(key, null);
        }
      }
      chars.set(char, byUrl.get(key) ?? null);
    }
  }
  return (item, word) => {
    const chars = table.get(`${item.font.face}|${item.font.weight}|${item.font.style}`);
    if (!chars) return null;
    const letters = Array.from(word.text);
    if (letters.some((char) => !chars.get(char))) return null;
    const size = item.font.size;
    let pen = 0;
    const parts: string[] = [];
    // Runs of characters drawn by the same font file are laid out together (kerning and ligatures apply).
    let i = 0;
    while (i < letters.length) {
      const font = chars.get(letters[i] as string) as Font;
      let j = i + 1;
      while (j < letters.length && chars.get(letters[j] as string) === font) j++;
      const run = font.layout(letters.slice(i, j).join(""));
      const scale = size / font.unitsPerEm;
      run.glyphs.forEach((glyph, g) => {
        const position = run.positions[g];
        const originX = word.x + pen + (position?.xOffset ?? 0) * scale;
        const originY = word.y - (position?.yOffset ?? 0) * scale;
        const map = (x: number, y: number) => `${round(originX + x * scale)} ${round(originY - y * scale)}`;
        for (const command of glyph.path.commands) {
          const a = command.args;
          if (command.command === "moveTo") parts.push(`M${map(a[0] as number, a[1] as number)}`);
          else if (command.command === "lineTo") parts.push(`L${map(a[0] as number, a[1] as number)}`);
          else if (command.command === "quadraticCurveTo")
            parts.push(`Q${map(a[0] as number, a[1] as number)} ${map(a[2] as number, a[3] as number)}`);
          else if (command.command === "bezierCurveTo")
            parts.push(
              `C${map(a[0] as number, a[1] as number)} ${map(a[2] as number, a[3] as number)} ${map(a[4] as number, a[5] as number)}`,
            );
          else if (command.command === "closePath") parts.push("Z");
        }
        pen += (position?.xAdvance ?? glyph.advanceWidth) * scale + item.letterSpacing;
      });
      i = j;
    }
    return parts.join("");
  };
}

const round = (value: number) => String(Math.round(value * 100) / 100);
