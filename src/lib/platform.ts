import { useEffect, useState } from "react";

export function isMac(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

/** "Ctrl" or "⌘" for shortcut hints. Renders "Ctrl" on the server and switches after mount on a Mac. */
export function useModKey(): string {
  const [mod, setMod] = useState("Ctrl");
  useEffect(() => {
    if (isMac()) setMod("⌘");
  }, []);
  return mod;
}

/** Ctrl on Windows and Linux, Cmd on a Mac. */
export function hasMod(event: KeyboardEvent | React.KeyboardEvent | React.MouseEvent): boolean {
  return isMac() ? event.metaKey : event.ctrlKey;
}

/** Typing into a field: global shortcuts stay out of the way. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}
