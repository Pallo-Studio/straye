import type { CanvasDoc } from "@straye/doc";
import { pxValue, thumbnailNodes } from "../page-thumbnail";

// When the server draws a file's thumbnail, and what it shows. Editors' browsers draw it after their own edits
// (src/editor/thumbnails.ts), but agents edit with no browser, so a file only agents touched would never get a
// picture: the sweep books one after agents' edits (convex/thumbnailWork.ts) and the renderer draws it
// (convex/render.ts), following the browser's rhythm: 8 s after the edits stop, at most once a minute.

export const THUMBNAIL_QUIET_MS = 8_000;
export const THUMBNAIL_GAP_MS = 60_000;
/** Drawings that fail in a row before the file waits for its next edit. */
export const THUMBNAIL_MAX_FAILURES = 3;

/**
 * When the next server thumbnail is due: once the edits have been quiet for 8 s, but no later than a minute after
 * the first edit it covers (an agent working for ten minutes still updates the card), and never sooner than a
 * minute after the last one.
 */
export function thumbnailDueAt({ now, lastAt, queuedAt }: { now: number; lastAt: number; queuedAt: number }): number {
  return Math.max(lastAt + THUMBNAIL_GAP_MS, Math.min(now + THUMBNAIL_QUIET_MS, queuedAt + THUMBNAIL_GAP_MS));
}

/**
 * What a thumbnail shows, as in the editor: every visible top-level node of the first page (artboards and loose
 * nodes alike), and that page's background ("" for the canvas colour). Null when the page has nothing to draw. On a
 * page with more nodes than a picture draws, the largest are kept, sized from their styles (the browser measures
 * the real boxes later); a node without a px width counts as the smallest.
 */
export function thumbnailPage(doc: CanvasDoc): { nodeIds: string[]; background: string } | null {
  const [firstPage] = doc.pages();
  if (!firstPage) return null;
  const entries: { id: string; area: number }[] = [];
  for (const id of doc.childIds(null, firstPage.id)) {
    const node = doc.node(id);
    if (!node || node.hidden) continue;
    const width = pxValue(node.styles.width) ?? 0;
    entries.push({ id, area: width * (pxValue(node.styles.height) ?? width) });
  }
  if (!entries.length) return null;
  return { nodeIds: thumbnailNodes(entries).map((entry) => entry.id), background: firstPage.background };
}
