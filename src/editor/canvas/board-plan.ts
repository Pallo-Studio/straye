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
// - Below BITMAP_BELOW_ZOOM, an artboard live only because someone else is in it (an agent working on it, a
//   collaborator's selection or cursor) is covered by its last picture while the camera moves: it stays mounted, its
//   layers are skipped (content-visibility) and the picture is drawn over them, so a pan or zoom doesn't paint every
//   layer of every artboard agents are working on each frame. One not mounted yet (a page just opened, one coming
//   into view) is drawn from its picture meanwhile. Once the camera rests it is live again, as before.

// - Mounting is spread over frames (node-view.tsx): an artboard coming into view that `admit` holds back waits as its
//   last picture, or a box of its size and fill, so a pan onto a row of busy artboards never stops to mount them all.

/** Extra room around the viewport, as a share of its size on each side, inside which artboards mount. */
export const MOUNT_MARGIN = 0.5;
/** Mounted artboards stay until they are this far out (a share of the viewport on each side). */
export const UNMOUNT_MARGIN = 1;
/**
 * An artboard with a current picture goes live only this near the viewport, and goes back to its picture past the
 * second: at 30% zoom the margins above hold five times the artboards on screen, thousands of layers nobody sees that
 * every frame of a pan still went through.
 */
export const LIVE_MARGIN = 0.1;
export const LIVE_KEEP_MARGIN = 0.4;
/** How long after the camera last moved it counts as resting (canvas.tsx gives the world a layer until then). */
export const CAMERA_SETTLE_MS = 200;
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
  /** Live artboards drawn from their last picture while the camera moves: the picture's URL. */
  covered: ReadonlyMap<string, string>;
  /** Artboards to be mounted, held back by `admit`: drawn as a picture or a placeholder until then. */
  waiting: ReadonlySet<string>;
  zoom: number;
};

export type PlanInput = {
  ids: readonly string[];
  camera: Camera;
  /** The viewport's size on screen. Zero before it has been measured: then everything mounts. */
  viewport: { width: number; height: number };
  boxOf: (id: string) => Rect | null;
  /** Artboards that stay live whatever the zoom: selection, editing, pins, the pointer. */
  active: ReadonlySet<string>;
  /**
   * Artboards live because someone else is in them: an agent's work, a collaborator's selection or cursor. Below
   * BITMAP_BELOW_ZOOM they are covered by their last picture while the camera moves.
   */
  others?: ReadonlySet<string>;
  /** Whether the camera is moving (a pan or zoom under way) or a page has just opened. */
  moving?: boolean;
  /** The last picture drawn of an artboard, even if it has been edited since. */
  lastPictureOf?: (id: string) => string | undefined;
  /** A current picture of an artboard, if one has been drawn for its content as it is now. */
  pictureOf: (id: string) => string | undefined;
  /** Whether an artboard may be drawn as a picture at all (no shader or video fills, which move). */
  still: (id: string) => boolean;
  /** Whether an artboard not mounted yet may mount now. Everything may when it isn't given. */
  admit?: (id: string) => boolean;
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
  const { ids, camera, viewport, boxOf, pictureOf, still, previous } = input;
  const others = input.others ?? EMPTY;
  const active = others.size ? new Set([...input.active, ...others]) : input.active;
  const live = new Set<string>();
  const pictures = new Map<string, string>();
  const placeholders = new Set<string>();
  const held = new Set<string>();
  const covered = new Map<string, string>();
  const waiting = new Set<string>();
  const result = () =>
    same(previous, live, pictures, placeholders, held, covered, waiting, camera.zoom) ?? {
      live,
      pictures,
      placeholders,
      held,
      covered,
      waiting,
      zoom: camera.zoom,
    };
  // Before the canvas has measured its viewport nothing is known to be in view: nothing mounts yet (a frame later
  // it does), rather than mounting every artboard of the page for one frame.
  if (!viewport.width || !viewport.height) return result();
  const view = worldViewport(camera, viewport);
  const near = expanded(view, MOUNT_MARGIN);
  const far = expanded(view, UNMOUNT_MARGIN);
  const close = expanded(view, LIVE_MARGIN);
  const kept = expanded(view, LIVE_KEEP_MARGIN);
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
    // Someone else's artboard not mounted yet, while the camera moves or a page has just opened: drawn from its
    // picture until things rest, so the first frame of a page doesn't wait on mounting every layer agents are in.
    if (low && box && input.moving && others.has(id) && !input.active.has(id) && !previous?.live.has(id) && still(id)) {
      const picture = pictureOf(id) ?? input.lastPictureOf?.(id);
      if (picture) {
        pictures.set(id, picture);
        continue;
      }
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
    if (!low && box && !active.has(id) && !overlaps(box, previous?.live.has(id) ? kept : close) && still(id)) {
      const picture = pictureOf(id);
      if (picture) {
        pictures.set(id, picture);
        continue;
      }
    }
    if (box && !input.active.has(id) && !previous?.live.has(id) && input.admit && !input.admit(id)) {
      waiting.add(id);
      const picture = still(id) ? (pictureOf(id) ?? input.lastPictureOf?.(id)) : undefined;
      if (picture) pictures.set(id, picture);
      else placeholders.add(id);
      continue;
    }
    live.add(id);
    // Someone else's artboard, at low zoom, while the camera moves: drawn from its last picture over its layers.
    if (low && input.moving && others.has(id) && !input.active.has(id) && still(id)) {
      const picture = pictureOf(id) ?? input.lastPictureOf?.(id);
      if (picture) covered.set(id, picture);
    }
  }
  return result();
}

const EMPTY: ReadonlySet<string> = new Set();

/** The previous plan when nothing changed, so what renders it doesn't. */
function same(
  previous: BoardPlan | null,
  live: Set<string>,
  pictures: Map<string, string>,
  placeholders: Set<string>,
  held: Set<string>,
  covered: Map<string, string>,
  waiting: Set<string>,
  zoom: number,
): BoardPlan | null {
  if (
    !previous ||
    previous.zoom < BITMAP_BELOW_ZOOM !== zoom < BITMAP_BELOW_ZOOM ||
    previous.live.size !== live.size ||
    previous.pictures.size !== pictures.size ||
    previous.placeholders.size !== placeholders.size ||
    previous.held.size !== held.size ||
    previous.covered.size !== covered.size ||
    previous.waiting.size !== waiting.size
  )
    return null;
  for (const id of held) if (!previous.held.has(id)) return null;
  for (const id of waiting) if (!previous.waiting.has(id)) return null;
  for (const id of live) if (!previous.live.has(id)) return null;
  for (const id of placeholders) if (!previous.placeholders.has(id)) return null;
  for (const [id, url] of pictures) if (previous.pictures.get(id) !== url) return null;
  for (const [id, url] of covered) if (previous.covered.get(id) !== url) return null;
  return previous;
}
