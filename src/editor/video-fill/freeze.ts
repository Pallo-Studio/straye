import type { VideoFit } from "@straye/doc";
import { drawFitted, loadImage } from "./media";

// Pictures of nodes (image exports, SVG and PDF exports, dashboard thumbnails) clone the canvas DOM, where a cloned
// <video> draws nothing. Each video layer in the copy becomes a picture first: the fill's poster (the still captured
// on upload, or the frame chosen for pictures), fitted into the layer's box at the export's density as object-fit
// would, so exporters see a plain image the size of the box. A clip with no poster gives the frame the canvas shows.

const fitOf = (element: HTMLElement): VideoFit => {
  const fit = element.getAttribute("data-fit") ?? element.style.objectFit;
  return fit === "contain" || fit === "fill" ? fit : "cover";
};

export async function freezeVideoLayers(original: HTMLElement, copy: HTMLElement, ratio: number): Promise<void> {
  const sources = Array.from(original.querySelectorAll<HTMLVideoElement>("video[data-video-layer]"));
  const targets = Array.from(copy.querySelectorAll<HTMLVideoElement>("video[data-video-layer]"));
  await Promise.all(
    sources.map(async (source, i) => {
      const target = targets[i];
      if (!target) return;
      // The copy's clip must not start loading or playing while it waits to be replaced.
      target.removeAttribute("autoplay");
      target.preload = "none";
      const box = { width: source.clientWidth * ratio, height: source.clientHeight * ratio };
      let picture: HTMLCanvasElement | null = null;
      const poster = source.getAttribute("poster");
      if (poster) {
        const image = await loadImage(poster).catch(() => null);
        if (image)
          picture = drawFitted(image, { width: image.naturalWidth, height: image.naturalHeight }, box, fitOf(source));
      }
      if (!picture && source.readyState >= 2)
        picture = drawFitted(source, { width: source.videoWidth, height: source.videoHeight }, box, fitOf(source));
      const image = document.createElement("img");
      image.setAttribute("data-video-layer", "");
      image.alt = "";
      image.style.cssText = target.style.cssText;
      image.style.objectFit = "fill";
      if (picture) {
        image.src = picture.toDataURL(fitOf(source) === "cover" ? "image/jpeg" : "image/png", 0.92);
        await image.decode().catch(() => {});
      }
      target.replaceWith(image);
    }),
  );
}
