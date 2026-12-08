// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { EditorStore } from "../store";
import { holdHistorySwipe } from "./history-swipe";
import { Interactions } from "./interactions";

// A sideways trackpad swipe in the editor must never go back a page: the page's overscroll is held while the editor
// is open, and the canvas consumes its sideways wheels as a pan.

const overscroll = () => [document.documentElement.style.overscrollBehavior, document.body.style.overscrollBehavior];

afterEach(() => {
  document.documentElement.style.overscrollBehavior = "";
  document.body.style.overscrollBehavior = "";
  document.body.innerHTML = "";
});

describe("the page's overscroll while the editor is open", () => {
  it("is none while held and back to what it was once let go", () => {
    document.body.style.overscrollBehavior = "contain";
    const release = holdHistorySwipe();
    expect(overscroll()).toEqual(["none", "none"]);
    release();
    expect(overscroll()).toEqual(["", "contain"]);
  });

  it("stays held until every editor holding it has gone", () => {
    const first = holdHistorySwipe();
    const second = holdHistorySwipe();
    first();
    first();
    expect(overscroll()).toEqual(["none", "none"]);
    second();
    expect(overscroll()).toEqual(["", ""]);
  });
});

describe("a sideways wheel on the canvas", () => {
  it("is default-prevented and pans the camera", async () => {
    const store = new EditorStore(new Y.Doc(), { readOnly: false });
    store.doc.ensurePage();
    const interactions = new Interactions(store);
    const viewport = document.createElement("div");
    document.body.append(viewport);
    store.viewport = viewport;
    viewport.addEventListener("wheel", (event) => interactions.wheel(event), { passive: false });
    const before = store.view.camera.x;

    const event = new WheelEvent("wheel", { deltaX: -120, deltaY: 0, bubbles: true, cancelable: true });
    viewport.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);

    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(store.view.camera.x).toBe(before + 120);
    interactions.stopFrames();
    store.detach();
  });
});
