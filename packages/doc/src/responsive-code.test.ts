import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createBreakpoint } from "./breakpoints";
import { CanvasDoc } from "./doc";
import { responsiveCode, responsiveFrame, styleDiff, tailwindVariant } from "./responsive-code";

function landing() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: { test: true } });
  const pageId = doc.ensurePage();
  const base = doc.createArtboard(pageId, {
    name: "Landing",
    styles: { width: 1440, height: "fit-content", left: 0, top: 0, display: "flex", flexDirection: "column", gap: 32 },
  });
  const [title, badge, cards] = doc.writeHtml(
    `<div layer-name="Title" style="font-size: 72px">Quiet tools for loud ideas</div>
     <div layer-name="Badge" style="display: flex; padding: 8px">New</div>
     <div layer-name="Cards" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px">
       <div layer-name="Card" style="height: 200px; background-color: #EEEEEE"></div>
     </div>`,
    { parentId: base },
  ) as [string, string, string];
  const tablet = createBreakpoint(doc, base, { width: 768 });
  const phone = createBreakpoint(doc, base, { width: 390 });
  doc.updateStyles(`${tablet};${title}`, { fontSize: 48 });
  doc.updateStyles(`${phone};${title}`, { fontSize: 32 });
  doc.setText(`${phone};${title}`, "Loud ideas");
  doc.updateStyles(`${phone};${cards}`, { gridTemplateColumns: "minmax(0, 1fr)" });
  doc.setHidden([`${phone};${badge}`], true);
  return { doc, base, tablet, phone, title, cards };
}

describe("responsive code", () => {
  it("only applies to one frame of a design with breakpoints", () => {
    const { doc, base, phone, title } = landing();
    expect(responsiveFrame(doc, [base])).toBe(base);
    expect(responsiveFrame(doc, [phone])).toBe(phone);
    expect(responsiveFrame(doc, [title])).toBeNull();
    expect(responsiveCode(doc, [title], "html")).toBeNull();
  });

  it("diffs styles against the frame each one inherits from", () => {
    expect(styleDiff({ fontSize: "72px", color: "red" }, { fontSize: "48px", color: "red" })).toEqual({
      fontSize: "48px",
    });
    expect(styleDiff({ display: "none" }, {})).toEqual({ display: "block" });
    expect(styleDiff({ width: "200px" }, {})).toEqual({ width: "revert" });
  });

  it("writes CSS with max-width media queries that cascade like the canvas", () => {
    const { doc, base } = landing();
    const html = responsiveCode(doc, [base], "html") as string;
    expect(html).toMatch(
      /\.landing \{\n {2}display: flex;\n {2}flex-direction: column;\n {2}background-color: #FFFFFF;\n {2}height: fit-content;\n {2}gap: 32px;\n\}/,
    );
    // The page fills the screen rather than keeping the base's width.
    expect(html).not.toMatch(/\.landing \{[^}]*width: 1440px/);
    expect(html).toContain("@media (width < 1200px) {\n  .landing-title {\n    font-size: 48px;\n  }");
    expect(html).toContain(
      "@media (width < 768px) {\n  .landing-title {\n    font-size: 32px;\n    display: none;\n  }",
    );
    expect(html).toContain(".landing-cards {\n    grid-template-columns: minmax(0, 1fr);\n  }");
    expect(html).toContain(".landing-badge {\n    display: none;\n  }");
    // Each wording of the title is its own element, the phone's hidden until its query.
    // A text layer named Title is an h2 (semantics.ts), each wording one.
    expect(html).toContain('<h2 class="landing-title">Quiet tools for loud ideas</h2>');
    expect(html).toContain('<h2 class="landing-title-2">Loud ideas</h2>');
    expect(html).toMatch(/\.landing-title-2 \{[^}]*display: none;/);
    expect(html).toContain("  .landing-title-2 {\n    font-size: 32px;\n    display: block;\n  }");
    // Media rules come in cascade order: the tablet's before the phone's.
    expect(html.indexOf("(width < 1200px)")).toBeLessThan(html.indexOf("(width < 768px)"));
  });

  it("writes one React component with its stylesheet", () => {
    const { doc, phone } = landing();
    const react = responsiveCode(doc, [phone], "react") as string;
    expect(react).toContain("export default function Landing() {");
    expect(react).toContain("<style>{styles}</style>");
    expect(react).toContain('<div className="landing-cards">');
    expect(react).toContain("@media (width < 768px)");
  });

  it("writes Tailwind with responsive variants, and classes for whatever a breakpoint changes", () => {
    const { doc, base } = landing();
    const tailwind = responsiveCode(doc, [base], "tailwind") as string;
    expect(tailwind).toContain(
      'className="whitespace-pre-wrap text-[72px] max-[1200px]:text-[48px] max-md:text-[32px] max-md:hidden">Quiet tools for loud ideas',
    );
    expect(tailwind).toContain(
      'className="whitespace-pre-wrap text-[72px] hidden max-[1200px]:text-[48px] max-md:text-[32px] max-md:block">Loud ideas',
    );
    expect(tailwind).toContain('className="grid gap-6 grid-cols-3 max-md:grid-cols-[minmax(0,1fr)]"');
    expect(tailwind).toContain('className="p-2 flex max-md:hidden"');
  });

  it("names Tailwind's breakpoints where they match", () => {
    expect(tailwindVariant("(width < 768px)")).toBe("max-md");
    expect(tailwindVariant("(width < 1024px)")).toBe("max-lg");
    expect(tailwindVariant("(width < 1200px)")).toBe("max-[1200px]");
    expect(tailwindVariant("(width >= 1280px)")).toBe("xl");
    expect(tailwindVariant("(width >= 1600px)")).toBe("min-[1600px]");
  });
});
