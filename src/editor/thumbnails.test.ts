import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { THUMBNAIL_FORMAT } from "~/lib/page-thumbnail";
import { EditorStore } from "./store";
import { thumbnailIds, thumbnailStale } from "./thumbnails";

describe("thumbnailStale", () => {
  const url = "/api/assets/thumbnails/f/0123456789abcdef01234567.webp";

  it("redraws a missing picture, one older than the last edit, and one of unknown age", () => {
    const format = THUMBNAIL_FORMAT;
    expect(thumbnailStale({ thumbnailUrl: null, thumbnailAt: null, thumbnailFormat: format, lastEditedAt: 1 })).toBe(
      true,
    );
    expect(thumbnailStale({ thumbnailUrl: url, thumbnailAt: 5, thumbnailFormat: format, lastEditedAt: 9 })).toBe(true);
    expect(thumbnailStale({ thumbnailUrl: url, thumbnailAt: null, thumbnailFormat: format, lastEditedAt: 9 })).toBe(
      true,
    );
    expect(thumbnailStale({ thumbnailUrl: url, thumbnailAt: 9, thumbnailFormat: format, lastEditedAt: 9 })).toBe(false);
  });

  it("redraws a fresh picture in an older format, like the first artboard alone, or of unknown format", () => {
    expect(thumbnailStale({ thumbnailUrl: url, thumbnailAt: 9, thumbnailFormat: 1, lastEditedAt: 9 })).toBe(true);
    // A deployment whose file list predates formats sends none.
    expect(thumbnailStale({ thumbnailUrl: url, thumbnailAt: 9, lastEditedAt: 9 })).toBe(true);
  });
});

describe("thumbnailIds", () => {
  it("draws the cover once its page is open, and the first page when there is none", () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const first = store.doc.ensurePage();
    const [home, about] =
      store.edit((doc) => [
        doc.createArtboard(first, { name: "Home", styles: { width: 100, height: 100 } }),
        doc.createArtboard(first, { name: "About", styles: { width: 100, height: 100 } }),
      ]) ?? [];
    const second = store.edit((doc) => doc.createPage("Second")) as string;
    store.setPage(first);
    expect(thumbnailIds(store)).toEqual({ pageId: first, ids: [home, about] });

    store.edit((doc) => doc.setCover(first, about as string));
    expect(thumbnailIds(store)).toEqual({ pageId: first, ids: [about] });
    // Hidden, the cover no longer counts and the card goes back to the whole first page.
    store.edit((doc) => doc.setHidden([about as string], true));
    expect(thumbnailIds(store)).toEqual({ pageId: first, ids: [home] });

    const card = store.edit((doc) => doc.createArtboard(second, { name: "Card", styles: { width: 50, height: 50 } }));
    store.edit((doc) => doc.setCover(second, card as string));
    // The cover's page isn't open: wait for it rather than drawing the first page over the cover.
    expect(thumbnailIds(store)).toBeNull();
    store.setPage(second);
    expect(thumbnailIds(store)).toEqual({ pageId: second, ids: [card] });
    store.detach();
  });
});
