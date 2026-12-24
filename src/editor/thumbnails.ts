import { bakeAnimations, coverOf, freezeAnimations } from "@straye/doc";
import { useEffect, useRef } from "react";
import { fitExtent, pageExtent, THUMBNAIL_BOX, THUMBNAIL_DENSITY, thumbnailNodes } from "~/lib/page-thumbnail";
import { freezeEmbedLayers } from "./embeds/freeze";
import { freezeShaderLayers } from "./shaders/scheduler";
import type { EditorStore } from "./store";
import { freezeVideoLayers } from "./video-fill/freeze";

// Dashboard thumbnails: after someone edits, the whole first page is drawn to a small WebP (src/lib/page-thumbnail.ts)
// and stored in R2 through the room's thumbnail route. Throttled, and only by editors, so a busy file uploads at
// most once a minute and viewers never do.

const QUIET_MS = 8_000;
const MIN_GAP_MS = 60_000;
/**
 * Above this many layers on the first page, the card is drawn on the server (convex/thumbnailWork.ts request)
 * instead: copying a page that size in the browser takes seconds of main-thread work and stalls the canvas.
 */
export const SERVER_DRAWN_LAYERS = 1_500;

/** How many layers the drawn page holds, from its meta in the shell (published by the server). */
function pageLayers(store: EditorStore, pageId: string): number {
  return store.shell?.pageMeta(pageId)?.nodeCount || 0;
}

export { thumbnailStale } from "./thumbnail-stale";

/**
 * What the card draws: the cover layer someone chose (Set as thumbnail), or the first page's visible top-level
 * nodes, in stacking order. Null when the page that holds them isn't open. A cover on the open page that was deleted,
 * hidden or moved into a frame no longer counts, and the card goes back to the first page.
 */
export function thumbnailIds(store: EditorStore): { pageId: string; ids: string[] } | null {
  const pages = store.pages();
  const open = store.view.pageId;
  const cover = coverOf(pages, (pageId, nodeId) => {
    if (pageId !== open) return true;
    const node = store.node(nodeId);
    return node?.pageId === pageId && node.parentId === null && !node.hidden;
  });
  if (cover) return cover.pageId === open ? { pageId: open, ids: [cover.nodeId] } : null;
  const [firstPage] = pages;
  if (!firstPage || open !== firstPage.id) return null;
  return { pageId: firstPage.id, ids: store.childIds(null, firstPage.id).filter((id) => !store.node(id)?.hidden) };
}

/**
 * Draws the card as the dashboard shows it: the cover, or every visible top-level node of the first page, in its
 * place, the group fit to THUMBNAIL_BOX and centred, on the page's background (transparent for the canvas colour).
 * Null when there is nothing to draw or its page is not open.
 *
 * Artboards off screen aren't mounted (canvas/board-plan.ts). Ones whose box only the DOM knows are mounted first to
 * be measured; the ones drawn are mounted a few at a time, copied, and let go again, so drawing a thumbnail of a big
 * page never mounts every layer of it at once.
 */
export async function renderPageThumbnail(store: EditorStore): Promise<Blob | null> {
  const page = thumbnailIds(store);
  if (!page?.ids.length) return null;
  const unknown = page.ids.filter((id) => !store.rect(id));
  for (let at = 0; at < unknown.length; at += MOUNT_BATCH) {
    const release = await store.mounted(unknown.slice(at, at + MOUNT_BATCH));
    // Measured while mounted; the layout cache keeps the box once it is read.
    for (const id of unknown.slice(at, at + MOUNT_BATCH)) store.rect(id);
    release();
  }
  // Boxes in world units, so rotation and auto sizes count as they are drawn.
  const nodes = page.ids.flatMap((id) => {
    const rect = store.rect(id);
    return rect ? [{ id, rect }] : [];
  });
  if (nodes.length !== page.ids.length) return null;
  const extent = pageExtent(nodes.map((node) => node.rect));
  if (!extent) return null;
  const drawn = thumbnailNodes(nodes.map((node) => ({ ...node, area: node.rect.width * node.rect.height })));
  const fit = fitExtent(extent);
  const [{ domToBlob }] = await Promise.all([import("modern-screenshot"), document.fonts?.ready]);

  // Draw copies outside the canvas, in a world of their own that carries the canvas world's tokens and base type
  // but the thumbnail's transform. Top-level nodes are absolutely placed, so each copy keeps its place.
  const source = store.viewport?.querySelector<HTMLElement>("[data-world]");
  const background = store.pages().find((candidate) => candidate.id === page.pageId)?.background ?? "";
  const host = document.createElement("div");
  host.style.cssText = `position: fixed; left: -100000px; top: 0; width: ${THUMBNAIL_BOX.width}px; height: ${THUMBNAIL_BOX.height}px; overflow: hidden; pointer-events: none; background: ${background || "transparent"};`;
  const world = document.createElement("div");
  world.style.cssText = source?.style.cssText ?? "";
  world.style.position = "absolute";
  world.style.left = "0";
  world.style.top = "0";
  world.style.transformOrigin = "0 0";
  world.style.transform = `translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})`;
  host.appendChild(world);
  document.body.appendChild(host);
  try {
    for (let at = 0; at < drawn.length; at += MOUNT_BATCH) {
      const batch = drawn.slice(at, at + MOUNT_BATCH);
      const release = await store.mounted(batch.map((node) => node.id));
      try {
        for (const node of batch) {
          const original = store.elements.get(node.id);
          if (!original?.isConnected) return null;
          const copy = original.cloneNode(true) as HTMLElement;
          // Clipping artboards skip drawing off screen (content-visibility); this copy is off screen and must draw.
          copy.style.contentVisibility = "visible";
          world.appendChild(copy);
          // Animations show their poster frame, held in the copy's styles (@straye/doc motion-freeze.ts).
          freezeAnimations(copy);
          bakeAnimations(copy);
          // A cloned canvas comes out blank: shader fills are drawn again, at the size they take in the picture.
          await freezeShaderLayers(original, copy, fit.scale * THUMBNAIL_DENSITY);
          // Video fills draw their poster (video-fill/freeze.ts).
          await freezeVideoLayers(original, copy, fit.scale * THUMBNAIL_DENSITY);
          // Embeds draw their poster frame (embeds/freeze.ts).
          await freezeEmbedLayers(original, copy, fit.scale * THUMBNAIL_DENSITY);
        }
      } finally {
        release();
      }
    }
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

/** Artboards mounted at once while a thumbnail is drawn. */
const MOUNT_BATCH = 4;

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
 * Returns `flush`, which has a pending thumbnail drawn (by the server when it can); call it on leaving the editor. `stale` (read when the
 * file opens) draws one soon after opening even without an edit, and so does a `thumbnailUrl` that no longer loads.
 */
export function useThumbnails(
  store: EditorStore,
  upload: (blob: Blob) => Promise<void>,
  stale = false,
  thumbnailUrl: string | null = null,
  /** Asks the server to draw the card instead (big pages, and on leaving the file). */
  requestServer?: () => Promise<void>,
  /** Whether the server has anything to draw with. Until it is known to, leaving draws the card here. */
  serverDraws = false,
): () => Promise<void> {
  const flush = useRef<() => Promise<void>>(async () => {});
  // The upload function is rebuilt whenever the editor re-renders (a new room object comes with every Convex
  // update, and every edit brings one). Read it through a ref, so a re-render never tears down the pending capture.
  const uploadRef = useRef(upload);
  uploadRef.current = upload;
  const requestRef = useRef(requestServer);
  requestRef.current = requestServer;
  const serverDrawsRef = useRef(serverDraws);
  serverDrawsRef.current = serverDraws;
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
      // The page drawn (the cover's, or the first) has to be open: try again once it is. An empty page keeps the
      // card as it is.
      const target = thumbnailIds(store);
      if (!target?.ids.length) return;
      running = true;
      dirty = false;
      last = Date.now();
      try {
        if (requestRef.current && pageLayers(store, target.pageId) > SERVER_DRAWN_LAYERS) {
          await requestRef.current();
          return;
        }
        const blob = await renderPageThumbnail(store);
        if (blob) await uploadRef.current(blob);
      } catch (error) {
        dirty = true;
        console.warn("Thumbnail upload failed", error);
      } finally {
        running = false;
      }
    };

    // Leaving the file: the server draws the card from what was saved, whatever the page's size, and nothing is waited
    // for. Drawing it here held the person in the file for up to a few seconds after they pressed Back.
    flush.current = async () => {
      const request = requestRef.current;
      if (!request || !serverDrawsRef.current) return capture(true);
      if (!dirty) return;
      dirty = false;
      void request().catch((error: unknown) => console.warn("Thumbnail request failed", error));
    };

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
