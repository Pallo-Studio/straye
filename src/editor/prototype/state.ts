import { useSyncExternalStore } from "react";
import { type EditorStore, useEditor } from "../store";

// The prototyping interface's own state, kept beside the editor's (one per EditorStore) so the editor's view type
// stays as it is: the link tool, a noodle being dragged, the interaction being edited, and whether the player is
// open. Which right panel tab shows (Prototype among them) is the editor's rightTab.

export type LinkDrag = {
  /** The layer the noodle starts from. */
  from: string;
  /** The pointer, in world coordinates. */
  x: number;
  y: number;
  /** The top-level frame under the pointer it would link to. */
  target: string | null;
};

export type PrototypeView = {
  /** L: click a layer and drag to a frame to link them. */
  linkTool: boolean;
  drag: LinkDrag | null;
  /** The interaction whose editor is open: its layer and id. */
  editing: { nodeId: string; interactionId: string } | null;
  /** The player is open, starting from this top-level frame. */
  presenting: { frameId: string } | null;
};

const INITIAL: PrototypeView = { linkTool: false, drag: null, editing: null, presenting: null };

export class PrototypeState {
  view: PrototypeView = INITIAL;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(patch: Partial<PrototypeView>) {
    const next = { ...this.view, ...patch };
    if ((Object.keys(patch) as (keyof PrototypeView)[]).every((key) => this.view[key] === next[key])) return;
    this.view = next;
    for (const listener of this.listeners) listener();
  }
}

const states = new WeakMap<EditorStore, PrototypeState>();

export function prototypeState(store: EditorStore): PrototypeState {
  let state = states.get(store);
  if (!state) {
    state = new PrototypeState();
    states.set(store, state);
  }
  return state;
}

export function usePrototype<T>(pick: (view: PrototypeView) => T): T {
  const state = prototypeState(useEditor());
  return useSyncExternalStore(
    state.subscribe,
    () => pick(state.view),
    () => pick(state.view),
  );
}
