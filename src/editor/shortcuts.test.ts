// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Interactions } from "./canvas/interactions";
import { useShortcuts } from "./shortcuts";
import { EditorStore } from "./store";

// The browser's own keys (reload, hard reload, the address bar, tabs, devtools) must reach the browser on a Mac,
// while the editor's shortcuts keep working.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let store: EditorStore;
let layer: string;

function Shortcuts({ store }: { store: EditorStore }) {
  useShortcuts(store, new Interactions(store));
  return null;
}

beforeEach(async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  store = new EditorStore(new Y.Doc(), { readOnly: false });
  const pageId = store.doc.ensurePage();
  const [id] =
    store.edit((doc) => doc.insertSpecs([{ type: "frame", name: "Card" }], { parentId: null, pageId })) ?? [];
  layer = id as string;
  store.select([layer]);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(Shortcuts, { store })));
});

afterEach(() => {
  act(() => root.unmount());
  store.detach();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const press = (key: string, code: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...init });
  act(() => {
    document.body.dispatchEvent(event);
  });
  return event;
};

describe("the browser's keys in the editor", () => {
  it("lets Cmd R reload, even with a layer selected", () => {
    expect(press("r", "KeyR", { metaKey: true }).defaultPrevented).toBe(false);
    expect(store.view.renaming).toBeFalsy();
  });

  it("lets Cmd Shift R, Cmd L, Cmd T, Cmd W and the devtools keys through", () => {
    expect(press("R", "KeyR", { metaKey: true, shiftKey: true }).defaultPrevented).toBe(false);
    expect(press("l", "KeyL", { metaKey: true }).defaultPrevented).toBe(false);
    expect(press("t", "KeyT", { metaKey: true }).defaultPrevented).toBe(false);
    expect(press("w", "KeyW", { metaKey: true }).defaultPrevented).toBe(false);
    expect(press("F12", "F12").defaultPrevented).toBe(false);
    expect(press("ˆ", "KeyI", { metaKey: true, altKey: true }).defaultPrevented).toBe(false);
  });
});

describe("the editor's own shortcuts", () => {
  it("still duplicate, lock and undo", () => {
    const before = store.doc.childIds(null, store.view.pageId).length;
    expect(press("d", "KeyD", { metaKey: true }).defaultPrevented).toBe(true);
    expect(store.doc.childIds(null, store.view.pageId).length).toBe(before + 1);

    store.select([layer]);
    expect(press("L", "KeyL", { metaKey: true, shiftKey: true }).defaultPrevented).toBe(true);
    expect(store.isLocked(layer)).toBe(true);

    expect(press("z", "KeyZ", { metaKey: true }).defaultPrevented).toBe(true);
  });

  it("still zoom, and keep Cmd Alt R and Cmd Alt J for text alignment", () => {
    const zoom = store.view.camera.zoom;
    expect(press("=", "Equal", { metaKey: true }).defaultPrevented).toBe(true);
    expect(store.view.camera.zoom).toBeGreaterThan(zoom);
    expect(press("®", "KeyR", { metaKey: true, altKey: true }).defaultPrevented).toBe(true);
    expect(press("∆", "KeyJ", { metaKey: true, altKey: true }).defaultPrevented).toBe(true);
  });
});

describe("Paper's selection and zoom keys", () => {
  it("Shift Esc deselects everything", () => {
    expect(store.view.selection).toEqual([layer]);
    expect(press("Escape", "Escape", { shiftKey: true }).defaultPrevented).toBe(true);
    expect(store.view.selection).toEqual([]);
  });

  it("Ctrl Space holds the zoom tool until either key is let go, and Space alone still pans", () => {
    expect(press(" ", "Space", { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(store.view.tool).toBe("zoom");
    expect(store.view.panning).toBe(false);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control", code: "ControlLeft" }));
    });
    expect(store.view.tool).toBe("move");

    press(" ", "Space", { ctrlKey: true });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space" }));
    });
    expect(store.view.tool).toBe("move");

    press(" ", "Space");
    expect(store.view.panning).toBe(true);
    expect(store.view.tool).toBe("move");
  });
});
