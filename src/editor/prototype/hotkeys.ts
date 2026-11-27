import type { HotkeyGroup } from "../shortcuts";

// Prototyping's rows in the keyboard shortcuts sheet. A leaf module, so shortcuts.ts can list it at load time.

export const PROTOTYPE_HOTKEYS: HotkeyGroup = {
  title: "Prototype",
  keys: [
    ["Present", "Ctrl Alt Enter"],
    ["Link tool: drag from a layer to a frame", "L"],
    ["Design tab", "Alt 8"],
    ["Prototype tab", "Alt 9"],
    ["Inspect tab", "Alt 0"],
  ],
};
