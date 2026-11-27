import { CanvasDoc } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { docVersionKey } from "./room-versions";

describe("docVersionKey", () => {
  it("is the same for a copy holding the same edits and changes with any edit, deletions included", async () => {
    const ydoc = new Y.Doc();
    const doc = new CanvasDoc(ydoc, { origin: "test" });
    const pageId = doc.ensurePage();
    const before = await docVersionKey(ydoc);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc));
    expect(await docVersionKey(copy)).toBe(before);
    doc.createArtboard(pageId, { name: "Hero" });
    const created = await docVersionKey(ydoc);
    expect(created).not.toBe(before);
    // A browser reconnecting with nothing new leaves it alone.
    Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(copy));
    expect(await docVersionKey(ydoc)).toBe(created);
    // Deleting adds no new items, only to the delete set: still a change worth a version.
    ydoc.getMap("nodes").delete(Array.from(ydoc.getMap("nodes").keys())[0] as string);
    expect(await docVersionKey(ydoc)).not.toBe(created);
  });
});
