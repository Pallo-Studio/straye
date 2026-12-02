import type { Animation } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { restart } from "./triggers";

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
