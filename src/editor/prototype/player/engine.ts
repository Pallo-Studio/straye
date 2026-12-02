import {
  type Action,
  breakpointFrames,
  frameForWidth,
  type Interaction,
  listFlows,
  type OverlaySettings,
  PATH_SEP,
  ShellDoc,
  swapInstance,
  type Transition,
  type Trigger,
} from "@straye/doc";
import * as Y from "yjs";
import { rivePlayer } from "../../embeds/rive-player";
import { splinePlayer } from "../../embeds/spline-player";
import { EditorStore } from "../../store";
import type { LayerState } from "./smart-plan";

// The player's state machine. It presents a fork of the file: a second Y.Doc that follows every live edit (so the
// prototype updates while someone designs) but whose own changes, an instance switching to its hover variant,
// never leave the browser. Restart throws the fork away. The React side (player.tsx) draws what this holds and runs
// the animations; this decides what happens when a trigger fires. A file stored per page (packages/doc shell.ts)
// plays one page: the fork is of that page's doc and of the shell it reads pages, tokens and other pages' mains from.

export type Screen = { key: number; frameId: string };

/** A screen being left, kept on the stage while the transition plays, and how it goes. */
export type Leaving = Screen & { transition: Transition; reverse: boolean; snapshot: LayerSnapshot | null };

export type OverlayEntry = {
  key: number;
  frameId: string;
  settings: OverlaySettings;
  transition: Transition;
  /** The trigger's box in the viewport, for overlays placed next to it. */
  anchor: { x: number; y: number; width: number; height: number } | null;
};

/** Layers by their name path, with where they were and how they looked: what smart animate tweens from. */
export type LayerSnapshot = Map<string, LayerState & { clone?: HTMLElement }>;

export type PlayerView = {
  screen: Screen;
  leaving: Leaving | null;
  overlays: OverlayEntry[];
  /** Where Back goes: earlier screens, with the transition that left each. */
  history: { frameId: string; transition: Transition }[];
  /** Bumped by a misclick: the hotspots light up. */
  hint: number;
  /** Bumped by restart: the fork and every screen start over. */
  generation: number;
  scale: "fit" | "actual";
  /** A smart animate inside one layer (a variant change) waiting for the new layers to render. */
  morph: { scope: string; snapshot: LayerSnapshot; transition: Transition; container: HTMLElement } | null;
};

export type PlayerHost = {
  /** The element a screen's layers render in (its scroll container), by screen or overlay key. */
  container(key: number): HTMLElement | null;
  /** Takes a snapshot of the layers under `root` (name paths, boxes in unscaled pixels, the styles that tween). */
  snapshot(root: HTMLElement): LayerSnapshot;
  /** The viewport's scale (screen pixels per frame pixel). */
  scale(): number;
  /** The viewport element, for placing overlays next to their triggers. */
  viewport(): HTMLElement | null;
};

let nextKey = 1;

export class PlayerEngine {
  store: EditorStore;
  view: PlayerView;
  host: PlayerHost | null = null;
  /**
   * The width of the screen the prototype plays on (the device's, or the stage's), set by the stage as it lays out.
   * A frame with breakpoints shows the one whose range holds it, as the site would at that width.
   */
  width: number | null = null;
  private listeners = new Set<() => void>();
  private stopFollowing: (() => void) | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  /** Layers in a hover or press state, and the variant to go back to when it ends. */
  private held = new Map<string, { trigger: "hover" | "press"; revert: string | null; overlays: number[] }>();

  constructor(
    private live: Y.Doc,
    public pageId: string,
    readonly startFrameId: string,
    /** A paged file's shell doc, when `live` is one page's doc. */
    private readonly liveShell: Y.Doc | null = null,
    /** A paged file's other pages, loaded when a link goes to a frame on one (the editor's page source). */
    private readonly loadPage: ((pageId: string) => Promise<Y.Doc>) | null = null,
  ) {
    this.store = this.fork();
    this.view = {
      screen: { key: nextKey++, frameId: startFrameId },
      leaving: null,
      overlays: [],
      history: [],
      hint: 0,
      generation: 0,
      scale: "fit",
      morph: null,
    };
  }

  /** A read-only copy of the live doc that keeps applying its updates. */
  private fork(): EditorStore {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(this.live));
    const shell = this.liveShell ? new Y.Doc() : null;
    if (shell && this.liveShell) Y.applyUpdate(shell, Y.encodeStateAsUpdate(this.liveShell));
    this.shellCopy = shell;
    this.follow(copy);
    const store = shell
      ? new EditorStore(copy, { readOnly: true, shell: new ShellDoc(shell), pageId: this.pageId })
      : new EditorStore(copy, { readOnly: true });
    store.set({ pageId: this.pageId });
    return store;
  }

  /** The fork's copy of a paged file's shell. */
  private shellCopy: Y.Doc | null = null;

  private follow(copy: Y.Doc) {
    this.stopFollowing?.();
    const follow = (update: Uint8Array) => Y.applyUpdate(copy, update, "live");
    this.live.on("update", follow);
    const shell = this.shellCopy;
    const liveShell = this.liveShell;
    const followShell = (update: Uint8Array) => {
      if (shell) Y.applyUpdate(shell, update, "live");
    };
    liveShell?.on("update", followShell);
    this.stopFollowing = () => {
      this.live.off("update", follow);
      liveShell?.off("update", followShell);
    };
  }

  /**
   * Follows the live doc again after dispose(), catching up on what changed meanwhile. React runs an effect's
   * cleanup and then the effect again in development, so the player resumes in the effect it disposes in.
   */
  resume() {
    if (this.stopFollowing) return;
    const copy = this.store.ydoc;
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(this.live, Y.encodeStateVector(copy)), "live");
    const shell = this.shellCopy;
    if (shell && this.liveShell)
      Y.applyUpdate(shell, Y.encodeStateAsUpdate(this.liveShell, Y.encodeStateVector(shell)), "live");
    this.follow(copy);
    this.store.attach();
  }

  dispose() {
    this.clearTimers();
    this.stopFollowing?.();
    this.stopFollowing = null;
    this.store.detach();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(patch: Partial<PlayerView>) {
    this.view = { ...this.view, ...patch };
    for (const listener of this.listeners) listener();
  }

  // ---- Flows and restart ----

  flows() {
    return listFlows(this.store.doc, this.pageId);
  }

  /** Starts over at `frameId` (the current flow's start by default) with a fresh fork. */
  restart(frameId = this.flowStartOf(this.view.screen.frameId)) {
    this.clearTimers();
    this.held.clear();
    this.store.detach();
    this.store = this.fork();
    this.set({
      screen: { key: nextKey++, frameId },
      leaving: null,
      overlays: [],
      history: [],
      morph: null,
      generation: this.view.generation + 1,
    });
  }

  /** The flow a screen belongs to: the flow it started from, else the frame itself. */
  private flowStartOf(frameId: string): string {
    const first = this.view.history[0]?.frameId ?? frameId;
    return this.flows().some((flow) => flow.id === first) ? first : this.startFrameId;
  }

  /** The next or previous flow on the page, from the one being played. */
  stepFlow(step: 1 | -1) {
    const flows = this.flows();
    if (!flows.length) return;
    const current = this.flowStartOf(this.view.screen.frameId);
    const at = flows.findIndex((flow) => flow.id === current);
    const next = flows[(at + step + flows.length) % flows.length];
    if (next) this.restart(next.id);
  }

  setScale(scale: PlayerView["scale"]) {
    this.set({ scale });
  }

  // ---- Breakpoints ----

  /**
   * The frame drawn for a screen: for a responsive design (breakpoints.ts), the frame whose range holds the screen's
   * width, whichever of its frames the flow went to; any other frame is itself. History, flows and links keep the
   * frame as designed, so turning a phone or resizing the window redraws the same screen at its new width.
   */
  shown(frameId: string): string {
    if (this.width === null) return frameId;
    const frames = breakpointFrames(this.store.doc, frameId);
    if (frames.length < 2) return frameId;
    return frameForWidth(frames, this.width)?.id ?? frameId;
  }

  private publishedWidth: number | null = null;

  /**
   * Tells what renders outside the stage (the bar naming the frame) that the width changed. The stage sets `width`
   * as it lays out and calls this after, since a render can't notify.
   */
  publishWidth() {
    if (this.width === this.publishedWidth) return;
    this.publishedWidth = this.width;
    this.set({});
  }

  /** A layer's id as drawn in `frameId`'s shown frame: a breakpoint draws its base's layers under its own id. */
  private drawnId(frameId: string, id: string): string[] {
    const shown = this.shown(frameId);
    const base = this.store.doc.rawNode(shown)?.breakpoint?.baseId;
    return base && id !== shown ? [id, `${shown}${PATH_SEP}${id}`] : [id];
  }

  // ---- Triggers ----

  /** The interactions a layer answers to for a trigger type (and key). */
  private matching(id: string, type: Trigger["type"], key?: string): Interaction[] {
    const node = this.store.node(id);
    return (node?.interactions ?? []).filter(
      (interaction) =>
        interaction.trigger.type === type && (type !== "key" || (interaction.trigger as { key: string }).key === key),
    );
  }

  /** A click on `path` (deepest layer first): runs the first layer's click interactions. False when nothing took it. */
  click(path: string[], anchor: Element | null): boolean {
    for (const id of path) {
      const found = this.matching(id, "click");
      if (found.length) {
        for (const interaction of found) this.run(id, interaction, anchor);
        return true;
      }
    }
    return false;
  }

  /** The layers under the pointer changed: hover interactions start on layers it entered and end on those it left. */
  hover(path: string[], anchor: Element | null) {
    const under = new Set(path);
    for (const [id, state] of Array.from(this.held)) {
      if (state.trigger === "hover" && !under.has(id)) this.release(id);
    }
    for (const id of path) {
      if (this.held.has(id)) continue;
      const found = this.matching(id, "hover");
      if (!found.length) continue;
      this.hold(id, "hover", found, anchor);
    }
  }

  press(path: string[], anchor: Element | null): boolean {
    for (const id of path) {
      const found = this.matching(id, "press");
      if (!found.length) continue;
      this.hold(id, "press", found, anchor);
      return true;
    }
    return false;
  }

  /** The pointer lifted: every press interaction ends. */
  lift() {
    for (const [id, state] of Array.from(this.held)) if (state.trigger === "press") this.release(id);
  }

  /** A key: the first layer on screen (overlays first) with a matching key interaction runs it. */
  key(key: string): boolean {
    const roots = [...this.view.overlays.map((overlay) => overlay.frameId).reverse(), this.view.screen.frameId];
    for (const root of roots) {
      for (const id of this.subtree(this.shown(root))) {
        const found = this.matching(id, "key", key);
        if (!found.length) continue;
        for (const interaction of found) this.run(id, interaction, null);
        return true;
      }
    }
    return false;
  }

  private subtree(id: string): string[] {
    const out = [id];
    for (const child of this.store.childIds(id)) out.push(...this.subtree(child));
    return out;
  }

  /**
   * An event a layer's embed reported (a Rive event, by name; embeds/rive-player.ts): the layer's embedEvent
   * interactions for that name run. False when none did.
   */
  embedEvent(id: string, name: string, anchor: Element | null): boolean {
    const found = (this.store.node(id)?.interactions ?? []).filter(
      (interaction) => interaction.trigger.type === "embedEvent" && interaction.trigger.name === name,
    );
    for (const interaction of found) this.run(id, interaction, anchor);
    return found.length > 0;
  }

  /** Every layer on screen that does something on click: what the misclick hint outlines. */
  hotspots(): string[] {
    const roots = [this.view.screen.frameId, ...this.view.overlays.map((overlay) => overlay.frameId)];
    return roots.flatMap((root) =>
      this.subtree(this.shown(root)).filter((id) =>
        (this.store.node(id)?.interactions ?? []).some((i) => i.trigger.type === "click"),
      ),
    );
  }

  misclick() {
    this.set({ hint: Date.now() });
  }

  private hold(id: string, trigger: "hover" | "press", found: Interaction[], anchor: Element | null) {
    const node = this.store.node(id);
    const before = new Set(this.view.overlays.map((overlay) => overlay.key));
    this.held.set(id, { trigger, revert: node?.instance?.componentId ?? null, overlays: [] });
    for (const interaction of found) this.run(id, interaction, anchor);
    const opened = this.view.overlays.filter((overlay) => !before.has(overlay.key)).map((overlay) => overlay.key);
    const state = this.held.get(id);
    if (state) state.overlays = opened;
  }

  /**
   * Ends a hover or press, like Figma's "while" triggers: a layer that changed variant goes back to the one it had,
   * and overlays it opened close.
   */
  private release(id: string) {
    const state = this.held.get(id);
    this.held.delete(id);
    if (state?.overlays.length) {
      const closing = new Set(state.overlays);
      this.set({ overlays: this.view.overlays.filter((overlay) => !closing.has(overlay.key)) });
    }
    const current = this.store.node(id)?.instance?.componentId;
    if (state?.revert && current && current !== state.revert)
      this.changeTo(id, state.revert, { type: "smartAnimate", duration: 150, easing: "easeOut" });
  }

  /** Starts the timers for "after delay" on the frames now showing. */
  armTimers() {
    this.clearTimers();
    const roots = [this.view.screen.frameId, ...this.view.overlays.map((overlay) => overlay.frameId)].map((id) =>
      this.shown(id),
    );
    const screen = this.view.screen.key;
    for (const root of roots)
      for (const interaction of this.matching(root, "afterDelay")) {
        const delay = (interaction.trigger as { delay: number }).delay;
        this.timers.push(
          setTimeout(() => {
            if (this.view.screen.key === screen) this.run(root, interaction, null);
          }, delay),
        );
      }
  }

  private clearTimers() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }

  // ---- Actions ----

  run(from: string, interaction: Interaction, anchor: Element | null) {
    for (const action of interaction.actions) this.act(from, action, anchor);
  }

  private act(from: string, action: Action, anchor: Element | null) {
    switch (action.type) {
      case "navigate":
        return this.navigate(action.destinationId, action.transition);
      case "back":
        return this.back();
      case "openOverlay":
        return this.openOverlay(action.destinationId, action.overlay, action.transition, anchor);
      case "swapOverlay":
        return this.swapOverlay(action.destinationId, action.transition);
      case "closeOverlay":
        return this.closeOverlay();
      case "scrollTo":
        return this.scrollTo(action.destinationId, action.transition);
      case "openUrl":
        window.open(action.url, action.newTab ? "_blank" : "_self", "noopener,noreferrer");
        return;
      case "changeTo":
        return this.changeTo(from, action.variantId, action.transition);
      case "setEmbedInput":
        return this.setEmbedInput(action.targetId, action.input, action.value);
    }
  }

  /**
   * Sets an input of a layer's embed on screen (or fires a trigger, with no value), wherever the screens and
   * overlays draw it: a Rive state machine's input, or a Spline scene's variable (a value) or event
   * ("mouseDown:Cube", no value). False when no embed of that layer is showing.
   */
  setEmbedInput(id: string, input: string, value?: number | boolean | string): boolean {
    let done = false;
    const screens = [this.view.screen, ...this.view.overlays];
    for (const { key, frameId } of screens) {
      const container = this.host?.container(key);
      if (!container) continue;
      for (const drawn of this.drawnId(frameId, id)) {
        const layer = container.querySelector<HTMLElement>(
          `[data-node-id="${CSS.escape(drawn)}"] > [data-embed-layer]`,
        );
        if (!layer) continue;
        if (layer instanceof HTMLCanvasElement) {
          if (typeof value !== "string" && rivePlayer.setInput(layer, input, value)) done = true;
        } else if (splinePlayer.setInput(layer, input, value)) done = true;
      }
    }
    return done;
  }

  /**
   * The page of a paged file holding a top-level frame, from the shell's page meta: where a link to a frame this page
   * doesn't have goes. Null for a whole-file doc, or a frame no page lists.
   */
  pageOfFrame(frameId: string): string | null {
    if (!this.shellCopy) return null;
    const shell = new ShellDoc(this.shellCopy);
    for (const page of shell.pages())
      if (shell.pageMeta(page.id)?.frames.some((frame) => frame.id === frameId)) return page.id;
    return null;
  }

  /**
   * Plays another page of a paged file: its doc is loaded (and kept following, as the first page's was), and the
   * fork starts over on it, so a link to a frame on that page lands there. False when it can't be.
   */
  private async switchPage(frameId: string): Promise<boolean> {
    const pageId = this.pageOfFrame(frameId);
    if (!pageId || !this.loadPage || pageId === this.pageId) return false;
    const doc = await this.loadPage(pageId);
    this.clearTimers();
    this.held.clear();
    this.stopFollowing?.();
    this.stopFollowing = null;
    this.store.detach();
    this.live = doc;
    this.pageId = pageId;
    this.store = this.fork();
    return !!this.store.node(frameId);
  }

  /** A link to a frame on another page: that page plays from it, and Back returns to the frame left. */
  private async navigateAcross(frameId: string, transition: Transition) {
    const from = this.view.screen;
    if (!(await this.switchPage(frameId))) return;
    this.set({
      history: [...this.view.history, { frameId: from.frameId, transition }],
      screen: { key: nextKey++, frameId },
      leaving: null,
      overlays: [],
      morph: null,
      generation: this.view.generation + 1,
    });
    this.armTimers();
  }

  navigate(frameId: string, transition: Transition) {
    if (!this.store.node(frameId)) {
      void this.navigateAcross(frameId, transition).catch((error: unknown) =>
        console.warn("The page that link goes to didn't load.", error),
      );
      return;
    }
    const current = this.view.screen;
    const container = this.host?.container(current.key) ?? null;
    const snapshot =
      transition.type === "smartAnimate" && container && this.host ? this.host.snapshot(container) : null;
    this.held.clear();
    this.set({
      history: [...this.view.history, { frameId: current.frameId, transition }],
      screen: { key: nextKey++, frameId },
      leaving: transition.type === "instant" ? null : { ...current, transition, reverse: false, snapshot },
      overlays: [],
    });
    this.armTimers();
  }

  /** Back: closes the top overlay, else returns to the previous screen, playing its transition in reverse. */
  back() {
    if (this.view.overlays.length) return this.closeOverlay();
    const previous = this.view.history.at(-1);
    if (!previous) return;
    // Back to a frame on the page played before (a paged file): that page plays again.
    if (!this.store.node(previous.frameId)) {
      void this.switchPage(previous.frameId)
        .then((switched) => {
          if (!switched) return;
          this.set({
            history: this.view.history.slice(0, -1),
            screen: { key: nextKey++, frameId: previous.frameId },
            leaving: null,
            overlays: [],
            morph: null,
            generation: this.view.generation + 1,
          });
          this.armTimers();
        })
        .catch((error: unknown) => console.warn("The page Back goes to didn't load.", error));
      return;
    }
    const current = this.view.screen;
    const container = this.host?.container(current.key) ?? null;
    const smart = previous.transition.type === "smartAnimate";
    const snapshot = smart && container && this.host ? this.host.snapshot(container) : null;
    this.held.clear();
    this.set({
      history: this.view.history.slice(0, -1),
      screen: { key: nextKey++, frameId: previous.frameId },
      leaving:
        previous.transition.type === "instant"
          ? null
          : { ...current, transition: previous.transition, reverse: true, snapshot },
    });
    this.armTimers();
  }

  finishLeaving() {
    if (this.view.leaving) this.set({ leaving: null });
  }

  openOverlay(frameId: string, settings: OverlaySettings, transition: Transition, anchor: Element | null) {
    if (!this.store.node(frameId)) return;
    this.set({
      overlays: [
        ...this.view.overlays,
        { key: nextKey++, frameId, settings, transition, anchor: this.anchorBox(anchor) },
      ],
    });
    this.armTimers();
  }

  swapOverlay(frameId: string, transition: Transition) {
    const top = this.view.overlays.at(-1);
    if (!top || !this.store.node(frameId)) return;
    this.set({ overlays: [...this.view.overlays.slice(0, -1), { ...top, key: nextKey++, frameId, transition }] });
    this.armTimers();
  }

  closeOverlay() {
    if (!this.view.overlays.length) return;
    this.set({ overlays: this.view.overlays.slice(0, -1) });
    this.armTimers();
  }

  /** The trigger's box in the viewport's own pixels, for overlays placed next to it. */
  private anchorBox(anchor: Element | null) {
    const viewport = this.host?.viewport();
    if (!anchor || !viewport || !this.host) return null;
    const scale = this.host.scale();
    const box = anchor.getBoundingClientRect();
    const origin = viewport.getBoundingClientRect();
    return {
      x: (box.left - origin.left) / scale,
      y: (box.top - origin.top) / scale,
      width: box.width / scale,
      height: box.height / scale,
    };
  }

  scrollTo(id: string, transition: Transition) {
    const screens = [this.view.screen, ...this.view.overlays];
    for (const { key, frameId } of screens) {
      const container = this.host?.container(key);
      // The layer as this screen draws it: in a breakpoint, under the breakpoint's id.
      const target = this.drawnId(frameId, id)
        .map((drawn) => container?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(drawn)}"]`))
        .find((element) => !!element);
      if (!container || !target || !this.host) continue;
      const scale = this.host.scale();
      const top =
        (target.getBoundingClientRect().top - container.getBoundingClientRect().top) / scale + container.scrollTop;
      const left =
        (target.getBoundingClientRect().left - container.getBoundingClientRect().left) / scale + container.scrollLeft;
      container.scrollTo({ top, left, behavior: transition.type === "instant" ? "auto" : "smooth" });
      return;
    }
  }

  /** Switches an instance on screen to another variant of its set, tweening its layers when asked to. */
  changeTo(id: string, variantId: string, transition: Transition) {
    const node = this.store.node(id);
    if (!node?.instance || node.instance.componentId === variantId) return;
    const container = this.containerOf(id);
    const element = container?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`) ?? null;
    const snapshot = element && this.host && transition.type !== "instant" ? this.host.snapshot(element) : null;
    try {
      swapInstance(this.store.doc, id, variantId);
    } catch {
      return;
    }
    if (snapshot && container) this.set({ morph: { scope: id, snapshot, transition, container } });
  }

  finishMorph() {
    if (this.view.morph) this.set({ morph: null });
  }

  /** The screen or overlay container a layer is drawn in. */
  private containerOf(id: string): HTMLElement | null {
    const keys = [...this.view.overlays.map((overlay) => overlay.key).reverse(), this.view.screen.key];
    for (const key of keys) {
      const container = this.host?.container(key);
      if (container?.querySelector(`[data-node-id="${CSS.escape(id)}"]`)) return container;
    }
    return null;
  }
}
