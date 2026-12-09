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
 * What a thumbnail shows, as in the editor: the cover someone chose (Set as thumbnail) when `pageId` holds it and it
 * is still a visible top-level layer there; else, on the first page, every visible top-level node (artboards and
 * loose nodes alike), with that page's background ("" for the canvas colour). Null when there is nothing to draw:
 * an empty first page, or a cover page whose cover has gone. On a page with more nodes than a picture draws, the
 * largest are kept, sized from their styles (the browser measures the real boxes later); a node without a px width
 * counts as the smallest.
 */
export function thumbnailPage(
  doc: CanvasDoc,
  pageId = doc.pages()[0]?.id,
): { nodeIds: string[]; background: string } | null {
  const pages = doc.pages();
  const target = pages.find((page) => page.id === pageId);
  if (!target) return null;
  const cover = target.cover ? doc.node(target.cover) : null;
  if (cover && cover.pageId === target.id && cover.parentId === null && !cover.hidden)
    return { nodeIds: [cover.id], background: target.background };
  if (target.id !== pages[0]?.id) return null;
  const firstPage = target;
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
