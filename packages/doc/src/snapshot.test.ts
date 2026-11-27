import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { CanvasDoc } from "./doc";
import { docFromSnapshot, restoreSnapshot, snapshotBytes, toSnapshot } from "./snapshot";

function fresh() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  const pageId = doc.ensurePage();
  return { doc, pageId };
}

describe("snapshots", () => {
  it("round-trip a file through plain data", () => {
    const { doc, pageId } = fresh();
    const board = doc.createArtboard(pageId, { name: "Hero", styles: { backgroundColor: "#fff" } });
    doc.createNode({ type: "text", text: "Hello", styles: { fontSize: 24 } }, { parentId: board });
    doc.createTokens([{ name: "color-ink", type: "color", light: "#111", dark: "#eee" }]);
    const snapshot = toSnapshot(doc);
    const copy = new CanvasDoc(docFromSnapshot(JSON.parse(JSON.stringify(snapshot))));
    expect(toSnapshot(copy)).toEqual(snapshot);
  });

  it("keep constraints, layout guides and export settings through a version and a restore", () => {
    const { doc, pageId } = fresh();
    const board = doc.createArtboard(pageId, { name: "Hero" });
    const child = doc.createNode(
      { type: "rectangle", styles: { position: "absolute" }, constraints: { horizontal: "both", vertical: "end" } },
      { parentId: board },
    );
    doc.setGuides(board, [
      { kind: "columns", count: 12, gap: 24, margin: 80, size: 0, placement: "stretch", color: "#FF0000" },
    ]);
    doc.setExports(
      [board],
      [
        { scale: "2x", format: "png" },
        { scale: "720p", format: "jpg", suffix: "" },
      ],
    );
    const snapshot = JSON.parse(JSON.stringify(toSnapshot(doc)));
    const copy = new CanvasDoc(docFromSnapshot(snapshot));
    expect(copy.node(child)?.constraints).toEqual({ horizontal: "both", vertical: "end" });
    expect(copy.node(board)?.guides?.[0]?.count).toBe(12);
    expect(copy.node(board)?.exports).toEqual([
      { scale: "2x", format: "png" },
      { scale: "720p", format: "jpg", suffix: "" },
    ]);
    doc.setConstraints([child], null);
    doc.setGuides(board, []);
    doc.setExports([board], []);
    restoreSnapshot(doc, snapshot);
    expect(toSnapshot(doc)).toEqual(snapshot);
  });

  it("restore as one undoable change that only touches what differs", () => {
    const { doc, pageId } = fresh();
    const board = doc.createArtboard(pageId, { name: "Hero", styles: { backgroundColor: "#fff" } });
    const text = doc.createNode({ type: "text", text: "Before" }, { parentId: board });
    doc.createTokens([{ name: "color-ink", type: "color", light: "#111" }]);
    const before = toSnapshot(doc);
    const boardMap = doc.nodesMap.get(board);

    doc.setText(text, "After");
    doc.updateStyles(board, { backgroundColor: "#000", padding: 12 });
    const extra = doc.createNode({ type: "rectangle" }, { parentId: board });
    doc.createPage("Second");
    doc.setTokens([{ name: "color-ink", delete: true }]);

    const undo = new Y.UndoManager([doc.pagesArray, doc.nodesMap, doc.tokensMap], {
      trackedOrigins: new Set(["restore"]),
    });
    const restorer = new CanvasDoc(doc.ydoc, { origin: "restore" });
    restoreSnapshot(restorer, before);

    expect(toSnapshot(doc)).toEqual(before);
    expect(doc.has(extra)).toBe(false);
    // The artboard kept its identity: it was edited back, not replaced.
    expect(doc.nodesMap.get(board)).toBe(boardMap);

    undo.undo();
    expect(doc.node(text)?.text).toBe("After");
    expect(doc.has(extra)).toBe(true);
    expect(doc.pages()).toHaveLength(2);
  });

  it("write the same JSON one node at a time as stringifying the whole snapshot", () => {
    const { doc, pageId } = fresh();
    const board = doc.createArtboard(pageId, { name: "Hero — été", styles: { backgroundColor: "#fff" } });
    for (let i = 0; i < 400; i++)
      doc.createNode(
        { type: "text", text: `Line ${i} ✓ ${"x".repeat(900)}`, styles: { fontSize: 12 } },
        { parentId: board },
      );
    doc.createTokens([{ name: "color-ink", type: "color", light: "#111", dark: "#eee" }]);
    doc.librariesMap.set("lib1", { fileId: "lib1", version: 2, name: "Kit" } as never);
    const bytes = snapshotBytes(doc);
    const text = new TextDecoder().decode(bytes);
    expect(text).toBe(JSON.stringify(toSnapshot(doc)));
    expect(bytes.byteLength).toBe(new TextEncoder().encode(text).byteLength);
  });

  it("write a file with no nodes or libraries", () => {
    const { doc } = fresh();
    expect(new TextDecoder().decode(snapshotBytes(doc))).toBe(JSON.stringify(toSnapshot(doc)));
  });
});
