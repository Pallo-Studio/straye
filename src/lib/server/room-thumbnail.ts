import type { CanvasDoc } from "@straye/doc";
import { pxValue, thumbnailNodes } from "../page-thumbnail";

// What a file's thumbnail shows when the server draws it (the backfill, rooms.ts captureThumbnail). Editors'
// browsers draw it after their own edits (src/editor/thumbnails.ts); server-side drawing after agents' edits comes
// back with Browser Rendering in Convex (PLAN.md, milestone 2).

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
