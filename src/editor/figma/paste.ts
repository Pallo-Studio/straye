import type { NodeSpec, StyleInput } from "@straye/doc";
import { findFont, isTeamFamily, loadCatalog } from "../fonts";
import type { EditorStore } from "../store";
import { type FigmaImage, figmaToSpecs } from "./convert";
import { decodeFigmaClipboard } from "./decode";

// Pasting a copy from Figma: decode the clipboard (decode.ts), turn its nodes into specs (convert.ts), upload the
// images Figma included and give the rest a placeholder colour, then say what didn't come across.

/** The Figma copy in clipboard HTML as node specs, ready to insert. Throws FigmaPasteError when unreadable. */
export async function figmaSpecs(store: EditorStore, html: string): Promise<NodeSpec[]> {
  const { message, blobs } = await decodeFigmaClipboard(html);
  const { specs, images, fonts, skipped } = figmaToSpecs(message, blobs);
  const urls = await uploadImages(store, images);
  const missingImages = images.filter((image) => !urls.has(image.token)).length;
  const swapped = specs.map((spec) => withImages(spec, urls, images));
  const notes: string[] = [];
  if (missingImages)
    notes.push(
      `${missingImages} ${missingImages === 1 ? "image wasn't" : "images weren't"} in Figma's copy, so ${missingImages === 1 ? "it shows" : "they show"} as a colour`,
    );
  const unknown = await unknownFonts(fonts);
  if (unknown.length)
    notes.push(`add ${unknown.join(", ")} to your team fonts to see ${unknown.length === 1 ? "it" : "them"}`);
  if (skipped.length) notes.push(`left out or simplified: ${skipped.join(", ")}`);
  if (notes.length) store.notify?.(`Pasted from Figma. ${capitalise(notes.join("; "))}.`);
  return swapped;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function mimeOf(bytes: Uint8Array): string | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return "image/gif";
  if (bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  if (new TextDecoder().decode(bytes.subarray(0, 256)).includes("<svg")) return "image/svg+xml";
  return null;
}

async function uploadImages(store: EditorStore, images: FigmaImage[]): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  if (!store.upload) return urls;
  const upload = store.upload;
  await Promise.all(
    images.map(async (image) => {
      const type = image.bytes ? mimeOf(image.bytes) : null;
      if (!image.bytes || !type) return;
      try {
        const copy = new Uint8Array(image.bytes);
        urls.set(image.token, await upload(new Blob([copy.buffer], { type })));
      } catch {
        // It keeps its placeholder colour.
      }
    }),
  );
  return urls;
}

/** A spec with its image tokens swapped for uploaded urls, or, where there is none, its placeholder colour. */
function withImages(spec: NodeSpec, urls: Map<string, string>, images: FigmaImage[]): NodeSpec {
  const out: NodeSpec = { ...spec };
  if (spec.styles) out.styles = swapImages(spec.styles, urls, images);
  if (spec.children) out.children = spec.children.map((child) => withImages(child, urls, images));
  if (spec.instance?.resolvedStyles)
    out.instance = { ...spec.instance, resolvedStyles: swapImages(spec.instance.resolvedStyles, urls, images) };
  if (spec.instance?.overrides) {
    const overrides = { ...spec.instance.overrides };
    for (const [key, override] of Object.entries(overrides))
      if (override.styles)
        overrides[key] = {
          ...override,
          styles: swapImages(override.styles, urls, images) as Record<string, string>,
        };
    out.instance = { ...(out.instance ?? spec.instance), overrides };
  }
  return out;
}

function swapImages(styles: StyleInput, urls: Map<string, string>, images: FigmaImage[]): StyleInput {
  const image = styles.backgroundImage;
  if (typeof image !== "string" || !image.includes("figma-image:")) return styles;
  const out = { ...styles };
  const layers = splitLayers(image);
  const kept: number[] = [];
  let fallback: string | null = null;
  const swapped = layers.map((layer, i) => {
    const token = /url\("(figma-image:[^"]*)"\)/.exec(layer)?.[1];
    if (!token) {
      kept.push(i);
      return layer;
    }
    const url = urls.get(token);
    if (url) {
      kept.push(i);
      return `url("${url}")`;
    }
    fallback ??= images.find((entry) => entry.token === token)?.fallback ?? "#D9D9D9";
    return null;
  });
  const pick = (value: string | number | null | undefined) => {
    if (typeof value !== "string") return value;
    const parts = splitLayers(value);
    return parts.length === layers.length ? kept.map((i) => parts[i]).join(", ") : value;
  };
  const left = swapped.filter((layer): layer is string => layer !== null);
  out.backgroundSize = pick(styles.backgroundSize);
  out.backgroundPosition = pick(styles.backgroundPosition);
  out.backgroundRepeat = pick(styles.backgroundRepeat);
  out.backgroundImage = left.length ? left.join(", ") : null;
  if (!left.length) {
    out.backgroundSize = null;
    out.backgroundPosition = null;
    out.backgroundRepeat = null;
  }
  if (fallback && !styles.backgroundColor) out.backgroundColor = fallback;
  return out;
}

/** CSS background layers, split on the commas between them (not those inside a gradient's brackets). */
function splitLayers(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === "," && depth === 0) {
      out.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(value.slice(start).trim());
  return out;
}

/** Families neither Google Fonts nor the team has, which the canvas can't draw. */
async function unknownFonts(families: string[]): Promise<string[]> {
  if (!families.length) return [];
  try {
    await loadCatalog();
  } catch {
    return [];
  }
  return families.filter((family) => !findFont(family) && !isTeamFamily(family));
}
