// Performance marks for the load milestones (ENV.md "Load performance"), read by the perf suite and visible in any
// browser's performance panel. Each is set once per page load, relative to the navigation's start.

export const MARKS = {
  /** src/boot.ts started: the app's code is in and running. */
  boot: "straye:boot",
  /** The dashboard's cached queries are back in memory from IndexedDB (or there were none to restore). */
  cacheRestored: "straye:cache-restored",
  /** The dashboard's file grid (Recents or Files) first painted with files in it. */
  dashboardGrid: "straye:dashboard-grid-painted",
  /** The editor's canvas first painted a layer of the open page. */
  canvasFirstPaint: "straye:canvas-first-paint",
} as const;

/** Sets a mark, unless this page load already has it. */
export function markOnce(name: string, detail?: Record<string, unknown>): void {
  try {
    if (typeof performance === "undefined" || performance.getEntriesByName(name, "mark").length > 0) return;
    performance.mark(name, detail ? { detail } : undefined);
  } catch {
    // Marks are only measurements: never let one break the page.
  }
}

/** Sets a mark in the frame that paints what was just rendered (the next animation frame). */
export function markPaintOnce(name: string, detail?: Record<string, unknown>): void {
  if (typeof requestAnimationFrame === "undefined") markOnce(name, detail);
  else requestAnimationFrame(() => markOnce(name, detail));
}
