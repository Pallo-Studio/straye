import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { Animation } from "./animation";
import { presetAnimation } from "./animation-presets";
import { componentCode } from "./component-code";
import { createComponent, createInstance } from "./component-ops";
import { CanvasDoc } from "./doc";
import { toHtml, toJsx } from "./export";
import { toHtmlDocument } from "./seo-code";
import { toTailwindJsx } from "./tailwind";
import type { NodeSpec } from "./types";

function fresh() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  const pageId = doc.ensurePage();
  return { doc, pageId };
}

/** A card holding one layer per animation given, named after it. */
function card(doc: CanvasDoc, pageId: string, layers: Record<string, Animation[]>): string {
  const children: NodeSpec[] = Object.entries(layers).map(([name, animation]) => ({
    type: "frame",
    name,
    styles: { width: 20, height: 20 },
    animation,
  }));
  const [root] = doc.insertSpecs(
    [{ type: "frame", name: "Card", styles: { width: 200, height: 100, backgroundColor: "#fff" }, children }],
    { parentId: null, pageId },
  ) as [string];
  return root;
}

describe("animations in CSS code", () => {
  it("HTML carries a <style> with only the keyframes it plays, inline longhands for load", () => {
    const { doc, pageId } = fresh();
    doc.setKeyframes("glow", "from { background-color: #000 } to { background-color: #fff }");
    doc.setKeyframes("unused", "from { opacity: 0 }");
    const root = card(doc, pageId, {
      Fade: [presetAnimation("fade")],
      Glow: [{ name: "glow", duration: 1000 }],
    });
    const html = toHtml(doc, [root]);
    expect(html.startsWith("<style>\n")).toBe(true);
    const style = html.slice(0, html.indexOf("</style>"));
    expect(style).toContain(
      "@keyframes glow {\n  0% { background-color: #000; }\n  100% { background-color: #fff; }\n}",
    );
    expect(style).toContain("@keyframes fade {");
    expect(style).not.toContain("unused");
    expect(style).not.toContain("@keyframes spin");
    expect(html).toContain(
      'layer-name="Fade" style="width: 20px; height: 20px; animation-name: fade; animation-duration: 500ms;',
    );
    expect(html).not.toContain("<script>");
  });

  it("keyframes written straight into the doc are sanitized again on the way out", () => {
    const { doc, pageId } = fresh();
    // A client that skips setKeyframes (a hand-made Yjs update) can't get markup into the code.
    doc.keyframesMap.set("evil", { css: "from { color: red } </style><script>alert(1)</script>" });
    const root = card(doc, pageId, { Evil: [{ name: "evil", duration: 500 }] });
    const html = toHtml(doc, [root]);
    expect(html).not.toContain("alert");
    expect(html.match(/<\/style>/g)).toHaveLength(1);
  });

  it("hover plays from a :hover rule, in view from a class the snippet adds, the prototype on load", () => {
    const { doc, pageId } = fresh();
    const root = card(doc, pageId, {
      Hover: [presetAnimation("pulse", { trigger: "hover" })],
      View: [presetAnimation("slide-up", { trigger: "inView" })],
      Proto: [presetAnimation("fade", { trigger: "prototype" })],
    });
    const html = toHtml(doc, [root]);
    expect(html).toContain(
      ".anim-1:hover, .anim-1:focus-visible { animation: pulse 1600ms cubic-bezier(0.42, 0, 0.58, 1) 0ms infinite normal both; }",
    );
    expect(html).toContain(
      ".anim-2 { animation: slide-up 600ms cubic-bezier(0, 0, 0.58, 1) 0ms 1 normal both; animation-play-state: paused; }",
    );
    expect(html).toContain(".anim-2.in-view { animation: slide-up");
    expect(html).toContain("/* Animations set to play from the prototype play on load here. */");
    expect(html).toContain('<div class="anim-1" layer-name="Hover" style="width: 20px; height: 20px"></div>');
    expect(html).toContain(
      '<div data-animate-in-view class="anim-2" layer-name="View" style="width: 20px; height: 20px">',
    );
    expect(html).toContain('entry.target.classList.add("in-view")');
    expect(html).toMatch(/layer-name="Proto" style="[^"]*animation-name: fade/);
  });

  it("JSX with inline styles renders the stylesheet once from a constant", () => {
    const { doc, pageId } = fresh();
    const root = card(doc, pageId, {
      Spin: [presetAnimation("spin")],
      Hover: [presetAnimation("shake", { trigger: "hover" })],
    });
    const jsx = toJsx(doc, [root]);
    expect(jsx).toContain(
      "// Animations. Render <style>{animationStyles}</style> once on the page.\nconst animationStyles = `",
    );
    expect(jsx).toContain("\n  @keyframes spin {");
    expect(jsx).toContain('animationName: "spin"');
    expect(jsx).toContain('<div className="anim-1" style={{ width: "20px", height: "20px" }} />');
  });

  it("Tailwind gets animate-[...] classes and an animations.css block", () => {
    const { doc, pageId } = fresh();
    doc.setKeyframes("my_glow", "from { opacity: 0.2 }");
    const root = card(doc, pageId, {
      Fade: [presetAnimation("fade")],
      Two: [presetAnimation("spin"), { name: "my_glow", duration: 2000, delay: 100 }],
    });
    const jsx = toTailwindJsx(doc, [root]);
    expect(jsx.startsWith("/* ---- animations.css ----")).toBe(true);
    const css = jsx.slice(0, jsx.indexOf("*/"));
    expect(css).toContain("@keyframes fade {");
    expect(css).toContain("@keyframes my_glow {");
    expect(jsx).toContain(
      'className="w-[20px] h-[20px] animate-[fade_500ms_cubic-bezier(0,0,0.58,1)_0ms_1_normal_both]"',
    );
    // Underscores in a name stay underscores (Tailwind reads a bare one as a space).
    expect(jsx).toContain(
      "animate-[spin_1200ms_linear_0ms_infinite_normal_both,my\\_glow_2000ms_cubic-bezier(0,0,0.58,1)_100ms_1_normal_both]",
    );
    expect(jsx).not.toContain("animationName");
  });

  it("a page document puts the animations in its stylesheet and the snippet in a script", () => {
    const { doc, pageId } = fresh();
    const root = card(doc, pageId, { View: [presetAnimation("fade", { trigger: "inView" })] });
    const page = toHtmlDocument(doc, root);
    expect(page).toContain("/* Animations */");
    expect(page).toContain("@keyframes fade {");
    expect(page).toContain("[data-animate-in-view]");
    expect(page.indexOf("[data-animate-in-view]")).toBeGreaterThan(page.indexOf("</style>"));
  });

  it("an instance's own animations go in through its style prop, its main's in the component", () => {
    const { doc, pageId } = fresh();
    const [main] = doc.insertSpecs(
      [{ type: "frame", name: "Badge", styles: { width: 40, height: 20 }, animation: [presetAnimation("pulse")] }],
      { parentId: null, pageId },
    ) as [string];
    createComponent(doc, [main]);
    const frame = doc.insertSpecs([{ type: "frame", name: "Row", styles: { display: "flex" } }], {
      parentId: null,
      pageId,
    })[0] as string;
    const own = createInstance(doc, main, { parentId: frame });
    createInstance(doc, main, { parentId: frame });
    doc.setAnimation([own], [presetAnimation("shake")]);
    const code = componentCode(doc, [frame], "inline") ?? "";
    expect(code).toContain('animationName: "pulse"');
    expect(code).toContain('<Badge style={{ animationName: "shake"');
    expect(code).toContain("@keyframes shake {");
    expect(code).toContain("@keyframes pulse {");
  });
});

describe("animations as Motion", () => {
  it("translates presets and raw keyframes into motion elements", () => {
    const { doc, pageId } = fresh();
    doc.setKeyframes(
      "glow",
      "from { background-color: #000 } 50% { background-color: #f00 } to { background-color: #fff }",
    );
    const root = card(doc, pageId, {
      Fade: [presetAnimation("fade")],
      Slide: [presetAnimation("slide-up")],
      Spin: [presetAnimation("spin")],
      Flip: [presetAnimation("flip3d")],
      Glow: [{ name: "glow", duration: 1000, iterations: "infinite", direction: "alternate" }],
      Hover: [presetAnimation("pulse", { trigger: "hover" })],
      View: [presetAnimation("scale", { trigger: "inView" })],
    });
    const jsx = toJsx(doc, [root], { animation: "motion" });
    expect(jsx.startsWith('import { motion } from "motion/react";')).toBe(true);
    // Nothing plays through CSS, so there is no stylesheet.
    expect(jsx).not.toContain("animationStyles");
    expect(jsx).not.toContain("animationName");
    const lines = jsx.split("\n").filter((row) => row.includes("<motion.div"));
    expect(lines).toHaveLength(7);
    expect(lines[0]).toContain(
      "initial={{ opacity: 0 }} animate={{ opacity: [0, 1], transition: { duration: 0.5, ease: [0, 0, 0.58, 1] } }}",
    );
    expect(lines[1]).toContain("initial={{ opacity: 0, y: 24 }} animate={{ opacity: [0, 1], y: [24, 0],");
    expect(lines[2]).toContain(
      'animate={{ rotate: [0, 360], transition: { duration: 1.2, ease: "linear", repeat: Infinity } }}',
    );
    expect(lines[3]).toContain(
      "initial={{ rotateY: -180 }} animate={{ rotateY: [-180, 0], transition: { duration: 0.9,",
    );
    expect(lines[4]).toContain(
      'animate={{ backgroundColor: ["#000", "#f00", "#fff"], transition: { duration: 1, ease: [0, 0, 0.58, 1], repeat: Infinity, repeatType: "reverse" } }}',
    );
    expect(lines[5]).toContain("whileHover={{ scale: [1, 1.05, 1], transition: { duration: 1.6,");
    expect(lines[6]).toContain("whileInView={{ opacity: [0, 1], scale: [0.8, 1],");
    expect(lines[6]).toContain("viewport={{ once: false }}");
  });

  it("turns about the axis each step names (tilt3d)", () => {
    const { doc, pageId } = fresh();
    const root = card(doc, pageId, { Tilt: [presetAnimation("tilt3d")] });
    const jsx = toJsx(doc, [root], { animation: "motion" });
    expect(jsx).toContain("rotateX: [0, 12, 0, 0]");
    expect(jsx).toContain("rotateY: [0, 0, 12, 0]");
    expect(jsx).toContain("times: [0, 0.25, 0.75, 1]");
  });

  it("falls back to CSS for a layer Motion can't play, saying why", () => {
    const { doc, pageId } = fresh();
    doc.setKeyframes("tokened", "from { background-color: var(--color-accent) }");
    doc.setKeyframes("twist", "from { transform: skewX(10deg) }");
    const root = card(doc, pageId, {
      Stepped: [{ name: "fade", duration: 400, easing: "steps(4)" }],
      Token: [{ name: "tokened", duration: 400 }],
      Twist: [{ name: "twist", duration: 400 }],
      Fine: [presetAnimation("fade")],
    });
    const jsx = toJsx(doc, [root], { animation: "motion" });
    expect(jsx).toContain("<div /* Motion can't play this (Motion has no steps(4) easing), so it animates with CSS */");
    expect(jsx).toContain("(background-color uses a token (var()))");
    expect(jsx).toContain("(its keyframes use transform functions)");
    // The fallbacks' keyframes come along as CSS; the Motion layer's don't need to.
    expect(jsx).toContain("const animationStyles = `");
    expect(jsx).toContain("@keyframes twist {");
    expect(jsx).toContain("<motion.div initial={{ opacity: 0 }}");
    const tw = toTailwindJsx(doc, [root], { animation: "motion" });
    expect(tw).toContain("<motion.div initial={{ opacity: 0 }} animate={{ opacity: [0, 1]");
    expect(tw).toContain("animate-[fade_400ms_steps(4)_0ms_1_normal_both]");
  });

  it("HTML has no Motion, so it stays CSS", () => {
    const { doc, pageId } = fresh();
    const root = card(doc, pageId, { Fade: [presetAnimation("fade")] });
    expect(toHtml(doc, [root])).toContain("animation-name: fade");
  });
});
