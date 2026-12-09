// @vitest-environment happy-dom
import { nodeRuns } from "@straye/doc";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { EditorStore } from "../store";
import { stepFontSize, stepFontWeight, textStepKey } from "./commands";

// Font size, weight, letter spacing and line height keys while typing in a text: on the selected characters, or the
// whole text with only a caret.

let store: EditorStore;

function textLayer() {
  store = new EditorStore(new Y.Doc(), { readOnly: false });
  const pageId = store.doc.ensurePage();
  const id = store.edit((doc) =>
    doc.createNode(
      { type: "text", name: "Title", text: "Hello world", styles: { fontSize: "16px", fontWeight: "400" } },
      { parentId: null, pageId },
    ),
  ) as string;
  const element = document.createElement("div");
  element.style.fontSize = "16px";
  element.style.fontWeight = "400";
  document.body.append(element);
  store.elements.set(id, element);
  store.select([id]);
  return id;
}

afterEach(() => {
  store.detach();
  document.body.innerHTML = "";
});

describe("text steps while typing", () => {
  it("change only the selected characters, from their own size", () => {
    const id = textLayer();
    store.set({ editingText: id, textRange: { id, start: 0, end: 5 } });
    stepFontSize(store, 1);
    stepFontSize(store, 1);
    stepFontWeight(store, 1);
    const node = store.node(id);
    expect(node?.styles.fontSize).toBe("16px");
    const [hello, rest] = node ? nodeRuns(node) : [];
    expect(hello).toMatchObject({ text: "Hello", styles: { fontSize: "18px", fontWeight: "500" } });
    expect(rest?.text).toBe(" world");
    expect(rest?.styles?.fontSize).toBeUndefined();
  });

  it("change the whole text with only a caret", () => {
    const id = textLayer();
    store.set({ editingText: id, textRange: { id, start: 3, end: 3 } });
    stepFontSize(store, -1);
    expect(store.node(id)?.styles.fontSize).toBe("15px");
    expect(store.node(id)?.runs).toBeFalsy();
  });

  it("read Paper's keys by position", () => {
    const key = (code: string, init: { altKey?: boolean; shiftKey?: boolean }, mod: boolean) =>
      textStepKey({ code, altKey: false, shiftKey: false, ...init }, mod);
    expect(key("Period", { shiftKey: true }, true)).not.toBeNull();
    expect(key("Comma", { altKey: true }, true)).not.toBeNull();
    expect(key("Comma", { altKey: true }, false)).not.toBeNull();
    expect(key("Period", { altKey: true, shiftKey: true }, false)).not.toBeNull();
    expect(key("Period", {}, false)).toBeNull();
    expect(key("KeyB", { shiftKey: true }, true)).toBeNull();
  });
});
