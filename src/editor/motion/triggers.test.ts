import type { Animation } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { restart, watchHover } from "./triggers";

describe("restarting a trigger's animations", () => {
  it("finds each running animation's entry by name, when an earlier entry's keyframes are missing", () => {
    // "ghost" has no keyframes, so the browser runs only fade, the list's second entry.
    const fade = { animationName: "fade", currentTime: 400 };
    const element = { getAnimations: () => [fade] } as unknown as HTMLElement;
    const animations: Animation[] = [
      { name: "ghost", duration: 500, trigger: "hover" },
      { name: "fade", duration: 500 },
    ];
    restart(element, animations, "hover");
    expect(fade.currentTime).toBe(400);
    restart(element, animations, "load");
    expect(fade.currentTime).toBe(0);
  });
});

describe("the hover trigger", () => {
  const box = { left: 0, top: 0, right: 100, bottom: 100, width: 100 };
  const pointer = (type: string, clientX: number, clientY: number) =>
    Object.assign(new Event(type), { clientX, clientY });

  it("stays on while an animation moves the layer out from under a resting pointer", () => {
    const element = Object.assign(new EventTarget(), { getBoundingClientRect: () => box });
    const view = new EventTarget();
    const seen: boolean[] = [];
    const stop = watchHover(element, view, (on) => seen.push(on));
    element.dispatchEvent(pointer("pointerenter", 50, 98));
    // The layer floats up 8px: the pointer is off it, but still over where it rested.
    element.dispatchEvent(pointer("pointerleave", 50, 98));
    element.dispatchEvent(pointer("pointerenter", 50, 98));
    element.dispatchEvent(pointer("pointerleave", 50, 98));
    view.dispatchEvent(pointer("pointermove", 51, 98));
    expect(seen).toEqual([true]);
    // Moving off the resting box ends it, once.
    view.dispatchEvent(pointer("pointermove", 50, 120));
    view.dispatchEvent(pointer("pointermove", 50, 130));
    expect(seen).toEqual([true, false]);
    stop();
  });

  it("ends at once when the pointer leaves past the resting box", () => {
    const element = Object.assign(new EventTarget(), { getBoundingClientRect: () => box });
    const seen: boolean[] = [];
    watchHover(element, new EventTarget(), (on) => seen.push(on));
    element.dispatchEvent(pointer("pointerenter", 50, 50));
    element.dispatchEvent(pointer("pointerleave", 140, 50));
    expect(seen).toEqual([true, false]);
  });
});
