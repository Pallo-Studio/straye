// Still frames of CSS animations (animation.ts). Exports, thumbnails and screenshots show each animation at its
// poster time: what --straye-poster names for its entry (render.ts writes it on the canvas and the render page), or
// its end state. Video export and get_screenshot's `time` seek every animation to one moment instead.
// Both functions are self-contained, with no imports or outside names, so the server can hand their source to the
// render page through the DevTools protocol (src/lib/server/mcp), where no script of the page's own may run.

/**
 * Pauses every animation under `root` (the root's own included, or the whole page for a document) and seeks it:
 * to `time` in ms when given, else to its poster time. Returns how many it froze.
 */
export function freezeAnimations(root: Element | Document, time?: number | null): number {
  const all =
    "documentElement" in root ? (root as Document).getAnimations() : (root as Element).getAnimations({ subtree: true });
  let frozen = 0;
  for (const animation of all) {
    const effect = animation.effect as KeyframeEffect | null;
    if (!effect) continue;
    animation.pause();
    let at = typeof time === "number" && Number.isFinite(time) ? Math.max(0, time) : null;
    if (at === null) {
      // The entry's poster: its place among its element's CSS animations is its place in the longhand lists.
      const target = effect.target as HTMLElement | null;
      const name = (animation as Animation & { animationName?: string }).animationName;
      if (target && name !== undefined) {
        const own = target
          .getAnimations()
          .filter((candidate) => (candidate as Animation & { animationName?: string }).animationName !== undefined);
        const posters = (target.style?.getPropertyValue("--straye-poster") ?? "").split(",").map((p) => p.trim());
        const poster = Number(posters[own.indexOf(animation)]);
        if (posters[own.indexOf(animation)] && Number.isFinite(poster)) at = Math.max(0, poster);
      }
    }
    if (at === null) {
      const timing = effect.getComputedTiming();
      const end = Number(timing.endTime);
      // An endless animation's end state is the end of its first run.
      at = Number.isFinite(end) ? end : Number(timing.delay ?? 0) + Number(timing.duration ?? 0);
    }
    animation.currentTime = at;
    frozen++;
  }
  return frozen;
}

/**
 * Writes what every animation under `root` shows right now into its element's inline style and takes the
 * animations off, so a copy of the DOM drawn somewhere animations don't run (an SVG picture, a clone) shows the
 * same frame. Call freezeAnimations first to pick the frame. Returns how many elements it baked.
 */
export function bakeAnimations(root: Element): number {
  const elements = new Map<HTMLElement, Set<string>>();
  for (const animation of root.getAnimations({ subtree: true })) {
    const effect = animation.effect as KeyframeEffect | null;
    const target = effect?.target as HTMLElement | null;
    if (!effect || !target?.style) continue;
    const props = elements.get(target) ?? new Set<string>();
    for (const frame of effect.getKeyframes())
      for (const key of Object.keys(frame))
        if (!["offset", "computedOffset", "easing", "composite"].includes(key)) props.add(key);
    elements.set(target, props);
  }
  // Read everything first: writing one element's style must not change what another reads.
  const values: [HTMLElement, [string, string][]][] = [];
  for (const [element, props] of elements) {
    const computed = getComputedStyle(element);
    const kebab = (prop: string) =>
      prop.startsWith("--") ? prop : prop.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`).replace(/^css-/, "");
    values.push([element, [...props].map((prop) => [kebab(prop), computed.getPropertyValue(kebab(prop))])]);
  }
  for (const [element, entries] of values) {
    for (const [prop, value] of entries) if (value) element.style.setProperty(prop, value);
    element.style.setProperty("animation", "none");
  }
  return values.length;
}
