// In-page instruments, installed with page.addInitScript so they run before any of the app's code on every document.
// They are plain functions with no imports: Playwright serialises them into the page.

export type ProbeArgs = {
  /** /files: every one of these names showing in the grid (or list). */
  dashboardNames: string[];
  /** /file/<id>: these layers drawn on the canvas with a size, live or as an artboard's picture (any one counts). */
  canvasNodeIds: string[];
  /** /sign-in (or / redirecting to it): the email field visible. */
  signInSelector: string;
};

export type ProbeResult = { probe: string; at: number | null; frames: number };

declare global {
  interface Window {
    __strayeProbe?: ProbeResult;
    __strayeFrames?: { times: number[]; running: boolean; styles: Set<string>; observer: MutationObserver };
  }
}

/**
 * Checks once a frame (in requestAnimationFrame, so a hit is in the frame about to be painted) whether the screen this
 * document is on shows what its target waits for, and records performance.now() (ms since navigation start) the
 * first time it does. The check is cheap: a few selectors, and rects only of what matched.
 */
export function installProbe(args: ProbeArgs): void {
  const path = location.pathname;
  const probe = path.startsWith("/files")
    ? "dashboard"
    : path.startsWith("/file/")
      ? "canvas"
      : path === "/" || path.startsWith("/sign-in")
        ? "sign-in"
        : null;
  if (!probe) return;
  const result: ProbeResult = { probe, at: null, frames: 0 };
  window.__strayeProbe = result;
  const shown = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0;
  };
  const checks: Record<string, () => boolean> = {
    dashboard: () => {
      // The page's main column only: the sidebar lists recents and favourites by name too.
      const main = document.querySelector("main");
      if (!main) return false;
      const wanted = new Set(args.dashboardNames);
      // Text nodes, so it holds for the grid and the list view alike, whatever element carries the name.
      const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.nodeValue ?? "";
        if (wanted.has(text) && node.parentElement && shown(node.parentElement)) wanted.delete(text);
        if (!wanted.size) return true;
      }
      return false;
    },
    canvas: () =>
      args.canvasNodeIds.some((id) => {
        const element = document.querySelector(
          `[data-world] :is([data-node-id="${CSS.escape(id)}"], [data-board-picture="${CSS.escape(id)}"])`,
        );
        return !!element && shown(element);
      }),
    "sign-in": () => {
      if (location.pathname !== "/sign-in") return false;
      const element = document.querySelector(args.signInSelector);
      return !!element && shown(element) && (element as HTMLElement).checkVisibility?.() !== false;
    },
  };
  const check = checks[probe] as () => boolean;
  const deadline = 60_000;
  const tick = () => {
    result.frames++;
    if (check()) {
      result.at = performance.now();
      return;
    }
    if (performance.now() < deadline) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/**
 * Starts recording every frame's timestamp, for frame times while dragging, and watches the dragged layer's style
 * attribute (a MutationObserver needs no layout, so it adds no work to the frames it measures) to prove the drag
 * moved it.
 */
export function startFrames(nodeId: string): void {
  const styles = new Set<string>();
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      const element = record.target as HTMLElement;
      if (element.dataset?.nodeId === nodeId) styles.add(element.getAttribute("style") ?? "");
    }
  });
  observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["style"] });
  const frames = { times: [] as number[], running: true, styles, observer };
  window.__strayeFrames = frames;
  const tick = (now: number) => {
    if (!frames.running) return;
    frames.times.push(now);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Stops recording: the frame times (gaps between consecutive frames) in ms, and how many styles the layer went through. */
export function stopFrames(): { deltas: number[]; styles: number } {
  const frames = window.__strayeFrames;
  if (!frames) return { deltas: [], styles: 0 };
  frames.running = false;
  frames.observer.disconnect();
  const deltas: number[] = [];
  for (let i = 1; i < frames.times.length; i++)
    deltas.push((frames.times[i] as number) - (frames.times[i - 1] as number));
  return { deltas, styles: frames.styles.size };
}
