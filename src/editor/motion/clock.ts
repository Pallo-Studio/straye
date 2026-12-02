import { useSyncExternalStore } from "react";

// The one clock everything that moves on the canvas follows: shader fills (shaders/scheduler.ts), video fills
// (video-fill/layer.tsx) and CSS animations (@straye/doc animation.ts), and later embeds. Motion plays when the zoom
// menu's Play motion is on, the tab is visible, and the system doesn't ask for reduced motion (unless the zoom menu
// overrides that). It also owns the one IntersectionObserver that tells movers whether they are on screen, so a
// layer off screen, or an artboard of animations off screen, holds still and costs nothing.
//   - CSS animations pause through the canvas's motion rules (MOTION_RULES): data-motion-paused on the world while
//     motion is off, and on an animated artboard while it is off screen.
//   - Animations made with WAAPI (element.animate) under a paused root are paused with pause() and resumed with
//     play(); CSS animations are left to the rule, so pause() never pins their play state.

type VisibilityListener = (visible: boolean) => void;

const REDUCED = "(prefers-reduced-motion: reduce)";

class MotionClock {
  private setting = true;
  private override = false;
  private reduced = false;
  private hidden = false;
  private listeners = new Set<() => void>();
  private intersection: IntersectionObserver | null = null;
  private watchers = new Map<Element, Set<VisibilityListener>>();
  private started = false;

  private start() {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    const query = typeof matchMedia === "function" ? matchMedia(REDUCED) : null;
    this.reduced = !!query?.matches;
    query?.addEventListener?.("change", (event) => {
      this.reduced = event.matches;
      this.emit();
    });
    this.hidden = typeof document !== "undefined" && document.hidden;
    document.addEventListener("visibilitychange", () => {
      this.hidden = document.hidden;
      this.emit();
    });
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }

  /** Whether motion plays right now: Play motion on, the tab visible, and reduced motion off or overridden. */
  get playing(): boolean {
    this.start();
    return this.setting && !this.hidden && (!this.reduced || this.override);
  }

  /** Whether the system asks for reduced motion (the zoom menu then offers to play anyway). */
  get reducedMotion(): boolean {
    this.start();
    return this.reduced;
  }

  /** The zoom menu's Play motion, and its override of the system's reduced motion. */
  configure(options: { play: boolean; overrideReducedMotion: boolean }) {
    if (options.play === this.setting && options.overrideReducedMotion === this.override) return;
    this.setting = options.play;
    this.override = options.overrideReducedMotion;
    this.emit();
  }

  subscribe = (listener: () => void) => {
    this.start();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Calls `listener` whenever `element` comes on screen or goes off it. Returns the way to stop. */
  watch(element: Element, listener: VisibilityListener): () => void {
    if (typeof IntersectionObserver === "undefined") {
      listener(true);
      return () => {};
    }
    this.intersection ??= new IntersectionObserver((entries) => {
      for (const entry of entries)
        for (const watcher of this.watchers.get(entry.target) ?? []) watcher(entry.isIntersecting);
    });
    let set = this.watchers.get(element);
    if (!set) {
      set = new Set();
      this.watchers.set(element, set);
      this.intersection.observe(element);
    }
    set.add(listener);
    return () => {
      const current = this.watchers.get(element);
      if (!current) return;
      current.delete(listener);
      if (current.size) return;
      this.watchers.delete(element);
      this.intersection?.unobserve(element);
    };
  }
}

export const motionClock = new MotionClock();

/** Whether motion plays, for components. */
export function useMotionPlaying(): boolean {
  return useSyncExternalStore(
    motionClock.subscribe,
    () => motionClock.playing,
    () => true,
  );
}

/** Whether the system asks for reduced motion, for the zoom menu. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    motionClock.subscribe,
    () => motionClock.reducedMotion,
    () => false,
  );
}

/**
 * Pauses or resumes the script-made animations (WAAPI) under `root`. CSS animations follow the motion rules
 * instead (a pause() would pin their play state against the stylesheet), so only plain Animations are touched.
 */
export function setScriptAnimationsPaused(root: Element, paused: boolean) {
  if (typeof root.getAnimations !== "function") return;
  for (const animation of root.getAnimations({ subtree: true })) {
    if ("animationName" in animation || "transitionProperty" in animation) continue;
    if (paused && animation.playState === "running") animation.pause();
    else if (!paused && animation.playState === "paused") animation.play();
  }
}
