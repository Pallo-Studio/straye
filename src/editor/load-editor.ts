import { lazy } from "react";

// The editor's code is most of the file route's weight. It loads on its own, started by the route's loader (on
// hover, or as the route starts), so the file's local copy, its room pass and its socket get going while it
// downloads instead of after. Its own module because route loaders sit in the app's entry bundle (and TanStack's
// route splitting can't share a mutable binding between the loader and the component).

export type EditorComponent = typeof import("./editor")["Editor"];

let loaded: EditorComponent | null = null;

/** Starts loading the editor's code, or returns the load already under way. */
export function loadEditor() {
  return import("./editor").then((module) => {
    loaded = module.Editor;
    return module;
  });
}

/** The editor, once its code is in: rendering it directly skips the tick lazy() suspends for on a first render. */
export function loadedEditor(): EditorComponent | null {
  return loaded;
}

/** The editor before its code is in: shows the Suspense fallback until it is. */
export const LazyEditor = lazy(() => loadEditor().then((module) => ({ default: module.Editor })));
