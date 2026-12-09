import type { Rect } from "../store";

// Which "an agent is working here" outlines the canvas draws, and when it hides them. An agent's working set holds
// every node it touched lately, nested parts included (a nav bar, a CTA row, a logo strip), and outlining each one
// boxed the whole design. So the outline goes on the top-level frame the work sits in, once however many parts or
// agents are on it, and steps aside whenever a person is looking at that frame. Pure, so tests can run it.

/** The top-level frames `nodeIds` sit in, each once, in first-seen order. `rootOf` is the layout's (itself at top level). */
export function workingRoots(nodeIds: Iterable<string>, rootOf: (id: string) => string): string[] {
  return [...new Set(Array.from(nodeIds, rootOf))];
}

/** A frame whose visible part covers this much of the canvas is the one being looked at. */
export const FILLS_VIEWPORT = 0.6;

/** How much of the viewport (0 to 1) a screen-space rect covers. */
export function viewportCover(rect: Rect, viewport: { width: number; height: number }): number {
  const area = viewport.width * viewport.height;
  if (area <= 0) return 0;
  const width = Math.max(0, Math.min(rect.x + rect.width, viewport.width) - Math.max(rect.x, 0));
  const height = Math.max(0, Math.min(rect.y + rect.height, viewport.height) - Math.max(rect.y, 0));
  return (width * height) / area;
}

/** Whether a screen-space rect runs past an edge of the viewport, as a frame does once zoomed in past fitting. */
const overflows = (rect: Rect, viewport: { width: number; height: number }) =>
  rect.x < 0 || rect.y < 0 || rect.x + rect.width > viewport.width || rect.y + rect.height > viewport.height;

/**
 * Whether a working frame's outline steps aside: this person has it (or something in it) selected or hovered, or is
 * zoomed in on it, so it fills most of the canvas and runs past its edges. A frame fitted to the screen keeps its
 * outline, as that is the usual view of a one-frame file. The tag stays either way, so the signal isn't lost.
 */
export function outlineHidden(
  rootId: string,
  screen: Rect,
  viewport: { width: number; height: number },
  engaged: ReadonlySet<string>,
): boolean {
  return engaged.has(rootId) || (viewportCover(screen, viewport) >= FILLS_VIEWPORT && overflows(screen, viewport));
}
