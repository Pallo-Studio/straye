import { CanvasDoc } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { anchorRange, resolveAnchor, textType } from "./text-anchor";

function setup(text: string) {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "me" });
  const board = doc.createArtboard(doc.ensurePage());
  const id = doc.createNode({ type: "text", text }, { parentId: board });
  // Make the text a Y.Text, as the first edit does.
  doc.editText(id, 0, 0, []);
  const other = new CanvasDoc(new Y.Doc(), { origin: "them" });
  Y.applyUpdate(other.ydoc, Y.encodeStateAsUpdate(doc.ydoc));
  const sync = () => Y.applyUpdate(doc.ydoc, Y.encodeStateAsUpdate(other.ydoc));
  return { doc, id, other, sync };
}

describe("text anchors", () => {
  it("keeps a caret after a space someone adds right before it, which comparing the words can't tell", () => {
    const { doc, id, other, sync } = setup("Hello world");
    const text = textType(doc, id);
    if (!text) throw new Error("no Y.Text");
    const caret = anchorRange(text, { start: 6, end: 6 });
    other.editText(id, 5, 5, [{ text: " " }]);
    sync();
    expect(doc.node(id)?.text).toBe("Hello  world");
    expect(resolveAnchor(doc.ydoc, caret)).toEqual({ start: 7, end: 7 });
  });

  it("moves a selection by what is typed before it, and keeps words typed at its edges outside", () => {
    const { doc, id, other, sync } = setup("Read the guide");
    const text = textType(doc, id);
    if (!text) throw new Error("no Y.Text");
    const selection = anchorRange(text, { start: 9, end: 14 });
    other.editText(id, 0, 0, [{ text: "Please " }]);
    other.editText(id, 21, 21, [{ text: " now" }]);
    other.editText(id, 16, 16, [{ text: "new " }]);
    sync();
    expect(doc.node(id)?.text).toBe("Please Read the new guide now");
    expect(resolveAnchor(doc.ydoc, selection)).toEqual({ start: 20, end: 25 });
  });

  it("has no Y.Text to hold a range in for a layer inside an instance", () => {
    const { doc } = setup("x");
    expect(textType(doc, "instance;layer")).toBeNull();
  });
});
