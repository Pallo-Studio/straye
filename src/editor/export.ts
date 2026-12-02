import { bakeAnimations, freezeAnimations } from "@straye/doc";
import { freezeEmbedLayers } from "./embeds/freeze";
import { freezeShaderLayers } from "./shaders/scheduler";
import type { EditorStore } from "./store";
import { freezeVideoLayers } from "./video-fill/freeze";

// Client-side image export: the node's real DOM is cloned with its computed styles (tokens and fonts resolved) and
// drawn at the requested scale, so exports match the canvas pixel for pixel.

export type ExportFormat = "png" | "jpg" | "webp";

const MIME: Record<ExportFormat, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };

export async function renderNode(
  store: EditorStore,
  id: string,
  options: { format: ExportFormat; scale: number; maxWidth?: number },
): Promise<Blob> {
  // Its artboard may be off screen and so not mounted (canvas/board-plan.ts): it is mounted while this reads it.
  const release = await store.mounted([id]);
  try {
    return await renderNodeMounted(store, id, options);
  } finally {
    release();
  }
}

async function renderNodeMounted(
  store: EditorStore,
  id: string,
  options: { format: ExportFormat; scale: number; maxWidth?: number },
): Promise<Blob> {
  const element = store.elements.get(id);
  if (!element) throw new Error("That layer isn't on the canvas right now.");
  const [{ domToBlob }] = await Promise.all([import("modern-screenshot"), document.fonts?.ready]);
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  const scale = options.maxWidth ? Math.min(options.scale, options.maxWidth / Math.max(1, width)) : options.scale;
  const { copy, dispose } = isolateForExport(element);
  try {
    // Animations show their poster frame (their end state unless set), written into the copy's styles so the
    // picture, which runs no animations, holds it (@straye/doc motion-freeze.ts).
    freezeAnimations(copy);
    bakeAnimations(copy);
    // A cloned canvas comes out blank: shader fills are drawn again, at this export's density and current frame.
    await freezeShaderLayers(element, copy, scale);
    await freezeVideoLayers(element, copy, scale);
    // Embeds draw their poster frame (embeds/freeze.ts).
    await freezeEmbedLayers(element, copy, scale);
    const blob = await domToBlob(copy, {
      width,
      height,
      scale,
      type: MIME[options.format],
      quality: options.format === "png" ? undefined : 0.92,
      backgroundColor: options.format === "jpg" ? "#ffffff" : null,
    });
    if (!blob) throw new Error("The export came out empty.");
    return blob;
  } finally {
    dispose();
  }
}

/**
 * A copy of a node drawn outside the canvas: the world's zoom transform and the node's place on the canvas would
 * otherwise leak into the picture. The host carries the world's tokens and base type, so the copy looks the same.
 */
export function isolateForExport(element: HTMLElement): { copy: HTMLElement; dispose: () => void } {
  const world = element.closest<HTMLElement>("[data-world]");
  const host = document.createElement("div");
  host.style.cssText = world?.style.cssText ?? "";
  host.style.transform = "none";
  host.style.position = "fixed";
  host.style.left = "-100000px";
  host.style.top = "0";
  host.style.pointerEvents = "none";
  const copy = element.cloneNode(true) as HTMLElement;
  // A clipping artboard skips drawing off screen (content-visibility); the copy is off screen and must draw.
  copy.style.contentVisibility = "visible";
  copy.style.position = "relative";
  copy.style.left = "0";
  copy.style.top = "0";
  copy.style.margin = "0";
  copy.style.width = `${element.offsetWidth}px`;
  copy.style.height = `${element.offsetHeight}px`;
  host.appendChild(copy);
  document.body.appendChild(host);
  return { copy, dispose: () => host.remove() };
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function fileName(name: string, scale: number, format: ExportFormat) {
  const base = name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Export";
  return `${base}${scale === 1 ? "" : `@${scale}x`}.${format}`;
}
