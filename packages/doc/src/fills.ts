import { splitTopLevel } from "./css";
import type { NodeData, Styles } from "./types";

// Where shader and video fills sit in a node's fill stack. The Fill section lists fills top first and lets them be dragged into
// any order; CSS paints a node's background images over its background colour, under its content. A shader or a video
// draws on a layer of its own at the back of the node (z-index -1 in its isolated stacking context), so to sit under
// some of the CSS fills, those fills move onto a second layer drawn just over it (its overlay) and the node keeps the
// rest. With both a shader and a video, each gets the overlay of the fills between it and the next one up.
//
// The stack, top first: the background-image layers in their CSS order, then the background colour. A shader's or
// video's position is how many of these sit above it (0, the default, puts it on top of them all). At the same
// position, the video draws over the shader, unless the shader says it is over the video (an overlay on a clip).

/** Properties that hold one value per background layer (the list repeats when shorter than the layers). */
const PER_LAYER = [
  "backgroundSize",
  "backgroundPosition",
  "backgroundPositionX",
  "backgroundPositionY",
  "backgroundRepeat",
  "backgroundOrigin",
  "backgroundClip",
  "backgroundBlendMode",
  "backgroundAttachment",
] as const;

export function backgroundLayers(styles: Styles): string[] {
  const value = styles.backgroundImage?.trim();
  if (!value || value === "none") return [];
  return splitTopLevel(value, ",")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** How many CSS fills the stack holds: background layers, plus the colour when there is one. */
export function fillCount(styles: Styles): number {
  return backgroundLayers(styles).length + (styles.backgroundColor ? 1 : 0);
}

const pick = (list: string[], indexes: number[]) =>
  list.length ? indexes.map((i) => list[i % list.length] as string).join(", ") : undefined;

/** The fills at some stack indexes (top first, the colour last) as styles of their own. */
function fillsAt(styles: Styles, layers: string[], solidIndex: number | null, indexes: number[]): Styles | null {
  const layerIndexes = indexes.filter((i) => i < layers.length);
  const out: Styles = {};
  for (const prop of PER_LAYER) {
    const list = styles[prop] ? splitTopLevel(styles[prop] as string, ",").map((part) => part.trim()) : [];
    const value = pick(list, layerIndexes);
    if (value && layerIndexes.length) out[prop] = value;
  }
  if (layerIndexes.length) out.backgroundImage = layerIndexes.map((i) => layers[i]).join(", ");
  if (solidIndex !== null && indexes.includes(solidIndex) && styles.backgroundColor)
    out.backgroundColor = styles.backgroundColor;
  return Object.keys(out).length ? out : null;
}

/**
 * The node's own styles and one overlay per layer drawn at `positions`, bottom layer first: each overlay holds the
 * CSS fills between its layer and the next one up (or the top). `positions` are sorted bottom first, so the caller
 * keeps them in that order; equal positions keep the order given.
 */
export function splitFills(styles: Styles, positions: number[]): { below: Styles; overlays: (Styles | null)[] } {
  const layers = backgroundLayers(styles);
  const solidIndex = styles.backgroundColor ? layers.length : null;
  const count = layers.length + (solidIndex === null ? 0 : 1);
  const at = positions.map((position) => Math.max(0, Math.min(count, Math.round(position))));
  const bottom = at.length ? Math.max(...at) : 0;
  const below: Styles = { ...styles };
  if (bottom > 0) {
    // The node keeps only the fills under the lowest layer.
    const keep = Array.from({ length: count - bottom }, (_, i) => bottom + i);
    for (const prop of PER_LAYER) delete below[prop];
    delete below.backgroundImage;
    delete below.backgroundColor;
    Object.assign(below, fillsAt(styles, layers, solidIndex, keep) ?? {});
  }
  const overlays = at.map((position, i) => {
    const next = at[i + 1] ?? 0;
    const between = Array.from({ length: Math.max(0, position - next) }, (_, k) => next + k);
    return between.length ? fillsAt(styles, layers, solidIndex, between) : null;
  });
  return { below, overlays };
}

/**
 * The node's own styles and the overlay's for a shader at `position`: the fills above the shader move to the
 * overlay (with their per-layer sizes and positions), the rest stay. No overlay when nothing sits above.
 */
export function splitShaderFills(
  styles: Styles,
  position: number | undefined,
): { below: Styles; above: Styles | null } {
  const { below, overlays } = splitFills(styles, [position ?? 0]);
  return { below, above: overlays[0] ?? null };
}

export type MediaKind = "shader" | "video";

/** A node's shader and video layers, bottom first, each with the overlay of fills drawn over it. */
export type MediaStack = { below: Styles; layers: { kind: MediaKind; overlay: Styles | null }[] };

/** Where a node's shader and video fills sit among its CSS fills: bottom first, the video over the shader on a tie. */
export function mediaStack(
  node: Pick<NodeData, "type" | "styles" | "shader" | "video">,
  styles = node.styles,
): MediaStack {
  if (node.type === "text") return { below: styles, layers: [] };
  const media: { kind: MediaKind; position: number }[] = [];
  if (node.shader) media.push({ kind: "shader", position: node.shader.position ?? 0 });
  if (node.video) media.push({ kind: "video", position: node.video.position ?? 0 });
  // Bottom first: larger positions are lower; on a tie the shader goes first, so the video draws over it, unless
  // the shader is marked to draw over the video.
  const shaderOnTop = !!node.shader?.overVideo;
  media.sort((a, b) => b.position - a.position || ((a.kind === "shader") === shaderOnTop ? 1 : -1));
  if (!media.length) return { below: styles, layers: [] };
  const { below, overlays } = splitFills(
    styles,
    media.map((item) => item.position),
  );
  return { below, layers: media.map((item, i) => ({ kind: item.kind, overlay: overlays[i] ?? null })) };
}

/** Whether any fill layer sits under a CSS fill, so the node's own background loses some of its fills. */
export const splitsFills = (node: Pick<NodeData, "type" | "shader" | "video">) =>
  node.type !== "text" && (!!node.shader?.position || !!node.video?.position);
