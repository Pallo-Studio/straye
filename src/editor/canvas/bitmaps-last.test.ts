// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { EditorStore } from "../store";
import { BoardPictures, sameLook } from "./bitmaps";

const drawn = vi.hoisted(() => ({ during: null as null | (() => void) }));
vi.mock("modern-screenshot", () => ({
  domToBlob: async () => {
    drawn.during?.();
    return new Blob(["png"], { type: "image/png" });
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  drawn.during = null;
});

function setup() {
  const store = new EditorStore(new Y.Doc(), { readOnly: false });
  const page = store.doc.ensurePage();
  store.setPage(page);
  const id = store.doc.createNode({ type: "frame", name: "Board" }, { parentId: null, pageId: page });
  const element = document.createElement("div");
  Object.defineProperty(element, "offsetWidth", { value: 400 });
  Object.defineProperty(element, "offsetHeight", { value: 250 });
  document.body.append(element);
  store.elements.set(id, element);
  let n = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:${++n}`);
  const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const pictures = new BoardPictures(store);
  const draw = (pictures as unknown as { draw(id: string): Promise<void> }).draw.bind(pictures);
  return { store, id, pictures, draw, revoked };
}

describe("an artboard's last picture", () => {
  it("is kept when the artboard was edited while it was drawn, and tells the canvas", async () => {
    const { store, id, pictures, draw } = setup();
    const listener = vi.fn();
    pictures.subscribe(listener);
    // An agent edits the artboard while its picture is being drawn.
    drawn.during = () => store.doc.updateStyles(id, { width: "500px" });
    await draw(id);
    expect(pictures.current(id)).toBeUndefined();
    expect(pictures.last(id)).toBe("blob:1");
    expect(listener).toHaveBeenCalled();
    pictures.dispose();
    store.detach();
  });

  it("is never one of another look (tokens or preview mode)", async () => {
    const { store, id, pictures, draw } = setup();
    await draw(id);
    expect(pictures.last(id)).toBe("blob:1");
    store.set({ preview: "dark" });
    expect(pictures.last(id)).toBeUndefined();
    expect(sameLook("3:1:light", "9:1:light")).toBe(true);
    expect(sameLook("3:1:light", "3:2:light")).toBe(false);
    pictures.dispose();
    store.detach();
  });

  it("lets go of the picture it replaces only after the canvas has had time to show the new one", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { store, id, pictures, draw, revoked } = setup();
    await draw(id);
    store.doc.updateStyles(id, { width: "500px" });
    await draw(id);
    expect(pictures.current(id)).toBe("blob:2");
    expect(revoked).not.toHaveBeenCalledWith("blob:1");
    vi.advanceTimersByTime(2_000);
    expect(revoked).toHaveBeenCalledWith("blob:1");
    pictures.dispose();
    store.detach();
  });
});
