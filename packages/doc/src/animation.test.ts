import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  animationLonghands,
  canvasAnimationStyles,
  keyframesCss,
  liftAnimationStyles,
  normalizeAnimation,
  posterTime,
} from "./animation";
import { ANIMATION_PRESETS, presetAnimation } from "./animation-presets";
import { createComponent, createInstance, resetOverrides } from "./component-ops";
import { CanvasDoc } from "./doc";
import { sanitizeKeyframes } from "./keyframes";
import { catchUpRenames, followRenames, joinSnapshot, shellFromSnapshot, splitSnapshot } from "./paged";
import { renderDocumentHtml, renderStyle } from "./render";
import { ShellDoc } from "./shell";
import { docFromSnapshot, restoreSnapshot, toSnapshot } from "./snapshot";

function fresh() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  const pageId = doc.ensurePage();
  return { doc, pageId };
}

describe("presets", () => {
  it("every preset compiles to keyframes the sanitizer keeps whole", () => {
    for (const preset of ANIMATION_PRESETS) {
      const out = sanitizeKeyframes(preset.css);
      expect(out.errors, preset.id).toEqual([]);
      expect(out.css, preset.id).toBe(preset.css.replace(/ } /g, " }\n").replace(/, /g, ", "));
      expect(normalizeAnimation({ name: preset.id }).duration).toBe(preset.defaults.duration);
    }
    const css = keyframesCss([]);
    for (const preset of ANIMATION_PRESETS) expect(css).toContain(`@keyframes ${preset.id} {`);
  });

  it("moves with the individual transform properties, so a layer's own transform stays", () => {
    for (const id of ["slide-up", "spin", "float", "pulse", "shake", "flip3d", "tilt3d"]) {
      const preset = ANIMATION_PRESETS.find((p) => p.id === id);
      expect(preset?.css, id).not.toMatch(/transform:/);
    }
    expect(ANIMATION_PRESETS.find((p) => p.id === "flip3d")?.css).toContain("rotate: y");
  });

  it("the file's own keyframes shadow a preset of the same name", () => {
    const css = keyframesCss([["fade", { css: "from { opacity: 0.5 }" }]]);
    expect(css.match(/@keyframes fade \{/g)).toHaveLength(1);
    expect(css).toContain("opacity: 0.5");
  });
});

describe("animation model", () => {
  it("normalizes and refuses bad input", () => {
    expect(normalizeAnimation({ name: "spin" })).toEqual({
      name: "spin",
      duration: 1200,
      easing: "linear",
      iterations: "infinite",
      fillMode: "both",
    });
    expect(() => normalizeAnimation({ name: "x}", duration: 100 })).toThrow();
    expect(() => normalizeAnimation({ name: "fade", easing: "expression(1)" })).toThrow(/easing/);
    expect(() => normalizeAnimation({ name: "fade", trigger: "click" })).toThrow(/trigger/);
    expect(() => normalizeAnimation({ name: "fade", duration: -1 })).toThrow(/duration/);
  });

  it("compiles to longhands, with trigger gates and poster times on the canvas", () => {
    const list = [presetAnimation("fade"), presetAnimation("pulse", { trigger: "hover", posterTime: 400 })];
    expect(animationLonghands(list)).toEqual({
      animationName: "fade, pulse",
      animationDuration: "500ms, 1600ms",
      animationDelay: "0ms, 0ms",
      animationTimingFunction: "cubic-bezier(0, 0, 0.58, 1), cubic-bezier(0.42, 0, 0.58, 1)",
      animationIterationCount: "1, infinite",
      animationDirection: "normal, normal",
      animationFillMode: "both, both",
    });
    const canvas = canvasAnimationStyles(list);
    expect(canvas.animationPlayState).toBe("running, var(--straye-hover, paused)");
    expect(canvas["--straye-poster"]).toBe("end, 400");
    expect(posterTime(list[0] as never)).toBe(500);
  });

  it("reads the animation shorthand and longhands from CSS", () => {
    const lifted = liftAnimationStyles({
      color: "red",
      animation: "rise 0.8s cubic-bezier(0, 0, 0.58, 1) 200ms infinite alternate both, fade 1s",
    });
    expect(lifted.styles).toEqual({ color: "red" });
    expect(lifted.animations).toEqual(
      [
        {
          name: "rise",
          duration: 800,
          delay: 200,
          easing: "easeOut",
          iterations: "infinite",
          direction: "alternate",
          fillMode: "both",
        },
        { name: "fade", duration: 1000, easing: "easeOut", fillMode: "both", trigger: undefined },
      ].map((entry) => JSON.parse(JSON.stringify(entry))),
    );
    const longhands = liftAnimationStyles({
      animationName: "a, b",
      animationDuration: "2s",
      animationIterationCount: "3",
    });
    expect(longhands.animations.map((a) => [a.name, a.duration, a.iterations])).toEqual([
      ["a", 2000, 3],
      ["b", 2000, 3],
    ]);
  });
});

describe("animation in the doc", () => {
  it("stores, renders and lifts animation CSS written as styles", () => {
    const { doc, pageId } = fresh();
    const [id] = doc.insertSpecs(
      [{ type: "frame", styles: { width: 100, height: 100, animation: "spin 2s linear infinite" } }],
      { parentId: null, pageId },
    ) as [string];
    expect(doc.node(id)?.animation).toEqual([
      { name: "spin", duration: 2000, easing: "linear", iterations: "infinite", fillMode: "both" },
    ]);
    expect(doc.node(id)?.styles.animation).toBeUndefined();
    expect(renderStyle(doc.requireNode(id)).animationName).toBe("spin");
    doc.updateStyles([id], { animation: "none" });
    expect(doc.node(id)?.animation).toBeUndefined();
  });

  it("resets a longhand set to null or empty on each entry, and only a cleared name takes the animations off", () => {
    const { doc, pageId } = fresh();
    const insert = () =>
      doc.insertSpecs(
        [
          {
            type: "frame",
            styles: { width: 100, height: 100, animation: "orbit 2s linear 200ms infinite, glow 1s ease-in alternate" },
          },
        ],
        { parentId: null, pageId },
      )[0] as string;
    const id = insert();
    expect(doc.updateStyles([id], { animationDuration: null })).toEqual([]);
    expect(doc.node(id)?.animation).toEqual([
      { name: "orbit", duration: 600, delay: 200, easing: "linear", iterations: "infinite" },
      { name: "glow", duration: 600, easing: "ease-in", direction: "alternate" },
    ]);
    doc.updateStyles([id], { animationTimingFunction: "", animationDelay: "50ms" });
    expect(doc.node(id)?.animation).toEqual([
      { name: "orbit", duration: 600, delay: 50, iterations: "infinite" },
      { name: "glow", duration: 600, delay: 50, direction: "alternate" },
    ]);
    doc.updateStyles([id], { animation: null });
    expect(doc.node(id)?.animation).toBeUndefined();
    const other = insert();
    doc.updateStyles([other], { animationName: "", animationDuration: "3s" });
    expect(doc.node(other)?.animation).toBeUndefined();
  });

  it("keeps keyframes on the shell, sanitized, and renames the animations that play them", () => {
    const shell = new ShellDoc();
    const doc = new CanvasDoc(new Y.Doc(), { origin: "test", shell, pageId: "p1" });
    shell.pagesArray.push([new Y.Map(Object.entries({ id: "p1", name: "Page", background: "" }))]);
    doc.setKeyframes("rise", "from { translate: 0 20px }");
    expect(shell.ydoc.getMap("keyframes").get("rise")).toEqual({ css: "0% { translate: 0 20px; }" });
    expect(() => doc.setKeyframes("bad", "from { background: url(https://evil.test/x) }")).toThrow(/assets/);
    const [id] = doc.insertSpecs([{ type: "frame", animation: [{ name: "rise", duration: 500 }] }], {
      parentId: null,
      pageId: "p1",
    }) as [string];
    doc.setKeyframes("rise", null, { rename: "lift" });
    expect(doc.keyframes().map((k) => k.name)).toEqual(["lift"]);
    expect(doc.node(id)?.animation?.[0]?.name).toBe("lift");
    const html = renderDocumentHtml(doc, [id]);
    expect(html).toContain("<style data-straye-keyframes>");
    expect(html).toContain("@keyframes lift {");
    expect(html).toContain("@keyframes fade {");
    doc.setKeyframes("lift", null);
    expect(doc.keyframes()).toEqual([]);
  });

  it("moves the animations on every page of a paged file when keyframes are renamed", () => {
    const shell = new ShellDoc();
    for (const id of ["p1", "p2"]) shell.pagesArray.push([new Y.Map(Object.entries({ id, name: id, background: "" }))]);
    const pages = ["p1", "p2"].map((pageId) => {
      const doc = new CanvasDoc(new Y.Doc(), { origin: "test", shell, pageId });
      followRenames(doc);
      return doc;
    });
    const [one, two] = pages as [CanvasDoc, CanvasDoc];
    one.setKeyframes("rise", "from { opacity: 0 }");
    const play = (doc: CanvasDoc, pageId: string) =>
      doc.insertSpecs([{ type: "frame", animation: [{ name: "rise", duration: 500 }] }], {
        parentId: null,
        pageId,
      })[0] as string;
    const first = play(one, "p1");
    const second = play(two, "p2");
    // set_keyframes over MCP runs on a scratch doc that holds no page (page-ops.ts runShellMcp).
    const scratch = new CanvasDoc(new Y.Doc(), { origin: "agent", shell });
    followRenames(scratch);
    scratch.setKeyframes("rise", null, { rename: "lift" });
    expect(shell.renames()).toMatchObject([{ from: "rise", to: "lift", kind: "keyframes" }]);
    for (const doc of pages) catchUpRenames(doc);
    expect(one.node(first)?.animation?.[0]?.name).toBe("lift");
    expect(two.node(second)?.animation?.[0]?.name).toBe("lift");
    // Renamed in the Edit CSS drawer on the open page, the other pages follow.
    one.setKeyframes("lift", null, { rename: "soar" });
    expect(one.node(first)?.animation?.[0]?.name).toBe("soar");
    expect(catchUpRenames(one)).toBe(0);
    expect(catchUpRenames(two)).toBe(1);
    expect(two.node(second)?.animation?.[0]?.name).toBe("soar");
  });

  it("resolves instance roots and layers: inherit, override, remove and reset", () => {
    const { doc, pageId } = fresh();
    const [main] = doc.insertSpecs(
      [
        {
          type: "frame",
          name: "Card",
          animation: [presetAnimation("fade")],
          children: [{ type: "frame", name: "Badge", animation: [presetAnimation("pulse")] }],
        },
      ],
      { parentId: null, pageId },
    ) as [string];
    createComponent(doc, [main]);
    const instance = createInstance(doc, main, { parentId: null, pageId }, { left: 400, top: 0 });
    const badge = doc.childIds(instance)[0] as string;
    // Inherited from the main.
    expect(doc.node(instance)?.animation?.[0]?.name).toBe("fade");
    expect(doc.node(badge)?.animation?.[0]?.name).toBe("pulse");
    // An override on a layer replaces the main's list.
    doc.setAnimation([badge], [presetAnimation("shake")]);
    expect(doc.node(badge)?.animation?.map((a) => a.name)).toEqual(["shake"]);
    expect(doc.node(doc.childIds(main)[0] as string)?.animation?.[0]?.name).toBe("pulse");
    // Removing stores an empty list, so the main's stays off.
    doc.setAnimation([badge], null);
    expect(doc.node(badge)?.animation).toBeUndefined();
    // The root: its own list replaces the main's; removing keeps the main's off.
    doc.setAnimation([instance], [presetAnimation("spin")]);
    expect(doc.node(instance)?.animation?.map((a) => a.name)).toEqual(["spin"]);
    doc.setAnimation([instance], null);
    expect(doc.node(instance)?.animation).toBeUndefined();
    // Main changes flow to instances that didn't set their own.
    const other = createInstance(doc, main, { parentId: null, pageId }, { left: 800, top: 0 });
    doc.setAnimation([main], [presetAnimation("float")]);
    expect(doc.node(other)?.animation?.[0]?.name).toBe("float");
    // Reset brings the main's back.
    resetOverrides(doc, instance);
    resetOverrides(doc, badge);
    expect(doc.node(instance)?.animation?.[0]?.name).toBe("float");
    expect(doc.node(badge)?.animation?.[0]?.name).toBe("pulse");
    // A copy keeps the instance's own list, and a detached copy keeps what it played.
    doc.setAnimation([instance], [presetAnimation("scale")]);
    const spec = doc.toSpec(instance);
    expect(spec.animation?.[0]?.name).toBe("scale");
    expect(spec.instance?.resolvedAnimation?.[0]?.name).toBe("scale");
  });

  it("keeps keyframes through versions, whole-file and per page", () => {
    const { doc } = fresh();
    doc.setKeyframes("rise", "from { translate: 0 20px }");
    const snapshot = toSnapshot(doc);
    expect(snapshot.keyframes).toEqual([{ name: "rise", css: "0% { translate: 0 20px; }" }]);
    expect(new CanvasDoc(docFromSnapshot(snapshot)).keyframes().map((k) => k.name)).toEqual(["rise"]);
    const { shell, pages } = splitSnapshot(snapshot);
    expect(shell.keyframes).toEqual(snapshot.keyframes);
    expect(shellFromSnapshot(shell).keyframes()).toEqual(snapshot.keyframes);
    expect(joinSnapshot(shell, pages).keyframes).toEqual(snapshot.keyframes);
    doc.setKeyframes("later", "to { opacity: 0 }");
    restoreSnapshot(doc, snapshot);
    expect(doc.keyframes().map((k) => k.name)).toEqual(["rise"]);
  });
});
