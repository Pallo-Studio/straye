import type { Camera, Rect } from "../store";

// Which artboards the canvas mounts as live DOM, which it draws as a cached picture, and which it leaves out.
//
// - An artboard wholly outside the viewport, past a margin, isn't mounted: a 5,000-layer page at 100% mounts the one
//   or two artboards in view instead of all fifty. The margin to unmount is wider than the margin to mount, so a
//   pan that wobbles across the edge doesn't mount and unmount the same artboard every frame.
// - Below BITMAP_BELOW_ZOOM, artboards nobody is working in are drawn from a picture taken of them (bitmaps.ts),
//   one per content version, instead of as live layers. Selected ones, the one being typed or path-edited in, ones a
//   collaborator or agent is in, the one under the pointer and ones something has asked to keep mounted (an export)
//   stay live. One that has no current picture yet stays live if it already was (zooming out from it), and is
//   otherwise drawn as a plain box of its size and fill until its picture is ready: opening a big page zoomed out
//   mounts no layers at all, and pictures fill in while the browser is idle.
// - An artboard whose box isn't known yet (it hugs its content and was never drawn) is mounted, to be measured.

/** Extra room around the viewport, as a share of its size on each side, inside which artboards mount. */
export const MOUNT_MARGIN = 0.5;
/** Mounted artboards stay until they are this far out (a share of the viewport on each side). */
export const UNMOUNT_MARGIN = 1;
/** Below this zoom, inactive artboards draw as pictures. */
export const BITMAP_BELOW_ZOOM = 0.25;

export type BoardPlan = {
  /** Artboards drawn as live layers. */
  live: ReadonlySet<string>;
  /** Artboards drawn as a picture: the picture's URL. */
  pictures: ReadonlyMap<string, string>;
  /** Artboards drawn as a plain box while their picture is drawn. */
  placeholders: ReadonlySet<string>;
  /**
   * Live artboards that were on screen when the zoom went below BITMAP_BELOW_ZOOM: they stay live until their picture
   * is ready, rather than turning into a box in between. Others mounted at low zoom only for a while (an export, a
   * thumbnail, the pointer) go back to their box when let go.
   */
  held: ReadonlySet<string>;
  zoom: number;
};

export type PlanInput = {
  ids: readonly string[];
  camera: Camera;
  /** The viewport's size on screen. Zero before it has been measured: then everything mounts. */
  viewport: { width: number; height: number };
  boxOf: (id: string) => Rect | null;
  /** Artboards that stay live whatever the zoom: selection, editing, collaborators, pins, the pointer. */
  active: ReadonlySet<string>;
  /** A current picture of an artboard, if one has been drawn for its content as it is now. */
  pictureOf: (id: string) => string | undefined;
  /** Whether an artboard may be drawn as a picture at all (no shader or video fills, which move). */
  still: (id: string) => boolean;
  previous: BoardPlan | null;
};

function expanded(view: Rect, share: number): Rect {
  const dx = view.width * share;
  const dy = view.height * share;
  return { x: view.x - dx, y: view.y - dy, width: view.width + 2 * dx, height: view.height + 2 * dy };
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
}

/** The viewport in world units. */
export function worldViewport(camera: Camera, viewport: { width: number; height: number }): Rect {
  const zoom = camera.zoom || 1;
  return { x: -camera.x / zoom, y: -camera.y / zoom, width: viewport.width / zoom, height: viewport.height / zoom };
}

export function planBoards(input: PlanInput): BoardPlan {
  const { ids, camera, viewport, boxOf, active, pictureOf, still, previous } = input;
  const live = new Set<string>();
  const pictures = new Map<string, string>();
  const placeholders = new Set<string>();
  const held = new Set<string>();
  const result = () =>
    same(previous, live, pictures, placeholders, held, camera.zoom) ?? {
      live,
      pictures,
      placeholders,
      held,
      zoom: camera.zoom,
    };
  // Before the canvas has measured its viewport nothing is known to be in view: nothing mounts yet (a frame later
  // it does), rather than mounting every artboard of the page for one frame.
  if (!viewport.width || !viewport.height) return result();
  const view = worldViewport(camera, viewport);
  const near = expanded(view, MOUNT_MARGIN);
  const far = expanded(view, UNMOUNT_MARGIN);
  const low = camera.zoom < BITMAP_BELOW_ZOOM;
  // Zooming out past the line: what was live then is held live until its picture is drawn.
  const zoomedOut = !!previous && previous.zoom >= BITMAP_BELOW_ZOOM;
  const holding = (id: string) => (zoomedOut ? !!previous?.live.has(id) : !!previous?.held.has(id));
  for (const id of ids) {
    const box = boxOf(id);
    const shown = previous?.live.has(id) || previous?.pictures.has(id) || previous?.placeholders.has(id);
    const inView = !box || overlaps(box, shown ? far : near);
    if (!inView) {
      // Off screen: only what something needs live stays mounted (an export, the selection being nudged).
      if (active.has(id)) live.add(id);
      continue;
    }
    if (low && box && !active.has(id) && still(id)) {
      const picture = pictureOf(id);
      if (picture) {
        pictures.set(id, picture);
        continue;
      }
      if (!holding(id)) {
        placeholders.add(id);
        continue;
      }
      held.add(id);
    }
    live.add(id);
  }
  return result();
}

/** The previous plan when nothing changed, so what renders it doesn't. */
function same(
  previous: BoardPlan | null,
  live: Set<string>,
  pictures: Map<string, string>,
  placeholders: Set<string>,
  held: Set<string>,
  zoom: number,
): BoardPlan | null {
  if (
    !previous ||
    previous.zoom < BITMAP_BELOW_ZOOM !== zoom < BITMAP_BELOW_ZOOM ||
    previous.live.size !== live.size ||
    previous.pictures.size !== pictures.size ||
    previous.placeholders.size !== placeholders.size ||
    previous.held.size !== held.size
  )
    return null;
  for (const id of held) if (!previous.held.has(id)) return null;
  for (const id of live) if (!previous.live.has(id)) return null;
  for (const id of placeholders) if (!previous.placeholders.has(id)) return null;
  for (const [id, url] of pictures) if (previous.pictures.get(id) !== url) return null;
  return previous;
}
