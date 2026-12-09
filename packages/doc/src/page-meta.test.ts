import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { CanvasDoc } from "./doc";
import { coverOf } from "./page-meta";
import { refreshShell, shellFromSnapshot, toShellSnapshot } from "./paged";
import { ShellDoc } from "./shell";
import { docFromSnapshot, toSnapshot } from "./snapshot";

describe("page icons, dividers and the cover", () => {
  it("read back as set, and a plain page reads as it always has", () => {
    const doc = new CanvasDoc(new Y.Doc());
    const first = doc.ensurePage();
    const second = doc.createPage("Drafts");
    expect(doc.page(first)).toEqual({ id: first, name: "Page 1", background: "" });
    doc.setPageIcon(second, "star");
    doc.setPageDivider(second, true);
    expect(doc.page(second)).toMatchObject({ icon: "star", divider: true });
    doc.setPageIcon(second, "page");
    doc.setPageIcon(first, "not-an-icon");
    doc.setPageDivider(second, false);
    expect(doc.page(second)).toEqual({ id: second, name: "Drafts", background: "" });
    expect(doc.page(first)?.icon).toBeUndefined();
  });

  it("keep one cover per file", () => {
    const doc = new CanvasDoc(new Y.Doc());
    const first = doc.ensurePage();
    const second = doc.createPage("Second");
    const hero = doc.createArtboard(first, { name: "Hero", styles: { width: 100, height: 100 } });
    const card = doc.createArtboard(second, { name: "Card", styles: { width: 100, height: 100 } });
    doc.setCover(first, hero);
    expect(doc.page(first)?.cover).toBe(hero);
    doc.setCover(second, card);
    expect(doc.page(first)?.cover).toBeUndefined();
    expect(doc.page(second)?.cover).toBe(card);
    doc.setCover(second, null);
    expect(doc.pages().some((page) => page.cover)).toBe(false);
  });

  it("survive whole-file and paged snapshots", () => {
    const doc = new CanvasDoc(new Y.Doc());
    const first = doc.ensurePage();
    const hero = doc.createArtboard(first, { name: "Hero", styles: { width: 100, height: 100 } });
    doc.setPageIcon(first, "bolt");
    doc.setPageDivider(first, true);
    doc.setCover(first, hero);
    const page = doc.page(first);
    expect(new CanvasDoc(docFromSnapshot(toSnapshot(doc))).page(first)).toEqual(page);

    const shell = new ShellDoc(doc.ydoc);
    const copy = shellFromSnapshot(toShellSnapshot(shell));
    expect(copy.pages()[0]).toEqual(page);
    const stale = shellFromSnapshot({
      ...toShellSnapshot(shell),
      pages: [{ id: first, name: "Page 1", background: "" }],
    });
    refreshShell(stale, toShellSnapshot(shell));
    expect(stale.pages()[0]).toEqual(page);
  });

  it("find the cover only while its page still has it", () => {
    const pages = [
      { id: "a", name: "A", background: "" },
      { id: "b", name: "B", background: "", cover: "n1" },
    ];
    expect(coverOf(pages, () => true)).toEqual({ pageId: "b", nodeId: "n1" });
    expect(coverOf(pages, () => false)).toBeNull();
  });
});
