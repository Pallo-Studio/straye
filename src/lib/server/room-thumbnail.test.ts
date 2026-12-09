import { CanvasDoc } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { THUMBNAIL_MAX_NODES } from "../page-thumbnail";
import { thumbnailPage } from "./room-thumbnail";

describe("server thumbnails", () => {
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

describe("server thumbnails with a cover", () => {
  it("draw the chosen artboard, on any page, until it is gone", () => {
    const doc = new CanvasDoc(new Y.Doc());
    const first = doc.ensurePage();
    const second = doc.createPage("Second");
    const home = doc.createArtboard(first, { name: "Home", styles: { width: 100, height: 100 } });
    const card = doc.createArtboard(second, { name: "Card", styles: { width: 100, height: 100 } });
    doc.setPageBackground(second, "#222222");
    // No cover: the first page, and a later page draws nothing.
    expect(thumbnailPage(doc)?.nodeIds).toEqual([home]);
    expect(thumbnailPage(doc, second)).toBeNull();
    doc.setCover(second, card);
    expect(thumbnailPage(doc, second)).toEqual({ nodeIds: [card], background: "#222222" });
    doc.setHidden([card], true);
    expect(thumbnailPage(doc, second)).toBeNull();
    doc.setCover(first, home);
    expect(thumbnailPage(doc)).toEqual({ nodeIds: [home], background: "" });
    doc.deleteNodes([home]);
    expect(thumbnailPage(doc)).toBeNull();
  });
});
