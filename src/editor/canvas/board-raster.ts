import { renderNodeMarkup } from "@straye/doc";
import type { EditorStore } from "../store";

// Draws an artboard to an image from the doc alone, without mounting it or reading any style back from the DOM: the
// same markup the server's render page draws (@straye/doc render.ts), in an SVG foreignObject, onto a canvas. Copying a
// mounted artboard with its computed styles (modern-screenshot) held the page for up to a second on a busy one, once
// for each artboard of a page zoomed out; this takes a few milliseconds and splits at each await.

/** The rules of the app's stylesheet that layers draw with (Tailwind's reset and app.css .straye-svg). */
const BASE_CSS = `*,::before,::after{box-sizing:border-box;border:0 solid;margin:0;padding:0}
svg{display:block;vertical-align:middle}
.straye-svg>svg{display:block;width:100%;height:100%}`;

/** Images are kept no bigger than this across: pictures are drawn at a quarter of the artboard's size. */
const IMAGE_MAX = 640;
/** Smaller files are used as they are. */
const IMAGE_SMALL_BYTES = 32_000;
const IMAGE_TIMEOUT_MS = 30_000;
/** Images kept ready to draw, the most recently used. */
const IMAGES_KEPT = 200;

const images = new Map<string, Promise<string | null>>();

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/** An image file as a data URL, scaled down when `shrink` and it is large. Null when it can't be read. */
async function loadImage(url: string, shrink: boolean): Promise<string | null> {
  try {
    // Pictures are drawn one at a time: an image that never answers would hold up every one after it.
    const response = await fetch(url, { cache: "force-cache", signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!shrink || blob.size <= IMAGE_SMALL_BYTES || !/^image\/(png|jpeg|webp|avif)$/.test(blob.type))
      return await dataUrl(blob);
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, IMAGE_MAX / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const small = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.85));
    return await dataUrl(small ?? blob);
  } catch {
    return null;
  }
}

function image(url: string, shrink: boolean): Promise<string | null> {
  const key = `${shrink ? "s" : "f"}${url}`;
  const known = images.get(key);
  const loading = known ?? loadImage(url, shrink);
  // Last in the map is the most recently used.
  images.delete(key);
  images.set(key, loading);
  // One that didn't load is asked for again next time, rather than missing from every picture after a network blip.
  if (!known)
    void loading.then((data) => {
      if (data === null && images.get(key) === loading) images.delete(key);
    });
  for (const old of images.keys()) {
    if (images.size <= IMAGES_KEPT) break;
    images.delete(old);
  }
  return loading;
}

const CSS_URL = /url\(\s*(["']?)(.*?)\1\s*\)/g;
const inlined = (url: string) => url.startsWith("data:") || url.startsWith("#");

/**
 * An SVG drawn as an image loads nothing from outside itself: every image a layer uses is put in as data. Answers how
 * many layers have one.
 */
async function inlineImages(root: DocumentFragment): Promise<number> {
  const work: Promise<void>[] = [];
  for (const element of root.querySelectorAll('[style*="url("]')) {
    const style = element.getAttribute("style") ?? "";
    // Scaling an image down changes nothing only where its size comes from the layer, not from its own pixels.
    const shrink = /background-size:\s*(cover|contain|\d+(\.\d+)?%)/.test(style);
    const urls = new Set(Array.from(style.matchAll(CSS_URL), (match) => match[2] ?? "").filter((url) => !inlined(url)));
    if (!urls.size) continue;
    work.push(
      Promise.all(Array.from(urls, async (url) => [url, await image(url, shrink)] as const)).then((loaded) => {
        const data = new Map(loaded);
        element.setAttribute(
          "style",
          style.replace(CSS_URL, (all, _quote, url: string) =>
            inlined(url) ? all : data.get(url) ? `url("${data.get(url)}")` : "none",
          ),
        );
      }),
    );
  }
  for (const element of root.querySelectorAll("image, img")) {
    const name = element.hasAttribute("src") ? "src" : element.hasAttribute("href") ? "href" : "xlink:href";
    const url = element.getAttribute(name);
    if (!url || inlined(url)) continue;
    work.push(
      image(url, false).then((data) => {
        if (data) element.setAttribute(name, data);
        else element.remove();
      }),
    );
  }
  await Promise.all(work);
  return root.querySelectorAll('image, img, [style*="url("]').length;
}

/** Safari, on a Mac or any browser on an iPhone or iPad. */
const isSafari = () => /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent);
/** Between the draws Safari needs, and how many of them at most. */
const REDRAW_MS = 100;
const REDRAWS = 4;

/** Characters XML can't hold, which text pasted from elsewhere sometimes carries. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are what is being removed.
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;

/** An artboard drawn at `scale` of its `width` by `height`, or null when it can't be. */
export async function rasterBoard(
  store: EditorStore,
  id: string,
  width: number,
  height: number,
  scale: number,
): Promise<Blob | null> {
  // The world's base type and token values, without its place on the canvas. Read before anything is waited for: the
  // picture is kept for the preview mode it was asked for in.
  const host = document.createElement("div");
  host.style.cssText = store.viewport?.querySelector<HTMLElement>("[data-world]")?.style.cssText ?? "";
  host.style.transform = "none";
  host.style.willChange = "";
  const template = document.createElement("template");
  template.innerHTML = renderNodeMarkup(store, id, { width: `${width}px`, height: `${height}px` });
  const imageCount = await inlineImages(template.content);

  host.append(template.content);
  const style = document.createElement("style");
  style.textContent = BASE_CSS;
  const xml = new XMLSerializer();
  const body = (xml.serializeToString(style) + xml.serializeToString(host)).replace(NOT_XML, "");
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  // At its full size, scaled only as it is drawn: Safari leaves a placed layer in a foreignObject unscaled when the SVG
  // around it is.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="${width}" height="${height}">${body}</foreignObject></svg>`;

  const picture = new Image();
  await new Promise<void>((resolve, reject) => {
    picture.onload = () => resolve();
    picture.onerror = () => reject(new Error("The artboard's picture didn't draw."));
    picture.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  // Read straight back into a file, so it is drawn in memory: a canvas on the GPU would stall the page to read it.
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(picture, 0, 0, w, h);
  // Safari says an SVG has loaded before the images in it are decoded, and leaves them out of the first draws.
  for (let pass = isSafari() ? Math.min(imageCount, REDRAWS) : 0; pass > 0; pass--) {
    await new Promise((resolve) => setTimeout(resolve, REDRAW_MS));
    context.clearRect(0, 0, w, h);
    context.drawImage(picture, 0, 0, w, h);
  }
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}
