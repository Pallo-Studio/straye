import { describe, expect, it } from "vitest";
import { freezeAnimations } from "./motion-freeze";

// freezeAnimations against stand-ins for the browser's CSS animations: what it seeks each one to.

function cssAnimation(
  animationName: string,
  timing: { endTime: number; delay: number; duration: number },
  target: unknown = null,
) {
  const seeks: number[] = [];
  const animation = {
    animationName,
    seeks,
    effect: { target, getComputedTiming: () => timing },
    pause() {},
    set currentTime(value: number) {
      seeks.push(value);
    },
  };
  return animation;
}

describe("freezeAnimations", () => {
  it("shows an endless animation's end state just before its second run begins", () => {
    const spin = cssAnimation("spin", { endTime: Number.POSITIVE_INFINITY, delay: 100, duration: 500 });
    const root = { getAnimations: () => [spin] };
    expect(freezeAnimations(root as never)).toBe(1);
    expect(spin.seeks[0]).toBeGreaterThan(599);
    expect(spin.seeks[0]).toBeLessThan(600);
  });
});
