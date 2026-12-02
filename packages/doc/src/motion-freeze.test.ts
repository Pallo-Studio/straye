import { describe, expect, it } from "vitest";
import { freezeAnimations } from "./motion-freeze";

// freezeAnimations against stand-ins for the browser's CSS animations: what it seeks each one to.

type StandIn = { animationName: string; seeks: number[] };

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

function element(styles: Record<string, string>, animations: () => StandIn[]) {
  return {
    style: { getPropertyValue: (prop: string) => styles[prop] ?? "" },
    getAnimations: animations,
  };
}

describe("freezeAnimations", () => {
  it("shows an endless animation's end state just before its second run begins", () => {
    const spin = cssAnimation("spin", { endTime: Number.POSITIVE_INFINITY, delay: 100, duration: 500 });
    const root = { getAnimations: () => [spin] };
    expect(freezeAnimations(root as never)).toBe(1);
    expect(spin.seeks[0]).toBeGreaterThan(599);
    expect(spin.seeks[0]).toBeLessThan(600);
  });

  it("reads an animation's poster by its name, when an earlier entry's keyframes are missing", () => {
    let fade: ReturnType<typeof cssAnimation> | null = null;
    // "ghost" has no keyframes, so the browser runs only fade, the second entry of the lists.
    const target = element({ "animation-name": "ghost, fade", "--straye-poster": "100, 250" }, () =>
      fade ? [fade] : [],
    );
    fade = cssAnimation("fade", { endTime: 500, delay: 0, duration: 500 }, target);
    const root = { getAnimations: () => [fade] };
    expect(freezeAnimations(root as never)).toBe(1);
    expect(fade.seeks).toEqual([250]);
  });
});
