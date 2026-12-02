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
      // The entry's poster: the n-th running animation of a name is the n-th entry of that name in the longhand
      // lists. Its place among the element's animations won't do: a name with no keyframes runs nothing, which
      // shifts every later one.
      const target = effect.target as HTMLElement | null;
      const name = (animation as Animation & { animationName?: string }).animationName;
      if (target && name !== undefined) {
        let seen = 0;
        for (const candidate of target.getAnimations()) {
          if (candidate === animation) break;
          if ((candidate as Animation & { animationName?: string }).animationName === name) seen++;
        }
        const list = (prop: string) =>
          (target.style?.getPropertyValue(prop) ?? "").split(",").map((p) => p.trim().replace(/^["']|["']$/g, ""));
        const names = list("animation-name");
        const posters = list("--straye-poster");
        let entry = -1;
        for (let i = 0, n = 0; i < names.length && entry < 0; i++) if (names[i] === name && n++ === seen) entry = i;
        const poster = Number(posters[entry]);
        if (entry >= 0 && posters[entry] && Number.isFinite(poster)) at = Math.max(0, poster);
      }
    }
    if (at === null) {
      const timing = effect.getComputedTiming();
      const end = Number(timing.endTime);
      // An endless animation's end state is the end of its first run, just before it: at delay + duration exactly,
      // the second run has begun, and shows its first keyframe.
      at = Number.isFinite(end) ? end : Math.max(0, Number(timing.delay ?? 0) + Number(timing.duration ?? 0) - 0.01);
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
  // translate, rotate and scale apply before `transform`, about the same origin: folded into it, in that order, so
  // what reads the transform alone (vector export) sees the whole frame.
  const fold = (translate: string, rotate: string, scale: string, transform: string) => {
    const parts: string[] = [];
    const t = translate.trim().split(/\s+/);
    if (translate && translate !== "none")
      parts.push(t.length > 2 ? `translate3d(${t[0]}, ${t[1]}, ${t[2]})` : `translate(${t[0]}, ${t[1] ?? "0px"})`);
    const r = rotate.trim().split(/\s+/);
    if (rotate && rotate !== "none") {
      if (r.length === 1) parts.push(`rotate(${r[0]})`);
      else if (r.length === 2) parts.push(`rotate${(r[0] as string).toUpperCase()}(${r[1]})`);
      else parts.push(`rotate3d(${r[0]}, ${r[1]}, ${r[2]}, ${r[3]})`);
    }
    const sc = scale.trim().split(/\s+/);
    if (scale && scale !== "none")
      parts.push(sc.length > 2 ? `scale3d(${sc[0]}, ${sc[1]}, ${sc[2]})` : `scale(${sc[0]}, ${sc[1] ?? sc[0]})`);
    if (transform && transform !== "none") parts.push(transform);
    return parts.join(" ") || "none";
  };
  for (const [element, entries] of values) {
    for (const [prop, value] of entries) if (value) element.style.setProperty(prop, value);
    element.style.setProperty("animation", "none");
    const computed = getComputedStyle(element);
    const folded = fold(
      computed.getPropertyValue("translate"),
      computed.getPropertyValue("rotate"),
      computed.getPropertyValue("scale"),
      computed.getPropertyValue("transform"),
    );
    for (const prop of ["translate", "rotate", "scale"]) element.style.setProperty(prop, "none");
    element.style.setProperty("transform", folded);
  }
  return values.length;
}
