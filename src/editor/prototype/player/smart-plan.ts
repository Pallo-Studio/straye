// Smart animate's plan, worked out from two snapshots of the same layers (by name path, Figma's matching rule)
// before anything moves. Pure, so it is tested without a browser; animate.ts applies it with the Web Animations API.
//
//   tween  a layer in both states: it moves from where it was, relative to its nearest matched parent (so a title
//          rides with its card), and recolours. One whose box changed size is scaled from its old box to its new
//          one, with everything inside it, so text scales like Figma's instead of re-wrapping mid-flight; the real
//          layout is there all along and shows unscaled at the end.
//   enter  a layer only in the new state: it fades in (its new parent fading in covers it).
//   exit   a layer only in the old state: a copy of it fades out inside its matched parent, so it moves (and
//          scales) with that parent on the way out. Inside a scaling parent the copy is drawn at its own size,
//          counter scaled, so it starts exactly as it was and grows with the parent like a child would.

export type Box = { x: number; y: number; width: number; height: number };
export type LayerState = { rect: Box; style: Record<string, string> };
export type Layers = Map<string, LayerState>;

export type Step =
  | {
      kind: "tween";
      path: string;
      translate: [number, number] | null;
      scale: [number, number] | null;
      from: Record<string, string>;
      to: Record<string, string>;
    }
  | { kind: "enter"; path: string; opacity: string }
  | { kind: "exit"; path: string; parent: string; box: Box; parentScale: [number, number]; opacity: string };

const EPSILON = 0.5;

export function parentPath(path: string): string | null {
  if (path === "") return null;
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}

/** Ancestors of a path, nearest first, ending with the root (""). */
function ancestors(path: string): string[] {
  const out: string[] = [];
  for (let at = parentPath(path); at !== null; at = parentPath(at)) out.push(at);
  return out;
}

/**
 * Plans a smart animate from `before` to `after`. `fixedRoot` keeps the root still (two screens' frames are
 * different frames: their contents move, not the frames); a layer changing variant tweens its root like the rest.
 */
export function planSmartAnimate(before: Layers, after: Layers, options: { fixedRoot?: boolean } = {}): Step[] {
  const steps: Step[] = [];
  const scaling = new Map<string, [number, number]>();
  const both = (path: string) => before.has(path) && after.has(path);

  for (const [path, now] of after) {
    const was = before.get(path);
    if (!was) {
      const parent = parentPath(path);
      // A new layer inside a new layer: the outer one's fade covers it.
      if (parent !== null && after.has(parent) && !before.has(parent)) continue;
      steps.push({ kind: "enter", path, opacity: now.style.opacity ?? "1" });
      continue;
    }
    const from: Record<string, string> = {};
    const to: Record<string, string> = {};
    for (const [key, value] of Object.entries(now.style)) {
      if (was.style[key] !== undefined && was.style[key] !== value) {
        from[key] = was.style[key] as string;
        to[key] = value;
      }
    }
    const insideScaling = ancestors(path).some((ancestor) => scaling.has(ancestor));
    let translate: [number, number] | null = null;
    let scale: [number, number] | null = null;
    if (!insideScaling && !(path === "" && options.fixedRoot)) {
      const anchor = ancestors(path).find(both);
      const base = (layers: Layers) => (anchor !== undefined ? layers.get(anchor)?.rect : undefined);
      const oldBase = base(before) ?? { x: 0, y: 0 };
      const newBase = base(after) ?? { x: 0, y: 0 };
      const dx = was.rect.x - oldBase.x - (now.rect.x - newBase.x);
      const dy = was.rect.y - oldBase.y - (now.rect.y - newBase.y);
      if (Math.abs(dx) > EPSILON || Math.abs(dy) > EPSILON) translate = [dx, dy];
      const resized =
        Math.abs(was.rect.width - now.rect.width) > EPSILON || Math.abs(was.rect.height - now.rect.height) > EPSILON;
      if (resized && now.rect.width > 0 && now.rect.height > 0) {
        scale = [was.rect.width / now.rect.width, was.rect.height / now.rect.height];
        scaling.set(path, scale);
      }
    }
    if (translate || scale || Object.keys(from).length) steps.push({ kind: "tween", path, translate, scale, from, to });
  }

  for (const [path, was] of before) {
    if (after.has(path)) continue;
    const parent = parentPath(path);
    // Only the outermost layer that went: its copy carries its children.
    if (parent === null || !after.has(parent) || !before.has(parent)) continue;
    const old = before.get(parent)?.rect as Box;
    // Inside a parent drawn scaled (its own scale, or one it rides in), the copy's box is in the parent's new
    // coordinates: the scale brings it back to where it was at the start.
    const [sx, sy] = [parent, ...ancestors(parent)].map((at) => scaling.get(at)).find(Boolean) ?? [1, 1];
    steps.push({
      kind: "exit",
      path,
      parent,
      box: {
        x: (was.rect.x - old.x) / sx,
        y: (was.rect.y - old.y) / sy,
        width: was.rect.width / sx,
        height: was.rect.height / sy,
      },
      parentScale: [sx, sy],
      opacity: was.style.opacity ?? "1",
    });
  }
  return steps;
}
