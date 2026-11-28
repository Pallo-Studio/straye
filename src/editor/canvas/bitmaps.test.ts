import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { EditorStore } from "../store";
import { BoardPictures } from "./bitmaps";

afterEach(() => vi.unstubAllGlobals());

describe("artboard pictures", () => {
  it("take every listener they added off again when let go", () => {
    const target = new EventTarget();
    const added = vi.spyOn(target, "addEventListener");
    const removed = vi.spyOn(target, "removeEventListener");
    vi.stubGlobal("window", target);
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    const offs: Array<ReturnType<typeof vi.fn>> = [];
    const subscribe = store.subscribeField.bind(store);
    vi.spyOn(store, "subscribeField").mockImplementation((field, listener) => {
      const off = vi.fn(subscribe(field, listener));
      offs.push(off);
      return off;
    });

    const pictures = new BoardPictures(store);
    expect(added.mock.calls.length).toBeGreaterThan(0);
    expect(offs.length).toBeGreaterThan(0);
    pictures.dispose();

    expect(removed.mock.calls.map(([type]) => type).sort()).toEqual(added.mock.calls.map(([type]) => type).sort());
    for (const off of offs) expect(off).toHaveBeenCalledTimes(1);
  });
});
