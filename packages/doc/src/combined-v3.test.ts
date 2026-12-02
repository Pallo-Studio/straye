import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { breakpointFrames, createBreakpoint, setBreakpointOverrides } from "./breakpoints";
import { CanvasDoc } from "./doc";
import { toJsx } from "./export";
import { iconSpec } from "./icon";
import { setInteractions } from "./prototype";
import { renderDocumentHtml } from "./render";
import { responsiveCode } from "./responsive-code";
import { docFromSnapshot, restoreSnapshot, toSnapshot } from "./snapshot";
import { toTailwindJsx } from "./tailwind";
import { normalizeVideoFill } from "./video";

// Prototyping, responsive breakpoints and grid, and video fills with library icons were built on their own
// branches; these cover what only breaks when they meet.

const CLIP = normalizeVideoFill({
  src: "/api/assets/assets/file1/0123456789abcdef01234567.mp4",
  poster: "/api/assets/assets/file1/89abcdef0123456789abcdef.webp",
  name: "hero.mp4",
  duration: 6,
});

/** A landing page with a video hero, a grid of cards, an icon link to an About page, and a tablet and a phone. */
function site() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  const pageId = doc.ensurePage();
  const about = doc.createArtboard(pageId, { name: "About", styles: { left: 3000, top: 0, width: 1440, height: 900 } });
  const base = doc.createArtboard(pageId, {
    name: "Landing",
    styles: { left: 0, top: 0, width: 1440, height: "fit-content", display: "flex", flexDirection: "column" },
  });
  const [hero, cards] = doc.writeHtml(
    `<div layer-name="Hero" style="height: 480px"></div>
     <div layer-name="Cards" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px">
       <div layer-name="Card" style="grid-column: span 2; height: 200px; background-color: #EEEEEE"></div>
     </div>`,
    { parentId: base },
  ) as [string, string];
  doc.setVideo([hero], CLIP);
  const icon = doc.createNode(
    iconSpec({ set: "lucide", name: "arrow-right", component: "ArrowRight", body: '<path d="M5 12h14"/>' }),
    { parentId: hero },
  );
  setInteractions(doc, icon, [{ trigger: { type: "click" }, actions: [{ type: "navigate", destinationId: about }] }]);
  setInteractions(doc, base, [
    { trigger: { type: "afterDelay", delay: 3000 }, actions: [{ type: "navigate", destinationId: about }] },
  ]);
  const tablet = createBreakpoint(doc, base, { width: 768 });
  const phone = createBreakpoint(doc, base, { width: 390 });
  setBreakpointOverrides(doc, phone, [{ layer: cards, styles: { gridTemplateColumns: "minmax(0, 1fr)" } }]);
  return { doc, pageId, base, tablet, phone, hero, cards, icon, about };
}

describe("breakpoints with prototypes and video", () => {
  it("draw the base's video and interactions in every breakpoint", () => {
    const { doc, base, phone, hero, icon } = site();
    expect(doc.requireNode(`${phone};${hero}`).video?.src).toBe(CLIP.src);
    expect(doc.requireNode(`${phone};${icon}`).interactions?.[0]?.actions[0]?.type).toBe("navigate");
    // The page's own after delay plays at phone width too.
    expect(doc.requireNode(phone).interactions?.[0]?.trigger.type).toBe("afterDelay");
    doc.setVideo([base], CLIP);
    expect(doc.requireNode(phone).video?.src).toBe(CLIP.src);
  });

  it("keep breakpoints, their ranges and overrides, interactions, grid and video through a version and a restore", () => {
    const { doc, phone, cards, hero, icon } = site();
    const snapshot = JSON.parse(JSON.stringify(toSnapshot(doc)));
    const preview = new CanvasDoc(docFromSnapshot(snapshot));
    expect(preview.requireNode(phone).breakpoint?.baseId).toBe(doc.requireNode(phone).breakpoint?.baseId);
    expect(preview.requireNode(phone).breakpointFrom).toBe(0);
    expect(preview.requireNode(`${phone};${cards}`).styles.gridTemplateColumns).toBe("minmax(0, 1fr)");
    expect(preview.requireNode(`${phone};${hero}`).video?.src).toBe(CLIP.src);
    expect(preview.requireNode(icon).interactions).toEqual(doc.requireNode(icon).interactions);
    expect(toSnapshot(preview)).toEqual(snapshot);

    doc.deleteNodes([phone]);
    doc.setVideo([hero], null);
    setInteractions(doc, icon, []);
    restoreSnapshot(doc, snapshot);
    expect(toSnapshot(doc)).toEqual(snapshot);
    expect(doc.requireNode(`${phone};${cards}`).styles.gridTemplateColumns).toBe("minmax(0, 1fr)");
  });

  it("give a duplicated breakpoint a range of its own", () => {
    const { doc, base, tablet, phone } = site();
    const [copy] = doc.duplicateNodes([tablet]).ids as [string];
    const froms = breakpointFrames(doc, base).map((frame) => frame.from);
    expect(new Set(froms).size).toBe(froms.length);
    // The tablet starts at 768, its own width: the copy takes the nearest free width below.
    expect(doc.requireNode(copy).breakpointFrom).toBe(767);
    const [phoneCopy] = doc.duplicateNodes([phone]).ids as [string];
    // The phone starts at 0, so its copy starts at its own width.
    expect(doc.requireNode(phoneCopy).breakpointFrom).toBe(390);
  });
});

describe("responsive code with prototypes, grid, video and icons", () => {
  it("writes one React component holding all of them", () => {
    const { doc, base } = site();
    const react = responsiveCode(doc, [base], "react") as string;
    expect(react).toContain('import { ArrowRight } from "lucide-react";');
    // The icon stays its component, inside the link.
    expect(react).toContain(
      '<a href="/about" style={{ display: "contents" }}>\n            <ArrowRight size={24} className="landing-arrow-right" />\n          </a>',
    );
    expect(react).toContain("<video");
    expect(react).toContain("grid-template-columns: repeat(3, minmax(0, 1fr));");
    expect(react).toContain("grid-column: span 2;");
    expect(react).toMatch(
      /@media \(width < 768px\) \{\n {2}\.landing-cards \{\n {4}grid-template-columns: minmax\(0, 1fr\);/,
    );
    // The page's after delay needs app state: the code says it was left out.
    expect(react).toContain("Prototype interactions left out");
  });

  it("writes Tailwind with the same pieces", () => {
    const { doc, base } = site();
    const tailwind = responsiveCode(doc, [base], "tailwind") as string;
    expect(tailwind).toContain('import { ArrowRight } from "lucide-react";');
    expect(tailwind).toMatch(/<a href="\/about" style=\{\{ display: "contents" \}\}>\n\s*<ArrowRight size=\{24\}/);
    expect(tailwind).toMatch(/<video[^>]*\n[\s\S]*className=\{"absolute inset-0/);
    expect(tailwind).toContain("max-md:grid-cols-[minmax(0,1fr)]");
  });

  it("keeps a linked icon its component in plain copy too", () => {
    const { doc, hero } = site();
    const jsx = toJsx(doc, [hero]);
    expect(jsx).toContain('import { ArrowRight } from "lucide-react";');
    expect(jsx).toMatch(/<a href="\/about" style=\{\{ display: "contents" \}\}>\n\s*<ArrowRight size=\{24\}/);
    expect(toTailwindJsx(doc, [hero])).toMatch(
      /<a href="\/about" style=\{\{ display: "contents" \}\}>\n\s*<ArrowRight/,
    );
  });

  it("writes HTML with the video", () => {
    const { doc, base } = site();
    const html = responsiveCode(doc, [base], "html") as string;
    expect(html).toContain(`<video src="${CLIP.src}"`);
    expect(html).toContain("grid-column: span 2;");
  });
});

describe("the MCP render page", () => {
  it("draws every breakpoint with its grid and the video's poster", () => {
    const { doc, base, tablet, phone, hero } = site();
    const html = renderDocumentHtml(doc, [base, tablet, phone]);
    // The phone's layers are the base's, drawn under its id, with its grid override.
    expect(html).toContain(`data-node-id="${phone};${hero}"`);
    expect(html).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(html).toContain("grid-template-columns: repeat(3, minmax(0, 1fr))");
    expect(html).toContain("grid-column: span 2");
    expect(html.match(/data-video-layer/g)?.length).toBe(3);
    expect(html).toContain(CLIP.poster);
  });
});
