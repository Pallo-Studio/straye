import { CanvasDoc } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { groupParts, joinChunks } from "./room-storage";

const split = (bytes: Uint8Array, size: number) => {
  const out: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += size) out.push(bytes.slice(offset, offset + size));
  return out;
};
const toBuffer = (bytes: Uint8Array) => bytes.slice().buffer as ArrayBuffer;

describe("room storage layout", () => {
  it("rebuilds the doc from a chunked snapshot plus a log folded by merging updates, never re-encoding it", () => {
    const source = new Y.Doc();
    const doc = new CanvasDoc(source, { origin: "test" });
    const pageId = doc.ensurePage();
    for (let i = 0; i < 20; i++) doc.createArtboard(pageId, { name: `Before ${i}` });
    const snapshot = Y.encodeStateAsUpdate(source);
    const log: Uint8Array[] = [];
    source.on("update", (update: Uint8Array) => log.push(update));
    for (let i = 0; i < 30; i++) doc.createArtboard(pageId, { name: `After ${i}` });
    const first = Array.from(source.getMap("nodes").keys())[0] as string;
    source.getMap("nodes").delete(first);
    // foldLog: the log merged into one update, stored split, beside the untouched snapshot.
    const merged = Y.mergeUpdates(log);
    const parts = split(merged, 200).map((data, seq) => ({ id: 1, seq, data: toBuffer(data) }));
    const rebuilt = new Y.Doc();
    Y.applyUpdate(rebuilt, joinChunks(split(snapshot, 300)));
    for (const group of groupParts(parts)) Y.applyUpdate(rebuilt, joinChunks(group));
    expect(rebuilt.getMap("nodes").toJSON()).toEqual(source.getMap("nodes").toJSON());
    expect(rebuilt.getArray("pages").toJSON()).toEqual(source.getArray("pages").toJSON());
  });
  it("groups split parts by update in order", () => {
    const row = (id: number, byte: number) => ({ id, data: toBuffer(new Uint8Array([byte])) });
    const groups = groupParts([row(1, 1), row(1, 2), row(4, 3)]);
    expect(groups.map((group) => Array.from(joinChunks(group)))).toEqual([[1, 2], [3]]);
  });
});
