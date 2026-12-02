import { type NodeSpec, normalizeEmbed } from "@straye/doc";
import type { EditorStore } from "../store";

/** The size a pasted Spline scene's frame gets: a scene has no size of its own until it is exported in one. */
export const SPLINE_FRAME = { width: 800, height: 600 };

/**
 * A pasted Spline code export URL, kept with the file (convex/uploadsNode.ts fetchSplineScene fetches it once) and
 * placed as a frame drawing the scene. Answers the frame's spec, for the paste to insert where pastes go.
 */
export async function splineSpec(store: EditorStore, url: string): Promise<NodeSpec> {
  const keep = store.room?.keepSplineScene;
  if (!keep) throw new Error("Spline scenes can't be kept here.");
  const kept = await keep(url);
  const embed = normalizeEmbed({ kind: "spline", scene: kept.url, sourceUrl: kept.sourceUrl, name: "Spline scene" });
  return { type: "frame", name: "Spline scene", styles: { ...SPLINE_FRAME }, embed };
}
