import { setKeyframeAssetBases } from "@straye/doc";

// Where url() in shared keyframes may point (@straye/doc keyframes.ts): this deployment's assets, served from the
// asset origin when uploads go to R2, else from the site's /assets route. Set once, when the editor's code loads, so
// keyframes that use an uploaded picture keep it when the canvas sanitizes them.

const trim = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\/+$/, "") : "");

export function editorAssetBases(env: Record<string, unknown> = import.meta.env): string[] {
  const bases: string[] = [];
  const origin = trim(env.VITE_ASSET_ORIGIN);
  if (origin) bases.push(origin);
  const site = trim(env.VITE_CONVEX_SITE_URL);
  if (site) bases.push(`${site}/assets`);
  return bases;
}

setKeyframeAssetBases(editorAssetBases());
