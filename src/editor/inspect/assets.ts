import { type IconRef, type NodeData, unmodifiedIcon, type VideoFill } from "@straye/doc";

// The assets under a selection, for the Inspect tab's Assets list: pictures used as fills, SVG layers (library icons
// among them), and video fills. Each is downloadable as its original file or redrawn at 1x, 2x or 3x.

export type InspectAsset =
  | { kind: "image"; key: string; nodeId: string; name: string; url: string; fit: "cover" | "contain" | "fill" }
  | { kind: "svg"; key: string; nodeId: string; name: string; icon: IconRef | null }
  | { kind: "video"; key: string; nodeId: string; name: string; video: VideoFill };

export type AssetFormat = "original" | "png" | "jpg" | "webp" | "svg" | "poster";

type Reader = { node(id: string): NodeData | null | undefined; childIds(id: string): string[] };

/** Every url() in a background, in order. */
export function imageUrls(value: string | undefined): string[] {
  return [...(value ?? "").matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)].map((match) => match[1] as string);
}

/** How a background picture sits in its box, in object-fit terms. */
export function backgroundFit(size: string | undefined): "cover" | "contain" | "fill" {
  const first = (size ?? "").split(",")[0]?.trim() ?? "";
  if (first === "contain") return "contain";
  if (first === "100% 100%") return "fill";
  return "cover";
}

/**
 * The assets in the subtrees of `ids`, top to bottom, each picture once (the first layer using it names it).
 * Hidden layers are skipped, like the canvas skips them. At most `limit`; `more` counts the rest.
 */
export function collectAssets(reader: Reader, ids: string[], limit = 40): { assets: InspectAsset[]; more: number } {
  const assets: InspectAsset[] = [];
  const seen = new Set<string>();
  let total = 0;
  const add = (asset: InspectAsset) => {
    if (seen.has(asset.key)) return;
    seen.add(asset.key);
    total++;
    if (assets.length < limit) assets.push(asset);
  };
  const walk = (id: string) => {
    const node = reader.node(id);
    if (!node || node.hidden) return;
    if (node.video)
      add({ kind: "video", key: `video:${node.video.src}`, nodeId: id, name: node.name, video: node.video });
    for (const url of imageUrls(node.styles.backgroundImage ?? node.styles.background))
      add({
        kind: "image",
        key: `image:${url}`,
        nodeId: id,
        name: node.name,
        url,
        fit: backgroundFit(node.styles.backgroundSize),
      });
    if (node.type === "svg") {
      add({ kind: "svg", key: `svg:${id}`, nodeId: id, name: node.name, icon: unmodifiedIcon(node) });
      return;
    }
    for (const child of reader.childIds(id)) walk(child);
  };
  for (const id of ids) walk(id);
  return { assets, more: total - assets.length };
}

/** The formats an asset downloads as, the first being the default. */
export function assetFormats(asset: InspectAsset): AssetFormat[] {
  if (asset.kind === "svg") return ["svg", "png"];
  if (asset.kind === "video") return asset.video.poster ? ["original", "poster"] : ["original"];
  return ["original", "png", "jpg", "webp"];
}

/** Whether a format is redrawn at a scale (the scale chips apply), rather than downloaded as it is. */
export const scaled = (format: AssetFormat) => format === "png" || format === "jpg" || format === "webp";

/** The label a format shows in the picker. */
export function formatLabel(asset: InspectAsset, format: AssetFormat): string {
  if (format === "original") {
    if (asset.kind === "video") return asset.video.type === "video/webm" ? "WebM" : "MP4";
    const extension = /\.(\w+)(?:$|\?)/.exec(asset.kind === "image" ? asset.url : "")?.[1]?.toUpperCase();
    return extension ? `${extension === "JPEG" ? "JPG" : extension}` : "File";
  }
  if (format === "poster") return "Poster";
  return format === "webp" ? "WebP" : format.toUpperCase();
}

/** A file name for a download: the layer's name, the scale when it isn't 1x, and the extension. */
export function assetFileName(name: string, extension: string, scale = 1): string {
  const base = name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Asset";
  return `${base}${scale === 1 ? "" : `@${scale}x`}.${extension}`;
}
