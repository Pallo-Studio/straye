// Which Spline scenes play live. Each live scene is a WebGL context of its own, and a browser keeps about 16 for a
// page before it drops the oldest, which would blank a shader fill or another scene without warning. So at most
// MAX_LIVE_SPLINE scenes play at once; the others on screen show their poster with a click-to-play overlay.
// Pure, so the rule is tested without a browser (spline-player.ts applies it).

/** The most Spline scenes that play at once, on screen or kept from just before they left it. */
export const MAX_LIVE_SPLINE = 4;

export type LiveCandidate = {
  id: number;
  /** On screen (the motion clock's IntersectionObserver). */
  visible: boolean;
  /** Playing now. */
  live: boolean;
  /** When it was last clicked to play (0: never): the most recent click wins a place first. */
  pinned: number;
  /** Mount order: the first scenes on the page get places before later ones. */
  order: number;
  /**
   * Drawn in front of the canvas (the prototype player, which covers it): first for a place, since the canvas
   * scenes underneath still count as on screen to the IntersectionObserver.
   */
  front?: boolean;
};

const priority = (a: LiveCandidate, b: LiveCandidate) =>
  Number(!!b.front) - Number(!!a.front) || b.pinned - a.pinned || Number(b.live) - Number(a.live) || a.order - b.order;

/**
 * The scenes that should play: scenes on screen first (the prototype player's, clicked ones, then the ones already
 * playing so nothing flips back and forth, then page order), up to `max`. Places left over keep scenes that are
 * playing but off screen, so scrolling back to one doesn't load it again; one on screen that needs the place takes
 * it from them.
 */
export function planLiveScenes(layers: LiveCandidate[], max = MAX_LIVE_SPLINE): Set<number> {
  const live = new Set<number>();
  for (const layer of layers.filter((entry) => entry.visible).sort(priority)) {
    if (live.size >= max) break;
    live.add(layer.id);
  }
  for (const layer of layers.filter((entry) => !entry.visible && entry.live).sort(priority)) {
    if (live.size >= max) break;
    live.add(layer.id);
  }
  return live;
}
