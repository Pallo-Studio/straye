import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createComponent, createInstance } from "./component-ops";
import { CanvasDoc } from "./doc";
import { renderStyle } from "./render";
import { pagePathOf } from "./seo";
import type { NodeData } from "./types";

function fresh() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  const pageId = doc.ensurePage();
  return { doc, pageId };
}

describe("pages", () => {
  it("starts a file with one page, once", () => {
    const { doc, pageId } = fresh();
    expect(doc.ensurePage()).toBe(pageId);
    expect(doc.pages()).toEqual([{ id: pageId, name: "Page 1", background: "" }]);
  });

  it("adds, renames, reorders and deletes pages", () => {
    const { doc, pageId } = fresh();
    const second = doc.createPage();
    const third = doc.createPage("Marketing");
    expect(doc.pages().map((page) => page.name)).toEqual(["Page 1", "Page 2", "Marketing"]);
    doc.renamePage(second, "  Dashboard   v2 ");
    doc.movePage(third, 0);
    expect(doc.pages().map((page) => page.name)).toEqual(["Marketing", "Page 1", "Dashboard v2"]);
    doc.createArtboard(third, { name: "Hero" });
    doc.deletePage(third);
    expect(doc.pages().map((page) => page.id)).toEqual([pageId, second]);
    expect(doc.allNodes()).toHaveLength(0);
  });

  it("keeps the last page", () => {
    const { doc, pageId } = fresh();
    expect(() => doc.deletePage(pageId)).toThrow(/at least one page/);
  });

  it("does not reuse a taken page name", () => {
    const { doc } = fresh();
    doc.createPage("Page 3");
    doc.createPage();
    expect(doc.pages()[2]?.name).toBe("Page 4");
  });
});

describe("artboards", () => {
  it("creates a flex column artboard and places the next one to the right", () => {
    const { doc, pageId } = fresh();
    const first = doc.createArtboard(pageId, { name: "Desktop", styles: { width: 1440, height: 900 } });
    const second = doc.createArtboard(pageId, { name: "Mobile", styles: { width: 390, height: 844 } });
    expect(doc.node(first)?.styles).toMatchObject({
      display: "flex",
      flexDirection: "column",
      width: "1440px",
      left: "0",
      top: "0",
    });
    expect(doc.node(second)?.styles.left).toBe("1520px");
    expect(doc.isArtboard(first)).toBe(true);
    expect(doc.childIds(null, pageId)).toEqual([first, second]);
  });
});

describe("tree operations", () => {
  function tree() {
    const { doc, pageId } = fresh();
    const board = doc.createArtboard(pageId, { name: "Board" });
    const [a, b, c] = doc.insertSpecs(
      [
        { type: "frame", name: "A" },
        { type: "text", text: "B" },
        { type: "rectangle", name: "C" },
      ],
      { parentId: board },
    ) as [string, string, string];
    return { doc, pageId, board, a, b, c };
  }

  it("caps a long name at its last whole word, so its page slug reads whole too", () => {
    const { doc, pageId } = fresh();
    const long = "Case Studies and Résumés for the Harbour Studio Spring Campaign 2027";
    const board = doc.createArtboard(pageId, { name: long });
    expect(doc.node(board)?.name).toBe("Case Studies and Résumés for the Harbour Studio");
    expect(pagePathOf(doc.node(board) as NodeData)).toBe("/case-studies-and-resumes-for-the-harbour-studio");
    doc.rename(board, "x".repeat(80));
    expect(doc.node(board)?.name).toBe("x".repeat(50));
    // A name of exactly the cap stays whole.
    doc.rename(board, `${"word ".repeat(9)}abcde`);
    expect(doc.node(board)?.name).toHaveLength(50);
  });

  it("lets a shorthand reset its longhands, as CSS does", () => {
    const { doc, a } = tree();
    doc.updateStyles(a, {
      borderWidth: "1px",
      borderStyle: "solid",
      borderColor: "#FF0000",
      borderTopColor: "#00FF00",
    });
    doc.updateStyles(a, { border: "2px solid #0000FF" });
    expect(doc.node(a)?.styles).toMatchObject({ border: "2px solid #0000FF" });
    for (const long of ["borderWidth", "borderStyle", "borderColor", "borderTopColor"])
      expect(doc.node(a)?.styles).not.toHaveProperty(long);
    // A longhand written with its shorthand stays, and removing a shorthand leaves longhands alone.
    doc.updateStyles(a, { padding: "8px", paddingTop: "24px" });
    expect(doc.node(a)?.styles).toMatchObject({ padding: "8px", paddingTop: "24px" });
    doc.updateStyles(a, { padding: null });
    expect(doc.node(a)?.styles).toMatchObject({ paddingTop: "24px" });
    // On an instance, the main's longhands are overridden away.
    const main = createComponent(doc, [a]);
    const instance = createInstance(doc, main, { parentId: null });
    doc.updateStyles(instance, { padding: "4px" });
    expect(doc.node(instance)?.styles).toMatchObject({ padding: "4px" });
    expect(doc.node(instance)?.styles).not.toHaveProperty("paddingTop");
    expect(doc.node(main)?.styles).toMatchObject({ paddingTop: "24px" });
  });

  it("keeps children in insertion order and inserts at an index", () => {
    const { doc, board, a, b, c } = tree();
    expect(doc.childIds(board)).toEqual([a, b, c]);
    const d = doc.createNode({ type: "frame", name: "D" }, { parentId: board, index: 1 });
    expect(doc.childIds(board)).toEqual([a, d, b, c]);
    expect(doc.node(b)?.name).toBe("B");
  });

  it("reorders and reparents while keeping ids", () => {
    const { doc, board, a, b, c } = tree();
    doc.moveNodes([c], { parentId: board, index: 0 });
    expect(doc.childIds(board)).toEqual([c, a, b]);
    doc.moveNodes([b, c], { parentId: a });
    expect(doc.childIds(a)).toEqual([b, c]);
    expect(doc.childIds(board)).toEqual([a]);
    expect(doc.node(b)?.parentId).toBe(a);
  });

  it("refuses to move a node inside itself", () => {
    const { doc, a, b } = tree();
    doc.moveNodes([b], { parentId: a });
    expect(() => doc.moveNodes([a], { parentId: b })).toThrow(/inside itself/);
  });

  it("moves whole subtrees across pages", () => {
    const { doc, board, a } = tree();
    const other = doc.createPage("Other");
    doc.moveNodes([board], { parentId: null, pageId: other });
    expect(doc.node(a)?.pageId).toBe(other);
    expect(doc.childIds(null, other)).toEqual([board]);
  });

  it("duplicates deep, right after the original, with an id map", () => {
    const { doc, board, a, b } = tree();
    doc.moveNodes([b], { parentId: a });
    const { ids, idMap } = doc.duplicateNodes([a]);
    const copy = ids[0] as string;
    expect(doc.childIds(board).indexOf(copy)).toBe(1);
    expect(idMap[a]).toBe(copy);
    const copiedText = idMap[b] as string;
    expect(doc.node(copiedText)?.text).toBe("B");
    expect(doc.node(copiedText)?.parentId).toBe(copy);
  });

  it("moves a duplicated artboard into empty space", () => {
    const { doc, pageId, board } = tree();
    const { ids } = doc.duplicateNodes([board]);
    expect(doc.node(ids[0] as string)?.styles.left).toBe("1520px");
    expect(doc.childIds(null, pageId)).toHaveLength(2);
  });

  it("deletes subtrees", () => {
    const { doc, board, a, b } = tree();
    doc.moveNodes([b], { parentId: a });
    doc.deleteNodes([a]);
    expect(doc.has(a)).toBe(false);
    expect(doc.has(b)).toBe(false);
    expect(doc.childIds(board)).toHaveLength(1);
  });

  it("wraps siblings in a frame in their place", () => {
    const { doc, board, a, b, c } = tree();
    const frame = doc.wrapInFrame([c, b]);
    expect(doc.childIds(board)).toEqual([a, frame]);
    expect(doc.childIds(frame)).toEqual([b, c]);
  });

  it("updates, removes and normalises styles", () => {
    const { doc, a } = tree();
    doc.updateStyles(a, { width: 120, opacity: 0.5, gap: "8px", backgroundColor: "#fff" });
    doc.updateStyles([a], { backgroundColor: null, gap: "" });
    expect(doc.node(a)?.styles).toEqual({ width: "120px", opacity: "0.5" });
  });

  it("renames within 50 characters and ignores blank names", () => {
    const { doc, a } = tree();
    doc.rename(a, "x".repeat(80));
    expect(doc.node(a)?.name).toHaveLength(50);
    doc.rename(a, "   ");
    expect(doc.node(a)?.name).toHaveLength(50);
  });

  it("sets text only on text nodes", () => {
    const { doc, a, b } = tree();
    doc.setText(b, "Hello");
    expect(doc.node(b)?.text).toBe("Hello");
    expect(() => doc.setText(a, "no")).toThrow();
  });

  it("locks and hides", () => {
    const { doc, a, b } = tree();
    doc.setLocked([a], true);
    doc.setHidden([a, b], true);
    expect(doc.node(a)).toMatchObject({ locked: true, hidden: true });
    expect(doc.node(b)?.hidden).toBe(true);
  });
});

describe("tokens", () => {
  it("creates tokens with a light and a dark value", () => {
    const { doc } = fresh();
    const result = doc.createTokens([
      { name: "--color-accent", type: "color", light: "#296FF0", dark: "#2F74F2" },
      { name: "radius-md", type: "radius", light: "12px" },
      { name: "color-accent", type: "color", light: "#000" },
    ]);
    expect(result).toEqual({ created: ["color-accent", "radius-md"], skipped: ["color-accent"] });
    expect(doc.token("radius-md")).toMatchObject({ light: "12px", dark: "12px" });
    expect(doc.tokenDeclarations("dark")).toEqual({ "--color-accent": "#2F74F2", "--radius-md": "12px" });
  });

  it("renames a token and every style that uses it", () => {
    const { doc, pageId } = fresh();
    doc.createTokens([
      { name: "color-bg", type: "color", light: "#fff", dark: "#000" },
      { name: "color-surface", type: "color", light: "var(--color-bg)" },
    ]);
    const board = doc.createArtboard(pageId, { styles: { backgroundColor: "var(--color-bg)" } });
    doc.setTokens([{ name: "color-bg", rename: "color-page", dark: "#111" }]);
    expect(doc.node(board)?.styles.backgroundColor).toBe("var(--color-page)");
    expect(doc.token("color-surface")?.light).toBe("var(--color-page)");
    expect(doc.token("color-page")).toMatchObject({ light: "#fff", dark: "#111" });
    doc.setTokens([{ name: "color-page", delete: true }]);
    expect(doc.token("color-page")).toBeNull();
  });

  it("prints css with a dark block only when a value differs", () => {
    const { doc } = fresh();
    doc.createTokens([{ name: "space-4", type: "spacing", light: "16px" }]);
    expect(doc.tokensCss()).toBe(":root {\n  --space-4: 16px;\n}\n");
    doc.createTokens([{ name: "color-text", type: "color", light: "#111", dark: "#eee" }]);
    expect(doc.tokensCss()).toContain('[data-theme="dark"] {\n  --color-text: #eee;\n}');
  });
});

describe("sync", () => {
  it("converges when two docs edit the same siblings concurrently", () => {
    const left = new CanvasDoc(new Y.Doc());
    const pageId = left.ensurePage();
    const board = left.createArtboard(pageId);
    const right = new CanvasDoc(new Y.Doc());
    Y.applyUpdate(right.ydoc, Y.encodeStateAsUpdate(left.ydoc));

    left.createNode({ type: "text", text: "left" }, { parentId: board });
    right.createNode({ type: "text", text: "right" }, { parentId: board });
    Y.applyUpdate(right.ydoc, Y.encodeStateAsUpdate(left.ydoc));
    Y.applyUpdate(left.ydoc, Y.encodeStateAsUpdate(right.ydoc));

    expect(left.childIds(board)).toEqual(right.childIds(board));
    expect(left.childIds(board)).toHaveLength(2);
    // Even with equal keys there is room to insert after them.
    const third = left.createNode({ type: "text", text: "third" }, { parentId: board, index: 1 });
    expect(left.childIds(board)).toContain(third);
  });

  it("tags transactions with its origin, so undo can track them", () => {
    const doc = new CanvasDoc(new Y.Doc(), { origin: "me" });
    const pageId = doc.ensurePage();
    const undo = new Y.UndoManager([doc.pagesArray, doc.nodesMap, doc.tokensMap], {
      trackedOrigins: new Set(["me"]),
    });
    const board = doc.createArtboard(pageId);
    undo.stopCapturing();
    doc.updateStyles(board, { width: 300 });
    undo.undo();
    expect(doc.node(board)?.styles.width).toBe("1440px");
    undo.undo();
    expect(doc.has(board)).toBe(false);
    undo.redo();
    expect(doc.has(board)).toBe(true);
  });
});

describe("rendering top-level nodes", () => {
  it("draws a top-level frame that hugs its content as wide as that content, so its text never wraps", () => {
    const { doc, pageId } = fresh();
    const hug = doc.createNode(
      { type: "frame", styles: { width: "fit-content", height: "fit-content", padding: 16 } },
      { parentId: null, pageId },
    );
    const text = doc.createNode({ type: "text", text: "Get started with Straye today", styles: {} }, { parentId: hug });
    const fixed = doc.createNode({ type: "frame", styles: { width: 200 } }, { parentId: null, pageId });
    const inner = doc.createNode({ type: "frame", styles: { width: "fit-content" } }, { parentId: fixed });
    expect(renderStyle(doc.requireNode(hug)).width).toBe("max-content");
    // Inside a parent, Fit is CSS's own fit-content, as the copied code has it.
    expect(renderStyle(doc.requireNode(inner)).width).toBe("fit-content");
    expect(renderStyle(doc.requireNode(text)).width).toBeUndefined();
    expect(renderStyle(doc.requireNode(fixed)).width).toBe("200px");
  });
});
