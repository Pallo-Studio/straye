import { rivePlayer } from "./rive-player";
import { splinePlayer } from "./spline-player";

// Pictures of nodes (image exports, SVG and PDF exports, dashboard thumbnails) clone the canvas DOM, where a cloned
// <canvas> draws nothing. Each embed layer in the copy becomes a picture first, of the embed at its poster time
// (@straye/doc embedPosterTime), so a still never depends on where playback happens to be:
//   - Rive: drawn afresh at the poster time, at the export's density;
//   - Spline: a fresh scene loaded off screen and held at its poster time after it loads (spline-player.ts still),
//     at the screen's density, the runtime having no other, and scaled down to a smaller picture's; else the poster
//     the layer shows.
// An embed that hasn't loaded keeps the frame on screen, or nothing.

/** The embed layers under an element: Rive's canvases and Spline's boxes. */
const LAYERS = "canvas[data-embed-layer], div[data-embed-layer]";

async function pictureOf(source: HTMLElement, ratio: number): Promise<string | null> {
  if (source instanceof HTMLCanvasElement) {
    const picture = (await rivePlayer.still(source, ratio)) ?? (source.width > 0 ? source : null);
    return picture ? picture.toDataURL("image/png") : null;
  }
  const still = await splinePlayer.stillOf(source);
  return still ? resampled(still, source.clientWidth * ratio, source.clientHeight * ratio) : null;
}

/**
 * A Spline still at the picture's density when that is lower than the screen's it was made at: a thumbnail draws
 * scenes at a fifth of their size, and embedding the full PNG of each made the card take seconds to draw, past what
 * leaving the file waits. Larger pictures keep the still as it is (the runtime draws at the screen's density only).
 */
async function resampled(still: string, width: number, height: number): Promise<string> {
  const image = new Image();
  image.src = still;
  try {
    await image.decode();
  } catch {
    return still;
  }
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (w >= image.naturalWidth && h >= image.naturalHeight) return still;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext("2d");
  if (!context) return still;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, w, h);
  return canvas.toDataURL("image/png");
}

/**
 * Turns the embed layers in `copy` (a clone of `original`) into pictures. `selector` narrows them: video export steps
 * Rive embeds itself and freezes only Spline's ("div[data-embed-layer]"), whose runtime runs on its own clock.
 */
export async function freezeEmbedLayers(
  original: HTMLElement,
  copy: HTMLElement,
  ratio: number,
  selector = LAYERS,
): Promise<void> {
  const sources = Array.from(original.querySelectorAll<HTMLElement>(selector));
  const targets = Array.from(copy.querySelectorAll<HTMLElement>(selector));
  await Promise.all(
    sources.map(async (source, i) => {
      const target = targets[i];
      if (!target) return;
      const picture = await pictureOf(source, ratio);
      const image = document.createElement("img");
      image.setAttribute("data-embed-layer", "");
      image.alt = "";
      image.style.cssText = target.style.cssText;
      if (picture) {
        image.src = picture;
        await image.decode().catch(() => {});
      }
      target.replaceWith(image);
    }),
  );
}
