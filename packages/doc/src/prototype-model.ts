// Prototyping, as plain data (Figma's model on Straye's nodes). Every field lives on a node, so undo, sync,
// snapshots, copy and paste carry it like any other field:
//   interactions  on any node: what a trigger (click, hover, press, after a delay, a key) does
//   scroll        on any node: fixed or sticky while its frame scrolls, and whether a frame scrolls its overflow
//   flowStart     on a top-level frame: a named starting point the player lists
//   presentation  on a top-level frame: the device it is shown in and the backdrop around it
// This module is pure: it checks and cleans values. prototype.ts writes them through CanvasDoc.

export const TRIGGER_TYPES = ["click", "hover", "press", "afterDelay", "key", "embedEvent"] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

/**
 * What starts an interaction. hover and press are Figma's "while hovering" and "while pressing": what they did is
 * undone when the pointer leaves or lifts. delay is in milliseconds; key is a KeyboardEvent key ("ArrowRight", "k").
 * embedEvent is an event the layer's embed reports by name, on the layer holding the embed (embed.ts): a Rive event,
 * or a Spline scene's event as "mouseDown" (on any object) or "mouseDown:Cube" (on that object).
 */
export type Trigger =
  | { type: "click" }
  | { type: "hover" }
  | { type: "press" }
  | { type: "afterDelay"; delay: number }
  | { type: "key"; key: string }
  | { type: "embedEvent"; name: string };

export const TRANSITION_TYPES = [
  "instant",
  "dissolve",
  "smartAnimate",
  "moveIn",
  "moveOut",
  "push",
  "slideIn",
  "slideOut",
] as const;
export type TransitionType = (typeof TRANSITION_TYPES)[number];

export const DIRECTIONS = ["left", "right", "top", "bottom"] as const;
/** The way the new screen travels: "left" comes in from the right edge and moves left. */
export type Direction = (typeof DIRECTIONS)[number];

/** Easing curves as CSS cubic-bezier values, shared by the player and copied code. */
export const EASINGS = {
  linear: "linear",
  easeIn: "cubic-bezier(0.42, 0, 1, 1)",
  easeOut: "cubic-bezier(0, 0, 0.58, 1)",
  easeInOut: "cubic-bezier(0.42, 0, 0.58, 1)",
  easeInBack: "cubic-bezier(0.3, -0.05, 0.7, -0.5)",
  easeOutBack: "cubic-bezier(0.45, 1.45, 0.8, 1)",
  easeInOutBack: "cubic-bezier(0.7, -0.4, 0.4, 1.4)",
} as const;
export type Easing = keyof typeof EASINGS;
export const EASING_NAMES = Object.keys(EASINGS) as Easing[];

export type Transition = { type: TransitionType; direction?: Direction; duration: number; easing: Easing };

export const OVERLAY_POSITIONS = [
  "center",
  "topLeft",
  "topCenter",
  "topRight",
  "bottomLeft",
  "bottomCenter",
  "bottomRight",
  "manual",
] as const;
export type OverlayPosition = (typeof OVERLAY_POSITIONS)[number];

/**
 * Where an overlay opens and how it behaves. manual places it at `offset` from the trigger's top left corner.
 * background is a CSS colour drawn over the screen behind it (absent: none).
 */
export type OverlaySettings = {
  position: OverlayPosition;
  offset?: { x: number; y: number };
  background?: string;
  closeOnOutside: boolean;
};

export const ACTION_TYPES = [
  "navigate",
  "back",
  "openOverlay",
  "swapOverlay",
  "closeOverlay",
  "scrollTo",
  "openUrl",
  "changeTo",
  "setEmbedInput",
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/**
 * What an interaction does. navigate, openOverlay and swapOverlay go to a top-level frame on the same page;
 * scrollTo goes to a layer in the same top-level frame; changeTo shows another variant of the instance's component
 * set (variantId is a component ref, see components.ts). setEmbedInput sets one input of a layer's embed (embed.ts)
 * on screen: for Rive, a number or boolean `value`, or with no value it fires a trigger input; for Spline, a
 * variable's number, boolean or text `value`, or with no value it emits the scene's event `input` names
 * ("mouseDown:Cube", Spline's emitEvent).
 */
export type Action =
  | { type: "navigate"; destinationId: string; transition: Transition; preserveScroll?: boolean }
  | { type: "back" }
  | { type: "openOverlay"; destinationId: string; transition: Transition; overlay: OverlaySettings }
  | { type: "swapOverlay"; destinationId: string; transition: Transition }
  | { type: "closeOverlay" }
  | { type: "scrollTo"; destinationId: string; transition: Transition }
  | { type: "openUrl"; url: string; newTab: boolean }
  | { type: "changeTo"; variantId: string; transition: Transition }
  | { type: "setEmbedInput"; targetId: string; input: string; value?: number | boolean | string };

export type Interaction = { id: string; trigger: Trigger; actions: Action[] };

export const SCROLL_POSITIONS = ["scroll", "fixed", "sticky"] as const;
export const OVERFLOWS = ["none", "vertical", "horizontal", "both"] as const;
/**
 * position: how a layer moves when its top-level frame scrolls (fixed stays put, sticky stops at the top edge).
 * overflow: which way a frame scrolls content that overflows it while presenting.
 */
export type ScrollBehavior = {
  position?: (typeof SCROLL_POSITIONS)[number];
  overflow?: (typeof OVERFLOWS)[number];
};

/** A flow's starting point: a top-level frame the player can start from, listed by name. */
export type FlowStart = { name: string; description?: string };

/** Devices a frame can be presented in. The size is the screen's, in CSS pixels. */
export const DEVICES = {
  none: { name: "None", width: 0, height: 0, kind: "none" },
  iphone15: { name: "iPhone 15", width: 393, height: 852, kind: "phone" },
  iphone14: { name: "iPhone 14", width: 390, height: 844, kind: "phone" },
  iphoneSe: { name: "iPhone SE", width: 375, height: 667, kind: "phone" },
  pixel8: { name: "Pixel 8", width: 412, height: 915, kind: "phone" },
  ipad: { name: "iPad", width: 820, height: 1180, kind: "tablet" },
  desktop: { name: "Desktop", width: 1440, height: 900, kind: "desktop" },
} as const;
export type DeviceId = keyof typeof DEVICES;
export const DEVICE_IDS = Object.keys(DEVICES) as DeviceId[];

/** How a top-level frame is shown while presenting: in a device, on a backdrop colour. */
export type Presentation = { device?: DeviceId; background?: string };

/** The prototype fields a node can carry, all stored whole (like guides). */
export const PROTOTYPE_KEYS = ["interactions", "scroll", "flowStart", "presentation"] as const;

export const DEFAULT_TRANSITION: Transition = { type: "instant", duration: 300, easing: "easeOut" };
export const DEFAULT_OVERLAY: OverlaySettings = { position: "center", closeOnOutside: true };

/** A value an interaction, action or setting was refused for; the message is written for whoever sent it. */
export class PrototypeError extends Error {}

const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
function shortId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let id = "";
  for (const byte of bytes) id += ID_ALPHABET[byte % 36];
  return id;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function oneOf<T extends string>(value: unknown, options: readonly T[], what: string): T {
  if (typeof value === "string" && (options as readonly string[]).includes(value)) return value as T;
  throw new PrototypeError(
    `${what} must be one of ${options.join(", ")}${value === undefined ? "" : `, not ${JSON.stringify(value)}`}.`,
  );
}

function finite(value: unknown, what: string, min: number, max: number): number {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number))
    throw new PrototypeError(`${what} must be a number of milliseconds.`);
  return Math.round(Math.min(Math.max(number, min), max));
}

const MAX_DURATION = 10_000;
const MAX_DELAY = 600_000;

export function cleanTrigger(input: unknown): Trigger {
  if (!isObject(input))
    throw new PrototypeError("A trigger needs a type: click, hover, press, afterDelay, key or embedEvent.");
  const type = oneOf(input.type, TRIGGER_TYPES, "The trigger type");
  if (type === "afterDelay") return { type, delay: finite(input.delay ?? 800, "The delay", 0, MAX_DELAY) };
  if (type === "key") {
    const key = typeof input.key === "string" ? input.key : "";
    if (!key || key.length > 20) throw new PrototypeError('A key trigger needs a key, like "ArrowRight" or "k".');
    return { type, key };
  }
  if (type === "embedEvent") {
    const name = typeof input.name === "string" ? input.name : "";
    if (!name || name.length > 200)
      throw new PrototypeError(
        'An embedEvent trigger needs the event\'s name, as the Rive file reports it ("playbackEvent"), or a Spline event ("mouseDown", or "mouseDown:Cube" for one object).',
      );
    return { type, name };
  }
  return { type };
}

export function cleanTransition(input: unknown): Transition {
  if (input === undefined || input === null) return { ...DEFAULT_TRANSITION };
  if (!isObject(input)) throw new PrototypeError("A transition is an object with a type, duration and easing.");
  const type = oneOf(input.type ?? "instant", TRANSITION_TYPES, "The transition type");
  const out: Transition = {
    type,
    duration: finite(input.duration ?? DEFAULT_TRANSITION.duration, "The duration", 0, MAX_DURATION),
    easing: oneOf(input.easing ?? DEFAULT_TRANSITION.easing, EASING_NAMES, "The easing"),
  };
  const directional =
    type === "moveIn" || type === "moveOut" || type === "push" || type === "slideIn" || type === "slideOut";
  if (directional) out.direction = oneOf(input.direction ?? "left", DIRECTIONS, "The direction");
  return out;
}

export function cleanOverlay(input: unknown): OverlaySettings {
  if (input === undefined || input === null) return { ...DEFAULT_OVERLAY };
  if (!isObject(input)) throw new PrototypeError("Overlay settings are an object with a position.");
  const out: OverlaySettings = {
    position: oneOf(input.position ?? "center", OVERLAY_POSITIONS, "The overlay position"),
    closeOnOutside: input.closeOnOutside === undefined ? true : !!input.closeOnOutside,
  };
  if (out.position === "manual") {
    const offset = isObject(input.offset) ? input.offset : {};
    out.offset = {
      x: Number.isFinite(Number(offset.x)) ? Number(offset.x) : 0,
      y: Number.isFinite(Number(offset.y)) ? Number(offset.y) : 0,
    };
  }
  if (typeof input.background === "string" && input.background.trim()) out.background = input.background.trim();
  return out;
}

function destination(input: Record<string, unknown>, type: string): string {
  const id = input.destinationId;
  if (typeof id !== "string" || !id) throw new PrototypeError(`A ${type} action needs a destinationId.`);
  return id;
}

/** Checks one action's shape. Whether its destination exists and fits is prototype.ts's job (it has the doc). */
export function cleanAction(input: unknown): Action {
  if (!isObject(input)) throw new PrototypeError(`An action needs a type: ${ACTION_TYPES.join(", ")}.`);
  const type = oneOf(input.type, ACTION_TYPES, "The action type");
  switch (type) {
    case "navigate": {
      const action: Action = {
        type,
        destinationId: destination(input, type),
        transition: cleanTransition(input.transition),
      };
      if (input.preserveScroll) action.preserveScroll = true;
      return action;
    }
    case "openOverlay":
      return {
        type,
        destinationId: destination(input, type),
        transition: cleanTransition(input.transition),
        overlay: cleanOverlay(input.overlay),
      };
    case "swapOverlay":
    case "scrollTo":
      return { type, destinationId: destination(input, type), transition: cleanTransition(input.transition) };
    case "back":
    case "closeOverlay":
      return { type };
    case "openUrl": {
      const url = typeof input.url === "string" ? input.url.trim() : "";
      if (!/^(https?:\/\/|mailto:|tel:)/i.test(url))
        throw new PrototypeError("An openUrl action needs a url starting with https://, http://, mailto: or tel:.");
      return { type, url, newTab: input.newTab === undefined ? true : !!input.newTab };
    }
    case "changeTo": {
      const variantId = input.variantId;
      if (typeof variantId !== "string" || !variantId) throw new PrototypeError("A changeTo action needs a variantId.");
      return { type, variantId, transition: cleanTransition(input.transition) };
    }
    case "setEmbedInput": {
      const targetId = input.targetId;
      if (typeof targetId !== "string" || !targetId)
        throw new PrototypeError("A setEmbedInput action needs a targetId: the layer holding the embed.");
      const name = input.input;
      if (typeof name !== "string" || !name || name.length > 200)
        throw new PrototypeError(
          "A setEmbedInput action needs the input's name, as the Rive file names it, or a Spline variable or event.",
        );
      const action: Action = { type, targetId, input: name };
      const value = input.value;
      if (value === undefined || value === null) return action;
      if (typeof value === "boolean" || value === "true" || value === "false")
        return { ...action, value: value === true || value === "true" };
      if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new PrototypeError("A setEmbedInput value must be a finite number.");
        return { ...action, value };
      }
      // Text: a number written as text is one (as forms send it); anything else is text, for a Spline variable.
      if (typeof value === "string") {
        if (value.trim() !== "" && Number.isFinite(Number(value))) return { ...action, value: Number(value) };
        if (value.length > 2000) throw new PrototypeError("A setEmbedInput text value is up to 2000 characters.");
        return { ...action, value };
      }
      throw new PrototypeError(
        "A setEmbedInput value is a number, true or false, or text for a Spline variable; leave it out to fire a trigger or emit an event.",
      );
    }
  }
}

/** Checks and cleans a list of interactions, giving each an id when it has none. */
export function cleanInteractions(input: unknown): Interaction[] {
  if (!Array.isArray(input)) throw new PrototypeError("interactions must be a list.");
  if (input.length > 50) throw new PrototypeError("A layer can have up to 50 interactions.");
  const seen = new Set<string>();
  return input.map((item) => {
    if (!isObject(item)) throw new PrototypeError("Each interaction is an object with a trigger and actions.");
    const actions = Array.isArray(item.actions) ? item.actions : item.action !== undefined ? [item.action] : null;
    if (!actions?.length) throw new PrototypeError("Each interaction needs at least one action.");
    if (actions.length > 10) throw new PrototypeError("An interaction can run up to 10 actions.");
    let id = typeof item.id === "string" && /^[\w-]{1,40}$/.test(item.id) ? item.id : shortId();
    while (seen.has(id)) id = shortId();
    seen.add(id);
    return { id, trigger: cleanTrigger(item.trigger), actions: actions.map(cleanAction) };
  });
}

export function cleanScroll(input: unknown): ScrollBehavior | null {
  if (input === null || input === undefined) return null;
  if (!isObject(input)) throw new PrototypeError("Scroll behaviour is an object with position and overflow.");
  const out: ScrollBehavior = {};
  if (input.position !== undefined) out.position = oneOf(input.position, SCROLL_POSITIONS, "The scroll position");
  if (input.overflow !== undefined) out.overflow = oneOf(input.overflow, OVERFLOWS, "The overflow");
  if (out.position === "scroll") delete out.position;
  if (out.overflow === "none") delete out.overflow;
  return Object.keys(out).length ? out : null;
}

export function cleanPresentation(input: unknown): Presentation | null {
  if (input === null || input === undefined) return null;
  if (!isObject(input)) throw new PrototypeError("Presentation settings are an object with device and background.");
  const out: Presentation = {};
  if (input.device !== undefined) out.device = oneOf(input.device, DEVICE_IDS, "The device");
  if (out.device === "none") delete out.device;
  if (typeof input.background === "string" && input.background.trim()) out.background = input.background.trim();
  return Object.keys(out).length ? out : null;
}

/** The trigger's identity, for an instance's own interactions replacing those of its main with the same trigger. */
export function triggerKey(trigger: Trigger): string {
  if (trigger.type === "key") return `key:${trigger.key}`;
  if (trigger.type === "embedEvent") return `embedEvent:${trigger.name}`;
  return trigger.type;
}

/**
 * An instance's interactions: its own, then those of its main whose trigger it doesn't handle itself. Like Figma,
 * a button main that changes to its Hover variant on hover keeps doing so in every instance, while an instance can
 * add a click of its own.
 */
export function inheritInteractions(
  own: Interaction[] | undefined,
  main: Interaction[] | undefined,
): Interaction[] | undefined {
  if (!main?.length) return own;
  if (!own?.length) return main;
  const taken = new Set(own.map((interaction) => triggerKey(interaction.trigger)));
  return [...own, ...main.filter((interaction) => !taken.has(triggerKey(interaction.trigger)))];
}

/**
 * Interactions read from a team library's copy, as the using file sees them: a change to names a variant by the
 * library's id, which this file knows as "<libraryFileId>:<id>" (components.ts qualifyRef).
 */
export function qualifyInteractions(
  interactions: Interaction[] | undefined,
  library: string | null,
): Interaction[] | undefined {
  if (!library || !interactions?.length) return interactions;
  return interactions.map((interaction) => ({
    ...interaction,
    actions: interaction.actions.map((action) =>
      action.type === "changeTo" && !action.variantId.includes(":")
        ? { ...action, variantId: `${library}:${action.variantId}` }
        : action,
    ),
  }));
}

/** Ids an interaction list points at (destinations and variants). */
export function interactionTargets(interactions: Interaction[]): string[] {
  const out: string[] = [];
  for (const interaction of interactions)
    for (const action of interaction.actions) {
      if ("destinationId" in action) out.push(action.destinationId);
      if (action.type === "changeTo") out.push(action.variantId);
      if (action.type === "setEmbedInput") out.push(action.targetId);
    }
  return out;
}

/** The same interactions with destinations renamed through `rename` (copies keep pointing inside the copy). */
export function renameTargets(interactions: Interaction[], rename: (id: string) => string): Interaction[] {
  return interactions.map((interaction) => ({
    ...interaction,
    actions: interaction.actions.map((action) => {
      if ("destinationId" in action) return { ...action, destinationId: rename(action.destinationId) };
      if (action.type === "changeTo") return { ...action, variantId: rename(action.variantId) };
      if (action.type === "setEmbedInput") return { ...action, targetId: rename(action.targetId) };
      return action;
    }),
  }));
}

const TRIGGER_LABELS: Record<TriggerType, string> = {
  click: "On click",
  hover: "While hovering",
  press: "While pressing",
  afterDelay: "After delay",
  key: "Key",
  embedEvent: "On embed event",
};

export function triggerLabel(trigger: Trigger): string {
  if (trigger.type === "afterDelay") return `After ${trigger.delay} ms`;
  if (trigger.type === "key") return `Key ${keyLabel(trigger.key)}`;
  if (trigger.type === "embedEvent") return `On ${trigger.name}`;
  return TRIGGER_LABELS[trigger.type];
}

export function keyLabel(key: string): string {
  const names: Record<string, string> = {
    ArrowLeft: "Left",
    ArrowRight: "Right",
    ArrowUp: "Up",
    ArrowDown: "Down",
    " ": "Space",
    Escape: "Esc",
  };
  return names[key] ?? (key.length === 1 ? key.toUpperCase() : key);
}

export const ACTION_LABELS: Record<ActionType, string> = {
  navigate: "Navigate to",
  back: "Back",
  openOverlay: "Open overlay",
  swapOverlay: "Swap overlay",
  closeOverlay: "Close overlay",
  scrollTo: "Scroll to",
  openUrl: "Open link",
  changeTo: "Change to",
  setEmbedInput: "Set embed input",
};

export const TRANSITION_LABELS: Record<TransitionType, string> = {
  instant: "Instant",
  dissolve: "Dissolve",
  smartAnimate: "Smart animate",
  moveIn: "Move in",
  moveOut: "Move out",
  push: "Push",
  slideIn: "Slide in",
  slideOut: "Slide out",
};

export const EASING_LABELS: Record<Easing, string> = {
  linear: "Linear",
  easeIn: "Ease in",
  easeOut: "Ease out",
  easeInOut: "Ease in and out",
  easeInBack: "Ease in back",
  easeOutBack: "Ease out back",
  easeInOutBack: "Ease in and out back",
};
