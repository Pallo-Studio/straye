import * as decoding from "lib0/decoding";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { MESSAGE_REFUSED, refusedMessage, wouldChange } from "./refusal";

function room() {
  const doc = new Y.Doc();
  const nodes = doc.getMap<Y.Map<string>>("nodes");
  doc.transact(() => {
    for (const id of ["a", "b", "c"]) {
      const node = new Y.Map<string>();
      node.set("name", id);
      nodes.set(id, node);
    }
  });
  // History the room already has, which every browser sends back in its delete set.
  nodes.delete("c");
  return doc;
}

/** A browser that loaded the room's doc: what it sends back on connect (sync step 2), and after an edit. */
function viewerOf(doc: Y.Doc) {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  const step2 = () => Y.encodeStateAsUpdate(copy, Y.encodeStateVector(doc));
  return { copy, step2 };
}

describe("refused writes", () => {
  it("are not flagged for a viewer who only has what the room has", () => {
    const doc = room();
    const viewer = viewerOf(doc);
    expect(wouldChange(doc, viewer.step2())).toBe(false);
    expect(wouldChange(doc, Y.encodeStateAsUpdate(doc))).toBe(false);
  });

  it("are flagged for edits, including a plain delete, and leave the room's doc as it was", () => {
    const doc = room();
    const renamer = viewerOf(doc);
    renamer.copy.getMap<Y.Map<string>>("nodes").get("a")?.set("name", "hacked");
    expect(wouldChange(doc, renamer.step2())).toBe(true);

    const deleter = viewerOf(doc);
    deleter.copy.getMap("nodes").delete("b");
    expect(wouldChange(doc, deleter.step2())).toBe(true);

    expect(doc.getMap<Y.Map<string>>("nodes").get("a")?.get("name")).toBe("a");
    expect(doc.getMap("nodes").has("b")).toBe(true);
  });

  it("frame the reason as its own message type", () => {
    const decoder = decoding.createDecoder(refusedMessage("You can only view this file."));
    expect(decoding.readVarUint(decoder)).toBe(MESSAGE_REFUSED);
    expect(decoding.readVarString(decoder)).toBe("You can only view this file.");
  });
});
