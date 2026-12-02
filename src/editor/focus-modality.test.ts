import { describe, expect, it } from "vitest";
import { trackFocusModality } from "./focus-modality";

describe("which control the keyboard reached", () => {
  // The view stands in for the window and is also the element that takes focus: events dispatched on it are their
  // own target.
  const key = (name: string) => Object.assign(new Event("keydown"), { key: name });

  it("doesn't count a clicked control, even after a key is pressed on it", () => {
    const view = new EventTarget();
    const modality = trackFocusModality(view);
    view.dispatchEvent(new Event("pointerdown"));
    view.dispatchEvent(new Event("focusin"));
    expect(modality.byKeyboard(view)).toBe(false);
    // Enter or a canvas Tab on it: Chromium would now match :focus-visible, but focus didn't move by keyboard.
    view.dispatchEvent(key("Enter"));
    view.dispatchEvent(key("Tab"));
    expect(modality.byKeyboard(view)).toBe(false);
    modality.stop();
  });

  it("counts a control reached with Tab until the next pointer press", () => {
    const view = new EventTarget();
    const modality = trackFocusModality(view);
    view.dispatchEvent(new Event("pointerdown"));
    view.dispatchEvent(key("Tab"));
    view.dispatchEvent(new Event("focusin"));
    expect(modality.byKeyboard(view)).toBe(true);
    expect(modality.byKeyboard(new EventTarget())).toBe(false);
    expect(modality.byKeyboard(null)).toBe(false);
    view.dispatchEvent(new Event("pointerdown"));
    expect(modality.byKeyboard(view)).toBe(false);
    modality.stop();
  });

  it("stops listening when stopped", () => {
    const view = new EventTarget();
    const modality = trackFocusModality(view);
    modality.stop();
    view.dispatchEvent(key("Tab"));
    view.dispatchEvent(new Event("focusin"));
    expect(modality.byKeyboard(view)).toBe(false);
  });
});
