import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { type AuditRule, auditPage } from "./audit";
import { composite, contrastNeeds, contrastRatio, isLargeText, luminance, parseCssColor } from "./contrast";
import { CanvasDoc } from "./doc";
import { setPageSeo, setSemantics } from "./semantics-ops";
import { jsonLdPreset } from "./seo";

describe("contrast maths", () => {
  it("parses the colour forms tokens use", () => {
    expect(parseCssColor("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseCssColor("#00000080")?.a).toBeCloseTo(0.5, 2);
    expect(parseCssColor("rgb(35 35 35 / 14%)")).toMatchObject({ r: 35, g: 35, b: 35, a: 0.14 });
    expect(parseCssColor("rgba(255, 0, 0, 0.5)")).toMatchObject({ r: 255, g: 0, b: 0, a: 0.5 });
    expect(parseCssColor("hsl(0 0% 100%)")).toMatchObject({ r: 255, g: 255, b: 255 });
    expect(parseCssColor("oklch(100% 0 0)")).toMatchObject({ r: 255, g: 255, b: 255 });
    expect(parseCssColor("color-mix(#000000 50%, #ffffff)")).toMatchObject({ r: 127.5, g: 127.5, b: 127.5 });
    expect(parseCssColor("transparent")?.a).toBe(0);
    expect(parseCssColor("linear-gradient(red, blue)")).toBeNull();
  });

  it("matches WCAG's luminance and ratios", () => {
    expect(luminance({ r: 0, g: 0, b: 0, a: 1 })).toBe(0);
    expect(luminance({ r: 255, g: 255, b: 255, a: 1 })).toBe(1);
    const black = { r: 0, g: 0, b: 0, a: 1 };
    const white = { r: 255, g: 255, b: 255, a: 1 };
    expect(contrastRatio(black, white)).toBeCloseTo(21, 5);
    expect(contrastRatio(white, white)).toBe(1);
    // #767676 on white is the classic 4.54:1, just passing AA.
    expect(contrastRatio(parseCssColor("#767676") as never, white)).toBeCloseTo(4.54, 2);
    // #777 just fails it.
    expect(contrastRatio(parseCssColor("#777777") as never, white)).toBeLessThan(4.5);
  });

  it("composites translucent colours over what is behind", () => {
    const half = composite({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255, a: 1 });
    expect(half).toMatchObject({ r: 127.5, g: 127.5, b: 127.5, a: 1 });
  });

  it("knows large text and what each level needs", () => {
    expect(isLargeText(24, 400)).toBe(true);
    expect(isLargeText(19, 700)).toBe(true);
    expect(isLargeText(19, 600)).toBe(false);
    expect(contrastNeeds(true)).toEqual({ aa: 3, aaa: 4.5 });
    expect(contrastNeeds(false)).toEqual({ aa: 4.5, aaa: 7 });
  });
});

/** A page that passes every rule; each test breaks one thing. */
function goodPage(width = 1440) {
  const doc = new CanvasDoc(new Y.Doc());
  const pageId = doc.ensurePage();
  doc.createTokens([
    { name: "color-ink", type: "color", light: "#111111", dark: "#F5F5F5" },
    { name: "color-paper", type: "color", light: "#FFFFFF", dark: "#0B0B0C" },
  ]);
  const board = doc.createArtboard(pageId, {
    name: "Home",
    styles: { width, height: 900, backgroundColor: "var(--color-paper)", color: "var(--color-ink)" },
  });
  doc.writeHtml(
    `<header style="display:flex"><nav style="display:flex"><a href="/pricing" style="padding:12px 16px">Pricing</a></nav></header>
     <main style="display:flex;flex-direction:column">
       <h1>Sites that ship on Friday</h1>
       <h2>What we do</h2>
       <img src="/a.png" alt="The team" style="width:300px;height:200px">
       <h3>Launch</h3>
       <button style="padding:12px 20px;width:120px;height:48px">Book a call</button>
     </main>`,
    { parentId: board },
  );
  setPageSeo(doc, board, {
    title: "Northwind, websites for founders in a hurry",
    description: "Northwind designs and builds marketing sites for early stage founders, from sketch to launch.",
    lang: "en",
    socialImage: { url: "https://n.studio/og.png", width: 1200, height: 630 },
  });
  return { doc, board };
}

const rules = (doc: CanvasDoc, board: string) =>
  auditPage(doc, board)
    .findings.filter((finding) => finding.severity !== "info")
    .map((finding) => finding.rule);

const find = (doc: CanvasDoc, board: string, name: string) =>
  doc.subtreeIds(board).find((id) => doc.node(id)?.name === name) as string;

describe("the audit", () => {
  it("passes a good page", () => {
    const { doc, board } = goodPage();
    const result = auditPage(doc, board);
    expect(result.findings.filter((finding) => finding.severity !== "info")).toEqual([]);
    expect(result.passed).toContain("contrast");
    expect(result.skipped).toEqual(["tap-target"]);
  });

  const broken: [AuditRule, (doc: CanvasDoc, board: string) => void][] = [
    ["h1-missing", (doc, board) => setSemantics(doc, [find(doc, board, "Sites that ship on Friday")], { tag: "p" })],
    ["h1-multiple", (doc, board) => doc.writeHtml("<h1>A second title</h1>", { parentId: board })],
    ["heading-skip", (doc, board) => setSemantics(doc, [find(doc, board, "Launch")], { tag: "h4" })],
    ["img-alt", (doc, board) => setSemantics(doc, [find(doc, board, "The team")], { alt: null })],
    ["link-empty", (doc, board) => doc.setText(find(doc, board, "Pricing"), " ")],
    ["button-empty", (doc, board) => doc.setText(find(doc, board, "Book a call"), "")],
    ["link-text", (doc, board) => doc.setText(find(doc, board, "Pricing"), "Click here")],
    ["link-href", (doc, board) => setSemantics(doc, [find(doc, board, "Pricing")], { href: null })],
    ["title-missing", (doc, board) => setPageSeo(doc, board, { title: null })],
    ["title-length", (doc, board) => setPageSeo(doc, board, { title: "Home" })],
    ["description-missing", (doc, board) => setPageSeo(doc, board, { description: null })],
    ["description-length", (doc, board) => setPageSeo(doc, board, { description: "Too short." })],
    ["social-image", (doc, board) => setPageSeo(doc, board, { socialImage: null })],
    ["lang-missing", (doc, board) => setPageSeo(doc, board, { lang: null })],
    [
      "json-ld-sample",
      (doc, board) =>
        setPageSeo(doc, board, {
          jsonLd: [
            {
              preset: "Organization",
              json: JSON.stringify(
                jsonLdPreset("Organization", { name: "Home", url: "", description: "", image: "", siteName: "" }),
              ),
            },
          ],
        }),
    ],
    ["contrast", (doc, board) => doc.updateStyles(find(doc, board, "What we do"), { color: "#AAAAAA" })],
  ];

  for (const [rule, breakIt] of broken) {
    it(`finds ${rule}, and points at the layer`, () => {
      const { doc, board } = goodPage();
      breakIt(doc, board);
      const result = auditPage(doc, board);
      const found = result.findings.filter((finding) => finding.rule === rule && finding.severity !== "info");
      expect(found.length).toBeGreaterThan(0);
      expect(rules(doc, board).every((r) => r === rule)).toBe(true);
      for (const finding of found) expect(doc.node(finding.nodeId)).not.toBeNull();
      expect(result.passed).not.toContain(rule);
    });
  }

  it("says which layer and which theme fails contrast, resolving tokens per theme", () => {
    const { doc, board } = goodPage();
    // Fine in light (#111 on white), invisible in dark (#111 on near black).
    doc.updateStyles(find(doc, board, "What we do"), { color: "#111111" });
    const contrast = auditPage(doc, board).findings.filter((finding) => finding.rule === "contrast");
    expect(contrast).toHaveLength(1);
    expect(contrast[0]).toMatchObject({ mode: "dark", severity: "error", nodeName: "What we do", needs: 4.5 });
  });

  it("notes AA passes that miss AAA, and skips text over images", () => {
    const { doc, board } = goodPage();
    doc.updateStyles(find(doc, board, "Launch"), { color: "#767676", fontSize: "16px" });
    const launch = auditPage(doc, board).findings.filter((finding) => finding.nodeName === "Launch");
    // 4.54:1 on white passes AA, not AAA; on the dark page it fails AA.
    expect(launch.find((finding) => finding.mode === "light")).toMatchObject({ rule: "contrast", severity: "info" });
    expect(launch.find((finding) => finding.mode === "dark")).toMatchObject({ rule: "contrast", severity: "error" });
    doc.updateStyles(board, { backgroundImage: 'url("/bg.png")' });
    expect(auditPage(doc, board).findings.some((finding) => finding.rule === "contrast")).toBe(false);
  });

  it("checks tap targets on phone sized pages", () => {
    const { doc, board } = goodPage(390);
    doc.updateStyles(find(doc, board, "Book a call"), { width: 80, height: 20 });
    const taps = auditPage(doc, board).findings.filter((finding) => finding.rule === "tap-target");
    expect(taps).toHaveLength(1);
    expect(taps[0]).toMatchObject({ severity: "warning", nodeName: "Book a call" });
    // A measured size wins over styles.
    const measured = auditPage(doc, board, {
      measure: (id) => (id === board ? { width: 390, height: 900 } : { width: 48, height: 48 }),
    });
    expect(measured.findings.filter((finding) => finding.rule === "tap-target")).toEqual([]);
  });

  it("ignores hidden layers and accepts decorative images and labelled links", () => {
    const { doc, board } = goodPage();
    const image = find(doc, board, "The team");
    setSemantics(doc, [image], { alt: null, decorative: true });
    const link = find(doc, board, "Pricing");
    doc.setText(link, "More");
    setSemantics(doc, [link], { ariaLabel: "See our pricing" });
    doc.setHidden([find(doc, board, "Launch")], true);
    doc.writeHtml("<h1>Hidden second h1</h1>", { parentId: board });
    doc.setHidden([find(doc, board, "Hidden second h1")], true);
    expect(rules(doc, board)).toEqual([]);
  });
});
