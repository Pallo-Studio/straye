import { useSyncExternalStore } from "react";

// False in the server's HTML and during hydration, true once React runs the page in the browser. Forms keep their
// submit disabled until then: a click before that would be the browser's own submit, which reloads the page and
// wipes what was typed.

const subscribe = () => () => {};

export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
