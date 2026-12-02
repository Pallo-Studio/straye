import {
  type Direction,
  EASINGS,
  readTransform,
  type Transition,
  type TransitionType,
  transformFunctions,
  tweenFunctions,
} from "@straye/doc";
import type { EditorStore } from "../../store";
import type { LayerSnapshot } from "./engine";
import { planSmartAnimate } from "./smart-plan";

// The player's animations, on the Web Animations API so nothing is left behind in the layers' styles once they end.
// Screen transitions move or fade whole screens; smart animate tweens layers that share a name path between the
// two states (Figma's rule), from where and how they were to where and how they are now (smart-plan.ts).

/**
 * Styles smart animate tweens besides position and size. The transform is read from the layer's fields rather than
 * the computed matrix (tweenFunctions), so it tweens field by field: a card flip turns, never spins.
 */
const TWEENED = ["opacity", "backgroundColor", "color", "borderRadius", "boxShadow"] as const;

/**
 * The layer a snapshot starts from: the scope itself when it is a layer (an instance changing variant), else the
 * frame in a screen's container, so two screens' layers match by their paths inside their frames.
 */
function layerRoot(scope: HTMLElement): HTMLElement {
  return scope.dataset.nodeId ? scope : (scope.querySelector<HTMLElement>("[data-node-id]") ?? scope);
}

/**
 * Every layer under the scope by its name path ("Card/Title", "Card/Title#2" for a second one): its box in unscaled
 * pixels from the root, the styles that tween, and a detached copy of it, which is what fades out when the layer
 * isn't in the next state. The root is copied once and its copy walked alongside, so copies cost one clone.
 */
export function snapshotLayers(store: EditorStore, scope: HTMLElement, scale: number): LayerSnapshot {
  const out: LayerSnapshot = new Map();
  const root = layerRoot(scope);
  const origin = root.getBoundingClientRect();
  const copy = root.cloneNode(true) as HTMLElement;
  const record = (element: Element, clone: Element, path: string) => {
    const box = element.getBoundingClientRect();
    const computed = getComputedStyle(element);
    const style: Record<string, string> = {};
    for (const key of TWEENED) style[key] = computed[key];
    const node = store.node((element as HTMLElement).dataset?.nodeId ?? "");
    const own = node ? readTransform(node) : {};
    if (node) style.transform = tweenFunctions(own);
    // A turned or tilted layer's bounds change with the turn: its box is its layout size about the bounds' centre,
    // so a turn tweens as a turn and never also as a resize.
    const turned = !!transformFunctions(own) && element instanceof HTMLElement;
    const width = turned ? (element as HTMLElement).offsetWidth : box.width / scale;
    const height = turned ? (element as HTMLElement).offsetHeight : box.height / scale;
    out.set(path, {
      rect: {
        x: (box.left + box.width / 2 - origin.left) / scale - width / 2,
        y: (box.top + box.height / 2 - origin.top) / scale - height / 2,
        width,
        height,
      },
      style,
      clone: clone as HTMLElement,
    });
  };
  const walk = (element: Element, clone: Element, prefix: string) => {
    const seen = new Map<string, number>();
    Array.from(element.children).forEach((child, i) => {
      const twin = clone.children[i] ?? child;
      const id = (child as HTMLElement).dataset?.nodeId;
      if (!id) {
        walk(child, twin, prefix);
        return;
      }
      const name = store.node(id)?.name ?? "";
      const count = (seen.get(name) ?? 0) + 1;
      seen.set(name, count);
      const path = `${prefix}${name}${count > 1 ? `#${count}` : ""}`;
      record(child, twin, path);
      walk(child, twin, `${path}/`);
    });
  };
  record(root, copy, "");
  walk(root, copy, "");
  return out;
}

/** The layer elements under a root by the same name paths a snapshot uses. */
function layerElements(store: EditorStore, root: HTMLElement): Map<string, HTMLElement> {
  const out = new Map<string, HTMLElement>([["", root]]);
  const walk = (element: Element, prefix: string) => {
    const seen = new Map<string, number>();
    for (const child of Array.from(element.children)) {
      const id = (child as HTMLElement).dataset?.nodeId;
      if (!id) {
        walk(child, prefix);
        continue;
      }
      const name = store.node(id)?.name ?? "";
      const count = (seen.get(name) ?? 0) + 1;
      seen.set(name, count);
      const path = `${prefix}${name}${count > 1 ? `#${count}` : ""}`;
      out.set(path, child as HTMLElement);
      walk(child, `${path}/`);
    }
  };
  walk(root, "");
  return out;
}

const timing = (transition: Transition): KeyframeAnimationOptions => ({
  duration: transition.duration,
  easing: EASINGS[transition.easing],
  fill: "none",
});

/**
 * Smart animate (smart-plan.ts): layers in both states move, scale and recolour from how they were; new layers fade
 * in; layers that went fade out as copies riding with their parent. `scope` is a screen's container (its frame stays
 * still while the contents move) or a layer changing variant.
 */
export function smartAnimate(
  store: EditorStore,
  scope: HTMLElement,
  before: LayerSnapshot,
  transition: Transition,
  scale: number,
) {
  const root = layerRoot(scope);
  const after = snapshotLayers(store, root, scale);
  const elements = layerElements(store, root);
  const options = timing(transition);
  const runs: Promise<unknown>[] = [];
  const steps = planSmartAnimate(before, after, { fixedRoot: !scope.dataset.nodeId });
  for (const step of steps) {
    if (step.kind === "enter") {
      const element = elements.get(step.path);
      if (element) runs.push(element.animate([{ opacity: 0 }, { opacity: step.opacity }], options).finished);
      continue;
    }
    if (step.kind === "tween") {
      const element = elements.get(step.path);
      if (!element) continue;
      const first: Keyframe = { ...step.from };
      const last: Keyframe = { ...step.to };
      // The layer's own transform turns about its origin. Its fields tween as functions (TWEENED).
      const node = store.node(element.dataset.nodeId ?? "");
      const own = node ? readTransform(node) : {};
      const [ox, oy] = own.origin ?? [0.5, 0.5];
      if (step.translate || step.scale) {
        // Scaled from its top left corner, held only while the tween runs. Its own transform keeps its origin by
        // moving there and back around it, so a turned layer doesn't swing about its corner.
        first.transformOrigin = last.transformOrigin = "0 0";
        if (first.transform || transformFunctions(own)) {
          const x = element.offsetWidth * ox;
          const y = element.offsetHeight * oy;
          const about = (functions: string) => `translate(${x}px, ${y}px) ${functions} translate(${-x}px, ${-y}px)`;
          first.transform = about(String(first.transform ?? tweenFunctions(own)));
          last.transform = about(String(last.transform ?? tweenFunctions(own)));
        }
        first.translate = step.translate ? `${step.translate[0]}px ${step.translate[1]}px` : "0px 0px";
        last.translate = "0px 0px";
        if (step.scale) {
          first.scale = `${step.scale[0]} ${step.scale[1]}`;
          last.scale = "1 1";
        }
      }
      runs.push(element.animate([first, last], options).finished);
      continue;
    }
    const parent = elements.get(step.parent);
    const ghost = before.get(step.path)?.clone;
    if (parent && ghost) runs.push(fadeOut(parent, ghost, step, options));
  }
  return Promise.all(runs.map((run) => run.catch(() => undefined)));
}

/** A layer that went: its copy, placed where it was inside its parent, fading out and then removed. */
function fadeOut(
  parent: HTMLElement,
  ghost: HTMLElement,
  step: {
    box: { x: number; y: number; width: number; height: number };
    parentScale: [number, number];
    opacity: string;
  },
  options: KeyframeAnimationOptions,
): Promise<unknown> {
  for (const element of [ghost, ...Array.from(ghost.querySelectorAll<HTMLElement>("[data-node-id]"))]) {
    element.removeAttribute("data-node-id");
  }
  ghost.setAttribute("data-smart-ghost", "");
  Object.assign(ghost.style, {
    position: "absolute",
    left: `${step.box.x - parent.clientLeft}px`,
    top: `${step.box.y - parent.clientTop}px`,
    // Its own size, counter scaled into the box it takes in the parent's new layout.
    width: `${step.box.width * step.parentScale[0]}px`,
    height: `${step.box.height * step.parentScale[1]}px`,
    scale: `${1 / step.parentScale[0]} ${1 / step.parentScale[1]}`,
    transformOrigin: "0 0",
    margin: "0",
    pointerEvents: "none",
    boxSizing: "border-box",
  });
  // An absolute copy needs its parent to be its containing block, only while it is there.
  const restore = getComputedStyle(parent).position === "static" ? parent.style.position : null;
  if (restore !== null) parent.style.position = "relative";
  parent.appendChild(ghost);
  return ghost
    .animate([{ opacity: step.opacity }, { opacity: 0 }], { ...options, fill: "forwards" })
    .finished.catch(() => undefined)
    .finally(() => {
      ghost.remove();
      if (restore !== null) parent.style.position = restore;
    });
}

/** How far a screen travels for a direction: "left" means it moves leftwards, coming in from the right. */
function offset(direction: Direction, width: number, height: number): [number, number] {
  switch (direction) {
    case "left":
      return [width, 0];
    case "right":
      return [-width, 0];
    case "top":
      return [0, height];
    case "bottom":
      return [0, -height];
  }
}

const REVERSED: Partial<Record<TransitionType, TransitionType>> = {
  moveIn: "moveOut",
  moveOut: "moveIn",
  slideIn: "slideOut",
  slideOut: "slideIn",
};
const OPPOSITE: Record<Direction, Direction> = { left: "right", right: "left", top: "bottom", bottom: "top" };

/** The transition that undoes one: Back plays the way in backwards. */
export function reversed(transition: Transition): Transition {
  return {
    ...transition,
    type: REVERSED[transition.type] ?? transition.type,
    ...(transition.direction ? { direction: OPPOSITE[transition.direction] } : {}),
  };
}

/**
 * Plays a screen transition between the screen leaving and the one entering (both full viewport layers). Returns
 * when it ends. Which one is on top matters: Move out and Slide out draw the leaving screen over the new one.
 */
export function playScreenTransition(
  entering: HTMLElement,
  leaving: HTMLElement | null,
  transition: Transition,
  width: number,
  height: number,
): Promise<unknown> {
  const options = timing(transition);
  const [x, y] = offset(transition.direction ?? "left", width, height);
  const at = (dx: number, dy: number) => ({ translate: `${dx}px ${dy}px` });
  const runs: Animation[] = [];
  const over = (element: HTMLElement | null) => {
    if (element) element.style.zIndex = "2";
  };
  switch (transition.type) {
    case "dissolve":
      over(entering);
      runs.push(entering.animate([{ opacity: 0 }, { opacity: 1 }], options));
      break;
    case "moveIn":
      over(entering);
      runs.push(entering.animate([at(x, y), at(0, 0)], options));
      break;
    case "moveOut":
      over(leaving);
      if (leaving) runs.push(leaving.animate([at(0, 0), at(-x, -y)], { ...options, fill: "forwards" }));
      break;
    case "push":
      runs.push(entering.animate([at(x, y), at(0, 0)], options));
      if (leaving) runs.push(leaving.animate([at(0, 0), at(-x, -y)], { ...options, fill: "forwards" }));
      break;
    case "slideIn":
      over(entering);
      runs.push(entering.animate([at(x, y), at(0, 0)], options));
      if (leaving) runs.push(leaving.animate([at(0, 0), at(-x * 0.3, -y * 0.3)], { ...options, fill: "forwards" }));
      break;
    case "slideOut":
      over(leaving);
      runs.push(entering.animate([at(x * 0.3, y * 0.3), at(0, 0)], options));
      if (leaving) runs.push(leaving.animate([at(0, 0), at(-x, -y)], { ...options, fill: "forwards" }));
      break;
    default:
      break;
  }
  return Promise.all(runs.map((run) => run.finished.catch(() => undefined))).then(() => {
    entering.style.zIndex = "";
  });
}

/** An overlay arriving: Move in and Slide in travel from their edge, anything else fades. */
export function playOverlayIn(element: HTMLElement, transition: Transition, width: number, height: number) {
  if (transition.type === "instant") return;
  const options = timing(transition);
  if (transition.type === "moveIn" || transition.type === "slideIn" || transition.type === "push") {
    const [x, y] = offset(transition.direction ?? "top", width, height);
    element.animate([{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }], options);
    return;
  }
  element.animate([{ opacity: 0 }, { opacity: 1 }], options);
}
