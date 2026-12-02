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

type Pointer = { clientX: number; clientY: number };
type Box = { left: number; top: number; right: number; bottom: number; width: number };

/**
 * Reports when the pointer comes onto `element` and goes off it. Going off is judged against the box the layer had
 * when the pointer came in, before it started to move: an animation that slides or shrinks the layer out from under a
 * resting pointer would otherwise end the hover, snap back under the pointer and start again, many times a second.
 * `view` is the window, where the pointer is followed while it is over that box but off the moved layer.
 *
 * That grace is for a mouse only: a touch or pen lifted off the layer ends the hover at once. Leaving the window
 * (pointerout with nothing to go to), the window losing focus, and a wheel pan or zoom, which moves the layer so the
 * saved box no longer says where it rests, end it too.
 */
export function watchHover(
  element: EventTarget & { getBoundingClientRect(): Box },
  view: EventTarget,
  onChange: (on: boolean) => void,
): () => void {
  let rest: Box | null = null;
  let following = false;
  const inside = (event: Pointer) =>
    !!rest &&
    rest.width > 0 &&
    event.clientX >= rest.left &&
    event.clientX <= rest.right &&
    event.clientY >= rest.top &&
    event.clientY <= rest.bottom;
  const unfollow = () => {
    following = false;
    view.removeEventListener("pointermove", follow);
  };
  const off = () => {
    unfollow();
    view.removeEventListener("pointerout", out);
    view.removeEventListener("blur", off);
    view.removeEventListener("wheel", wheel, true);
    if (!rest) return;
    rest = null;
    onChange(false);
  };
  const follow = (event: Event) => {
    if (!inside(event as unknown as Pointer)) off();
  };
  // pointerout bubbles to the window from whatever the pointer was over: no relatedTarget means it left the page.
  const out = (event: Event) => {
    if ((event as PointerEvent).relatedTarget === null) off();
  };
  // While the pointer is still on the layer, the pan moves the layer out from under it and pointerleave follows; the
  // saved box is stale by then, so it is forgotten and that leave ends the hover. Off the layer, it ends now.
  const wheel = () => {
    if (following) off();
    else if (rest) rest = { ...rest, width: 0 };
  };
  const enter = () => {
    unfollow();
    if (rest) return;
    rest = element.getBoundingClientRect();
    view.addEventListener("pointerout", out);
    view.addEventListener("blur", off);
    view.addEventListener("wheel", wheel, { capture: true, passive: true });
    onChange(true);
  };
  const leave = (event: Event) => {
    if ((event as PointerEvent).pointerType === "mouse" && inside(event as unknown as Pointer)) {
      following = true;
      view.addEventListener("pointermove", follow);
    } else off();
  };
  element.addEventListener("pointerenter", enter);
  element.addEventListener("pointerleave", leave);
  return () => {
    element.removeEventListener("pointerenter", enter);
    element.removeEventListener("pointerleave", leave);
    unfollow();
    view.removeEventListener("pointerout", out);
    view.removeEventListener("blur", off);
    view.removeEventListener("wheel", wheel, true);
  };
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
    if (triggers.has("hover"))
      offs.push(
        watchHover(element, window, (on) => {
          if (on) restart(element, animations, "hover");
          setOn(element, "hover", on);
          if (!on) restart(element, animations, "hover");
        }),
      );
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
