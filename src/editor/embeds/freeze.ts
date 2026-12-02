import { rivePlayer } from "./rive-player";

// Pictures of nodes (image exports, SVG and PDF exports, dashboard thumbnails) clone the canvas DOM, where a cloned
// <canvas> draws nothing. Each embed layer in the copy becomes a picture first: the embed drawn afresh at its poster
// time (@straye/doc embedPosterTime), at the export's density, so a still never depends on where playback happens
// to be. An embed that hasn't loaded keeps the frame on screen.

export async function freezeEmbedLayers(original: HTMLElement, copy: HTMLElement, ratio: number): Promise<void> {
  const sources = Array.from(original.querySelectorAll<HTMLCanvasElement>("canvas[data-embed-layer]"));
  const targets = Array.from(copy.querySelectorAll<HTMLCanvasElement>("canvas[data-embed-layer]"));
  await Promise.all(
    sources.map(async (source, i) => {
      const target = targets[i];
      if (!target) return;
      const picture = (await rivePlayer.still(source, ratio)) ?? (source.width > 0 ? source : null);
      const image = document.createElement("img");
      image.setAttribute("data-embed-layer", "");
      image.alt = "";
      image.style.cssText = target.style.cssText;
      if (picture) {
        image.src = picture.toDataURL("image/png");
        await image.decode().catch(() => {});
      }
      target.replaceWith(image);
    }),
  );
}
