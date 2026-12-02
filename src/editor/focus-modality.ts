/**
 * Which element the keyboard brought focus to, judged by the editor's own record of the last input rather than
 * `:focus-visible`. Chromium makes a clicked button match `:focus-visible` as soon as any key is pressed on it, so
 * that selector can't tell a button reached with Tab from one that was clicked and then sent a canvas key.
 *
 * A pointer press anywhere puts the editor in mouse mode, and a Tab puts it in keyboard mode. An element focused in
 * keyboard mode counts as reached from the keyboard until the next pointer press or focus change.
 */
export function trackFocusModality(view: EventTarget) {
  let keyboard = false;
  let reached: EventTarget | null = null;
  let stopped = false;
  const onPointerDown = () => {
    if (stopped) return;
    keyboard = false;
  };
  const onKeyDown = (event: Event) => {
    if (stopped) return;
    if ((event as KeyboardEvent).key === "Tab") keyboard = true;
  };
  const onFocusIn = (event: Event) => {
    if (stopped) return;
    reached = keyboard ? event.target : null;
  };
  // Capture, so the mode is set before the press or key reaches anything that might stop it or move focus.
  // One signal removes all three. Node before 26 ignores a bare `true` passed to removeEventListener and looks for a
  // listener without capture, so removing them one by one left these in place.
  const listening = new AbortController();
  const options = { capture: true, signal: listening.signal };
  view.addEventListener("pointerdown", onPointerDown, options);
  view.addEventListener("keydown", onKeyDown, options);
  view.addEventListener("focusin", onFocusIn, options);
  return {
    /** Whether `target` has focus because the keyboard moved it there, and no pointer has been pressed since. */
    byKeyboard: (target: EventTarget | null) => keyboard && target !== null && target === reached,
    stop: () => {
      stopped = true;
      listening.abort();
    },
  };
}
