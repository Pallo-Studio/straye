import { useEffect, useRef } from "react";
import {
  fitExtent,
  pageExtent,
  type Rect,
  THUMBNAIL_BOX,
  THUMBNAIL_DENSITY,
  thumbnailNodes,
} from "~/lib/page-thumbnail";
import { freezeShaderLayers } from "./shaders/scheduler";
import type { EditorStore } from "./store";
import { freezeVideoLayers } from "./video-fill/freeze";

// Dashboard thumbnails: after someone edits, the whole first page is drawn to a small WebP (src/lib/page-thumbnail.ts)
// and stored in R2 through the room's thumbnail route. Throttled, and only by editors, so a busy file uploads at
// most once a minute and viewers never do.

const QUIET_MS = 8_000;
const MIN_GAP_MS = 60_000;

export { thumbnailStale } from "./thumbnail-stale";

/** The first page's visible top-level nodes, in stacking order. Null when it isn't open. */
function firstPageIds(store: EditorStore): { pageId: string; ids: string[] } | null {
  const [firstPage] = store.pages();
  if (!firstPage || store.view.pageId !== firstPage.id) return null;
  return { pageId: firstPage.id, ids: store.childIds(null, firstPage.id).filter((id) => !store.node(id)?.hidden) };
}

/**
 * Draws the first page as the dashboard card shows it: every visible top-level node in its place, the group fit to
 * THUMBNAIL_BOX and centred, on the page's background (transparent for the canvas colour). Null when the page is
 * empty or not open. Artboards off screen aren't mounted (canvas/board-plan.ts): the ones drawn are mounted while
 * they are copied, and ones whose box only the DOM knows are mounted first to be measured.
 */
export async function renderPageThumbnail(store: EditorStore): Promise<Blob | null> {
  const page = firstPageIds(store);
  if (!page?.ids.length) return null;
  const unknown = page.ids.filter((id) => !store.rect(id));
  const releaseUnknown = unknown.length ? await store.mounted(unknown) : () => {};
  let releaseDrawn = () => {};
  try {
    // Boxes in world units, so rotation and auto sizes count as they are drawn.
    const nodes = page.ids.flatMap((id) => {
      const rect = store.rect(id);
      return rect ? [{ id, rect }] : [];
    });
    if (nodes.length !== page.ids.length) return null;
    const extent = pageExtent(nodes.map((node) => node.rect));
    if (!extent) return null;
    const picked = thumbnailNodes(nodes.map((node) => ({ ...node, area: node.rect.width * node.rect.height })));
    releaseDrawn = await store.mounted(picked.map((node) => node.id));
    releaseUnknown();
    const drawn = picked.flatMap((node) => {
      const element = store.elements.get(node.id);
      return element?.isConnected ? [{ ...node, element }] : [];
    });
    if (drawn.length !== picked.length) return null;
    return await drawThumbnail(store, page.pageId, extent, drawn);
  } finally {
    releaseUnknown();
    releaseDrawn();
  }
}

async function drawThumbnail(
  store: EditorStore,
  pageId: string,
  extent: Rect,
  drawn: { element: HTMLElement; rect: Rect }[],
): Promise<Blob | null> {
  const fit = fitExtent(extent);
  const [{ domToBlob }] = await Promise.all([import("modern-screenshot"), document.fonts?.ready]);

  // Draw copies outside the canvas, in a world of their own that carries the canvas world's tokens and base type
  // but the thumbnail's transform. Top-level nodes are absolutely placed, so each copy keeps its place.
  const source = drawn[0]?.element.closest<HTMLElement>("[data-world]");
  const background = store.pages().find((candidate) => candidate.id === pageId)?.background ?? "";
  const host = document.createElement("div");
  host.style.cssText = `position: fixed; left: -100000px; top: 0; width: ${THUMBNAIL_BOX.width}px; height: ${THUMBNAIL_BOX.height}px; overflow: hidden; pointer-events: none; background: ${background || "transparent"};`;
  const world = document.createElement("div");
  world.style.cssText = source?.style.cssText ?? "";
  world.style.position = "absolute";
  world.style.left = "0";
  world.style.top = "0";
  world.style.transformOrigin = "0 0";
  world.style.transform = `translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})`;
  const copies = drawn.map((node) => ({ original: node.element, copy: node.element.cloneNode(true) as HTMLElement }));
  for (const { copy } of copies) world.appendChild(copy);
  host.appendChild(world);
  document.body.appendChild(host);
  try {
    // A cloned canvas comes out blank: shader fills are drawn again, at the size they take in the picture.
    await Promise.all(
      copies.map(({ original, copy }) => freezeShaderLayers(original, copy, fit.scale * THUMBNAIL_DENSITY)),
    );
    // Video fills draw their poster (video-fill/freeze.ts).
    await Promise.all(
      copies.map(({ original, copy }) => freezeVideoLayers(original, copy, fit.scale * THUMBNAIL_DENSITY)),
    );
    const blob = await domToBlob(host, {
      width: THUMBNAIL_BOX.width,
      height: THUMBNAIL_BOX.height,
      scale: THUMBNAIL_DENSITY,
      type: "image/webp",
      quality: 0.85,
      backgroundColor: null,
    });
    if (!blob) throw new Error("The thumbnail came out empty.");
    return blob;
  } finally {
    host.remove();
  }
}

/** Whether a stored thumbnail no longer loads (deleted from storage, or never written): then it is drawn again. */
async function thumbnailMissing(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { cache: "no-store" });
    await response.body?.cancel();
    return response.status === 404 || response.status === 410;
  } catch {
    // Offline or a network blip says nothing about the picture.
    return false;
  }
}

/**
 * Returns `flush`, which draws a pending thumbnail now; call it before leaving the editor. `stale` (read when the
 * file opens) draws one soon after opening even without an edit, and so does a `thumbnailUrl` that no longer loads.
 */
export function useThumbnails(
  store: EditorStore,
  upload: (blob: Blob) => Promise<void>,
  stale = false,
  thumbnailUrl: string | null = null,
): () => Promise<void> {
  const flush = useRef<() => Promise<void>>(async () => {});
  // The upload function is rebuilt whenever the editor re-renders (a new room object comes with every Convex
  // update, and every edit brings one). Read it through a ref, so a re-render never tears down the pending capture.
  const uploadRef = useRef(upload);
  uploadRef.current = upload;
  const staleAtOpen = useRef(stale);
  const urlAtOpen = useRef(thumbnailUrl);
  useEffect(() => {
    if (store.view.readOnly) return;
    let dirty = staleAtOpen.current;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;
    let disposed = false;

    const capture = async (now = false) => {
      timer = null;
      if (!dirty || running) return;
      const wait = last + MIN_GAP_MS - Date.now();
      if (wait > 0 && !now) {
        timer = setTimeout(() => void capture(), wait);
        return;
      }
      // The first page has to be open to be drawn: try again once it is. An empty page keeps the card as it is.
      if (!firstPageIds(store)?.ids.length) return;
      running = true;
      dirty = false;
      last = Date.now();
      try {
        const blob = await renderPageThumbnail(store);
        if (blob) await uploadRef.current(blob);
      } catch (error) {
        dirty = true;
        console.warn("Thumbnail upload failed", error);
      } finally {
        running = false;
      }
    };

    flush.current = () => capture(true);

    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      if (origin !== store.origin) return;
      dirty = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void capture(), QUIET_MS);
    };
    // Every doc the store holds: a paged file's shell and each page it loads, as well as a whole-file doc.
    const unobserve = store.observeUpdates(onUpdate);
    if (dirty) timer = setTimeout(() => void capture(), QUIET_MS);
    else if (urlAtOpen.current) {
      // A card whose picture fails to load (the dashboard falls back to Empty) is redrawn on this open.
      void thumbnailMissing(urlAtOpen.current).then((missing) => {
        if (!missing || dirty || disposed) return;
        dirty = true;
        if (!timer && !running) timer = setTimeout(() => void capture(), QUIET_MS);
      });
    }
    // Opening the first page after editing elsewhere is a chance to catch up.
    const unsubscribe = store.subscribe(() => {
      if (dirty && !timer && !running) timer = setTimeout(() => void capture(), QUIET_MS);
    });
    return () => {
      disposed = true;
      unobserve();
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, [store]);
  return () => flush.current();
}
