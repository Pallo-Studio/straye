import { coverOf } from "@straye/doc";
import { useState } from "react";
import { fitExtent, pageExtent, THUMBNAIL_BOX, THUMBNAIL_MAX_NODES } from "~/lib/page-thumbnail";
import { type EditorStore, useEditor, useViewField } from "../store";

// The dashboard card's picture under the first page while its artboards are being drawn. The card holds the whole page
// (lib/page-thumbnail.ts) and the browser already has it from the dashboard, so a file opens as the design it is, not
// as a sheet of empty boxes that fill in one by one. The route's loading screen shows the same picture before this.

/** The card's picture for a store's file, while it still stands in for its first page. */
const cards = new WeakMap<EditorStore, string>();

export function setPageCard(store: EditorStore, url: string | null) {
  if (url) cards.set(store, url);
  else cards.delete(store);
}

/** Whether the card shows what the open page's artboards look like: then their placeholders leave it to be seen. */
export function hasPageCard(store: EditorStore): boolean {
  if (!cards.has(store) || store.pages()[0]?.id !== store.view.pageId) return false;
  // A cover is a picture of one layer, and a page with more artboards than a card holds leaves some out.
  return !coverOf(store.pages(), () => true) && store.childIds(null).length <= THUMBNAIL_MAX_NODES;
}

export function PagePreview() {
  const store = useEditor();
  const [failed, setFailed] = useState(false);
  const loading = useViewField("pageLoading");
  const url = cards.get(store);
  if (!url || failed || loading || !hasPageCard(store)) return null;
  const extent = pageExtent(
    store.childIds(null).flatMap((id) => (store.node(id)?.hidden ? [] : (store.rect(id) ?? []))),
  );
  if (!extent) return null;
  const { scale, x, y } = fitExtent(extent);
  return (
    <img
      alt=""
      src={url}
      draggable={false}
      data-page-preview=""
      onError={() => setFailed(true)}
      style={{
        position: "absolute",
        left: -x / scale,
        top: -y / scale,
        width: THUMBNAIL_BOX.width / scale,
        height: THUMBNAIL_BOX.height / scale,
        maxWidth: "none",
        pointerEvents: "none",
      }}
    />
  );
}
