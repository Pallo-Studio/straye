import type { Animation, AnimationTrigger } from "@straye/doc";
import { createContext, type RefObject, useEffect } from "react";
import { motionClock } from "./clock";

// The canvas's tiny controller for a layer's animations (@straye/doc animation.ts). renderStyle gates animations
// with a trigger other than load on a custom property (--straye-hover and the like), which the canvas's motion rules
// switch on from the layer's data-anim-on attribute. This sets that attribute, and starts the animation over each
// time it is triggered:
//   hover      on while the pointer is over the layer, back to the start when it leaves.
//   inView     on while the layer is on screen, back to the start when it goes off, so it plays each time.
//   prototype  on in the prototype player (`prototype`), off on the canvas, where it holds its first frame.
// It also holds a layer's animations still while the layer is off screen (data-motion-paused), so a page of moving
// layers costs nothing outside the viewport.

const token = (trigger: AnimationTrigger) => trigger.toLowerCase();

function setOn(element: HTMLElement, trigger: AnimationTrigger, on: boolean) {
  const list = new Set((element.getAttribute("data-anim-on") ?? "").split(" ").filter(Boolean));
  if (on) list.add(token(trigger));
  else list.delete(token(trigger));
  if (list.size) element.setAttribute("data-anim-on", [...list].join(" "));
  else element.removeAttribute("data-anim-on");
}

/**
 * Back to the start for the layer's animations with this trigger. The n-th running animation of a name plays the
 * n-th entry of that name in the list: an entry whose keyframes are missing runs nothing, so places in the list
 * and among the running ones don't line up.
 */
export function restart(element: HTMLElement, animations: Animation[], trigger: AnimationTrigger) {
  if (typeof element.getAnimations !== "function") return;
  const seen = new Map<string, number>();
  for (const running of element.getAnimations()) {
    if (!("animationName" in running)) continue;
    const name = String(running.animationName);
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    const entry = animations.filter((animation) => animation.name === name)[n];
    if (entry && (entry.trigger ?? "load") === trigger) running.currentTime = 0;
  }
}

/**
 * Drives one layer's animation triggers and its off-screen pause. `animations` is the layer's list; `prototype`
 * plays the prototype trigger (the player).
 */
export function useAnimationTriggers(
  ref: RefObject<HTMLElement | null>,
  animations: Animation[] | undefined,
  prototype = false,
) {
  // The list as a key, so a node read again with the same animations doesn't restart them.
  const key = animations?.length ? JSON.stringify(animations) : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: key stands for animations.
  useEffect(() => {
    const element = ref.current;
    if (!element || !animations?.length) return;
    const offs: (() => void)[] = [];
    const triggers = new Set(animations.map((animation) => animation.trigger ?? "load"));
    offs.push(motionClock.watch(element, (visible) => element.toggleAttribute("data-motion-paused", !visible)));
    if (triggers.has("hover")) {
      const enter = () => {
        restart(element, animations, "hover");
        setOn(element, "hover", true);
      };
      const leave = () => {
        setOn(element, "hover", false);
        restart(element, animations, "hover");
      };
      element.addEventListener("pointerenter", enter);
      element.addEventListener("pointerleave", leave);
      offs.push(() => {
        element.removeEventListener("pointerenter", enter);
        element.removeEventListener("pointerleave", leave);
      });
    }
    if (triggers.has("inView"))
      offs.push(
        motionClock.watch(element, (visible) => {
          restart(element, animations, "inView");
          setOn(element, "inView", visible);
        }),
      );
    if (triggers.has("prototype") && prototype) {
      restart(element, animations, "prototype");
      setOn(element, "prototype", true);
    }
    return () => {
      for (const off of offs) off();
      element.removeAttribute("data-anim-on");
      element.removeAttribute("data-motion-paused");
    };
  }, [ref, key, prototype]);
}

/** True inside the prototype player, where the prototype trigger plays. */
export const MotionPrototype = createContext(false);
