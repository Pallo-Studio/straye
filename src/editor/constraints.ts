import { type CanvasDoc, type Constraints, constrain, px, type StyleInput } from "@straye/doc";
import type { EditorStore } from "./store";

// Constraints at work: when a frame is resized, its placed children follow their constraints (pin left,
// right, center, stretch and scale). Holding Ctrl resizes the frame on its own: children keep their place on the
// canvas, the way Figma does it.

export type ChildSnapshot = {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  constraints?: Constraints;
  /** Width and height are set in px, so they can stretch. */
  sized: { width: boolean; height: boolean };
};

/** The frame's placed children as they are before a resize. In-flow children are laid out by CSS instead. */
export function snapshotChildren(store: EditorStore, frameId: string): ChildSnapshot[] {
  const frame = store.node(frameId);
  if (frame?.type !== "frame") return [];
  return store
    .childIds(frameId)
    .map((id) => store.node(id))
    .filter((node) => !!node && node.styles.position === "absolute")
    .map((node) => {
      const n = node as NonNullable<typeof node>;
      const rect = store.rect(n.id);
      return {
        id: n.id,
        left: px(n.styles.left) ?? 0,
        top: px(n.styles.top) ?? 0,
        width: px(n.styles.width) ?? rect?.width ?? 0,
        height: px(n.styles.height) ?? rect?.height ?? 0,
        constraints: n.constraints,
        sized: { width: px(n.styles.width) !== null, height: px(n.styles.height) !== null },
      };
    });
}

/**
 * Applies a frame resize to its children. `before` and `after` are the frame's box (x and y only matter for
 * `keepInPlace`, where the frame's corner moving would otherwise carry the children with it).
 */
export function followFrame(
  doc: CanvasDoc,
  children: ChildSnapshot[],
  before: { x: number; y: number; width: number; height: number },
  after: { x: number; y: number; width: number; height: number },
  keepInPlace: boolean,
) {
  for (const child of children) {
    const styles: StyleInput = {};
    if (keepInPlace) {
      styles.left = Math.round((child.left - (after.x - before.x)) * 100) / 100;
      styles.top = Math.round((child.top - (after.y - before.y)) * 100) / 100;
    } else {
      if (!child.constraints) continue;
      const box = constrain(
        { left: child.left, top: child.top, width: child.width, height: child.height },
        child.constraints,
        before,
        after,
      );
      styles.left = Math.round(box.left * 100) / 100;
      styles.top = Math.round(box.top * 100) / 100;
      const h = child.constraints.horizontal;
      const v = child.constraints.vertical;
      if ((h === "both" || h === "scale") && child.sized.width) styles.width = Math.round(box.width * 100) / 100;
      if ((v === "both" || v === "scale") && child.sized.height) styles.height = Math.round(box.height * 100) / 100;
    }
    doc.updateStyles(child.id, styles);
  }
}
