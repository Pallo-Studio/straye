import { CanvasDoc, presetAnimation } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { jsxFor } from "./jsx";

// get_jsx's animationOutput: CSS keyframes by default, Motion elements when asked.
describe("get_jsx animations", () => {
  const doc = new CanvasDoc(new Y.Doc());
  const pageId = doc.ensurePage();
  const [id] = doc.insertSpecs(
    [{ type: "frame", name: "Card", styles: { width: 100, height: 100 }, animation: [presetAnimation("fade")] }],
    { parentId: null, pageId },
  ) as [string];

  it("writes CSS with the keyframes it plays", () => {
    const inline = jsxFor(doc, id, "inline-styles");
    expect(inline).toContain("const animationStyles = `");
    expect(inline).toContain("@keyframes fade {");
    expect(inline).toContain("animationName: 'fade'");
    const tailwind = jsxFor(doc, id, "tailwind");
    expect(tailwind).toContain("/* ---- animations.css ----");
    expect(tailwind).toContain("animate-[fade_500ms_cubic-bezier(0,0,0.58,1)_0ms_1_normal_both]");
  });

  it("writes motion elements for motion", () => {
    for (const format of ["inline-styles", "tailwind"] as const) {
      const out = jsxFor(doc, id, format, "motion");
      expect(out.startsWith('import { motion } from "motion/react";')).toBe(true);
      expect(out).toContain("<motion.div initial={{ opacity: 0 }} animate={{ opacity: [0, 1]");
      expect(out).not.toContain("@keyframes");
    }
  });
});
