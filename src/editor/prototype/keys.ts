import { hasMod } from "~/lib/platform";
import { showRightTab } from "../panels/right-tabs";
import type { EditorStore } from "../store";
import { present } from "./panel";
import { prototypeState } from "./state";

// Prototyping's keys, checked before the editor's own (shortcuts.ts). While the player is open it owns the keyboard.

const TAB_KEYS = { Digit8: "design", Digit9: "prototype", Digit0: "inspect" } as const;

/** Handles a prototyping key; true when the editor should leave the event alone. */
export function prototypeKey(store: EditorStore, event: KeyboardEvent): boolean {
  const state = prototypeState(store);
  if (state.view.presenting) return true;
  const mod = hasMod(event);
  if (mod && event.altKey && event.key === "Enter") {
    event.preventDefault();
    present(store);
    return true;
  }
  // Alt 8, 9 and 0: the right panel's Design, Prototype and Inspect tabs.
  const tab = event.altKey && !mod && !event.shiftKey ? TAB_KEYS[event.code as keyof typeof TAB_KEYS] : undefined;
  if (tab) {
    event.preventDefault();
    showRightTab(store, tab);
    return true;
  }
  if (!mod && !event.altKey && !event.shiftKey && event.code === "KeyL" && !store.view.readOnly) {
    event.preventDefault();
    const on = !state.view.linkTool;
    state.set({ linkTool: on, drag: null });
    if (on) store.set({ tool: "move", rightTab: "prototype" });
    return true;
  }
  if (event.key === "Escape" && (state.view.linkTool || state.view.drag)) {
    event.preventDefault();
    state.set({ linkTool: false, drag: null });
    return true;
  }
  return false;
}
