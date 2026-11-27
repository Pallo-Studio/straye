import { CanvasDoc } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { THUMBNAIL_MAX_NODES } from "../page-thumbnail";
import {
  roomDrawsThumbnailFor,
  THUMBNAIL_GAP_MS,
  THUMBNAIL_QUIET_MS,
  thumbnailDueAt,
  thumbnailPage,
} from "./room-thumbnail";

describe("server thumbnails", () => {
  it("are drawn for agents' edits, not for browsers, which draw their own, nor for loads and clones", () => {
    expect(roomDrawsThumbnailFor({ userId: "agent:key1" }, false)).toBe(true);
    expect(roomDrawsThumbnailFor({ userId: "user1" }, true)).toBe(false);
    for (const origin of ["load", "init", "clone", null, undefined])
      expect(roomDrawsThumbnailFor(origin, false)).toBe(false);
  });

  it("wait for 8 quiet seconds, at most a minute after the first edit, and come at most once a minute", () => {
    const now = 1_000_000;
    // A first edit with no thumbnail yet: 8 s later.
    expect(thumbnailDueAt({ now, lastAt: 0, queuedAt: now })).toBe(now + THUMBNAIL_QUIET_MS);
    // Edits that keep coming push it back, but not past a minute after the first.
    expect(thumbnailDueAt({ now: now + 58_000, lastAt: 0, queuedAt: now })).toBe(now + THUMBNAIL_GAP_MS);
    // One drawn 10 s ago: the next waits for the minute to run out.
    expect(thumbnailDueAt({ now, lastAt: now - 10_000, queuedAt: now })).toBe(now + 50_000);
  });

  it("show every visible top-level node of the first page, with its background, like the editor's", () => {
    const doc = new CanvasDoc(new Y.Doc());
    const first = doc.ensurePage();
    expect(thumbnailPage(doc)).toBeNull();
    const second = doc.createPage("Second");
    doc.createArtboard(second, { name: "Elsewhere", styles: { width: 100, height: 100 } });
    expect(thumbnailPage(doc)).toBeNull();
    const hidden = doc.createArtboard(first, { name: "Hidden", styles: { width: 100, height: 100 } });
    doc.setHidden([hidden], true);
    expect(thumbnailPage(doc)).toBeNull();
    const shown = doc.createArtboard(first, { name: "Shown", styles: { width: 100, height: 100 } });
    const loose = doc.createNode(
      { type: "text", name: "Note", styles: { left: "-400px", top: "-80px" }, text: "Loose" },
      { parentId: null, pageId: first },
    );
    const another = doc.createArtboard(first, { name: "Another", styles: { width: 375, height: "fit-content" } });
    expect(thumbnailPage(doc)).toEqual({ nodeIds: [shown, loose, another], background: "" });
    doc.setPageBackground(first, "#101010");
    expect(thumbnailPage(doc)?.background).toBe("#101010");
  });

  it("leave the smallest nodes out of a page with very many, keeping their stacking order", () => {
    const doc = new CanvasDoc(new Y.Doc());
    const page = doc.ensurePage();
    const ids = Array.from({ length: THUMBNAIL_MAX_NODES + 5 }, (_, i) =>
      doc.createArtboard(page, { name: `A${i}`, styles: { width: i < 5 ? 10 : 400, height: 300 } }),
    );
    const drawn = thumbnailPage(doc)?.nodeIds ?? [];
    expect(drawn).toHaveLength(THUMBNAIL_MAX_NODES);
    expect(drawn).toEqual(ids.slice(5));
  });
});
