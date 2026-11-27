import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { auditPage } from "./audit";
import { createBreakpoint } from "./breakpoints";
import { createComponent, createInstance } from "./component-ops";
import { CanvasDoc } from "./doc";
import { toJsx } from "./export";
import { setInteractions } from "./prototype";
import { responsiveCode } from "./responsive-code";
import { setPageSeo, setSemantics } from "./semantics-ops";
import { toHtmlDocument, withFrameMetadata } from "./seo-code";
import { docFromSnapshot, restoreSnapshot, toSnapshot } from "./snapshot";
import { toTailwindJsx } from "./tailwind";

// SEO (semantic HTML and page heads) met prototyping and breakpoints only on feat/v3; these cover where they meet.

function fresh() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  const pageId = doc.ensurePage();
  const home = doc.createArtboard(pageId, {
    name: "Home",
    styles: { left: 0, top: 0, width: 1440, height: "fit-content", display: "flex", flexDirection: "column" },
  });
  const about = doc.createArtboard(pageId, { name: "About", styles: { left: 3000, top: 0, width: 1440, height: 900 } });
  return { doc, pageId, home, about };
}

const navigate = (destinationId: string) => [
  { trigger: { type: "click" }, actions: [{ type: "navigate", destinationId }] },
];

describe("links and HTML tags", () => {
  it("make an inferred element the link, keep a chosen button a button, and put links inside chosen headings", () => {
    const { doc, home, about } = fresh();
    const [plain, buy, chosen, heading] = doc.writeHtml(
      `<div layer-name="Card" style="padding: 8px">Card</div>
       <div layer-name="Buy button" style="padding: 8px">Buy</div>
       <div layer-name="Contact" style="padding: 8px">Contact</div>
       <div layer-name="Heading 2">Our work</div>`,
      { parentId: home },
    ) as [string, string, string, string];
    setSemantics(doc, [chosen], { tag: "button" });
    for (const id of [plain, buy, chosen, heading]) setInteractions(doc, id, navigate(about));
    const jsx = toJsx(doc, [home]);
    // Inferred tags (a div, a button from its name, a heading from its name) become the link.
    expect(jsx).toMatch(/<a href="\/about" style=\{\{ padding: "8px", whiteSpace: "pre-wrap" \}\}>Card<\/a>/);
    expect(jsx).toMatch(/<a href="\/about" style=\{\{ padding: "8px"[^}]*\}\}>Buy<\/a>/);
    expect(jsx).not.toMatch(/<a href="\/about" type="button"/);
    // A button chosen in the HTML section stays one and navigates on click.
    expect(jsx).toMatch(
      /<button onClick=\{\(\) => window\.location\.assign\("\/about"\)\} type="button"[^>]*>Contact<\/button>/,
    );
    expect(jsx).toMatch(/<a href="\/about"[^>]*>Our work<\/a>/);
    setSemantics(doc, [heading], { tag: "h2" });
    // A heading chosen in the HTML section holds the link.
    expect(toJsx(doc, [home])).toMatch(
      /<h2[^>]*><a href="\/about" style=\{\{ display: "contents" \}\}>Our work<\/a><\/h2>/,
    );
  });

  it("never put a link inside a link or a button, and keep a designer's own href", () => {
    const { doc, home, about } = fresh();
    const [card] = doc.writeHtml(
      `<div layer-name="Card" style="display: flex; padding: 8px"><div layer-name="More">More</div></div>`,
      { parentId: home },
    ) as [string];
    const more = doc.childIds(card)[0] as string;
    setSemantics(doc, [card], { tag: "a", href: "/work" });
    setInteractions(doc, card, navigate(about));
    setInteractions(doc, more, navigate(about));
    const jsx = toJsx(doc, [home]);
    expect(jsx).toMatch(/<a href="\/work"/);
    expect(jsx.match(/<a\b/g)?.length).toBe(1);
    expect(jsx).toMatch(/onClick=\{\(\) => window\.location\.assign\("\/about"\)\}[^>]*>More/);
  });

  it("link to a page's SEO slug, and a breakpoint's base page", () => {
    const { doc, home, about } = fresh();
    const [cta] = doc.writeHtml(`<div layer-name="Card">About us</div>`, { parentId: home }) as [string];
    setPageSeo(doc, about, { slug: "company" });
    const phone = createBreakpoint(doc, about, { width: 390 });
    setInteractions(doc, cta, navigate(phone));
    expect(toJsx(doc, [home])).toMatch(/<a href="\/company"/);
    expect(toTailwindJsx(doc, [home])).toMatch(/<a href="\/company"/);
  });
});

describe("page SEO with breakpoints", () => {
  it("lives on the base: a breakpoint shows it and writes to it", () => {
    const { doc, home } = fresh();
    const phone = createBreakpoint(doc, home, { width: 390 });
    setPageSeo(doc, phone, { title: "Northwind, websites for founders", description: "A studio." });
    expect(doc.rawNode(phone)?.seo).toBeUndefined();
    expect(doc.rawNode(home)?.seo?.title).toBe("Northwind, websites for founders");
    expect(doc.node(phone)?.seo?.title).toBe("Northwind, websites for founders");
    // A layer's tag set in a breakpoint is the base layer's: one element at every width.
    const [title] = doc.writeHtml(`<div layer-name="Title">Hi</div>`, { parentId: home }) as [string];
    setSemantics(doc, [`${phone};${title}`], { tag: "h1" });
    expect(doc.rawNode(title)?.semantics?.tag).toBe("h1");
    expect(doc.node(`${phone};${title}`)?.semantics?.tag).toBe("h1");
  });

  it("writes the head once in responsive code", () => {
    const { doc, home } = fresh();
    const [title] = doc.writeHtml(`<div layer-name="Title" style="font-size: 72px">Hi</div>`, { parentId: home }) as [
      string,
    ];
    const phone = createBreakpoint(doc, home, { width: 390 });
    setPageSeo(doc, home, { title: "Northwind, websites for founders", description: "A studio for founders." });
    setSemantics(doc, [`${phone};${title}`], { tag: "h1" });
    doc.updateStyles(`${phone};${title}`, { fontSize: 40 });
    const react = withFrameMetadata(doc, phone, responsiveCode(doc, [phone], "react") as string, "next");
    expect(react.match(/export const metadata/g)?.length).toBe(1);
    expect(react.match(/export default/g)?.length).toBe(1);
    expect(react).toContain("function Home() {");
    expect(react).toContain("<Home />");
    expect(react).toContain('title: "Northwind, websites for founders"');
    const html = toHtmlDocument(doc, phone);
    expect(html.match(/<title>/g)?.length).toBe(1);
    expect(html).toContain("<title>Northwind, websites for founders</title>");
    // The breakpoints' media queries go in the head's stylesheet, the markup in the body.
    expect(html).toMatch(/<style>[\s\S]*@media \(width < 1200px\)[\s\S]*<\/style>[\s\S]*<body>/);
    expect(html).toContain('<h1 class="home-title">Hi</h1>');
    // It has a phone layout, so nothing scales.
    expect(html).not.toContain("zoom:");
  });

  it("scales a copied page without a phone layout to a narrower screen, as a published site does", () => {
    const { doc, home } = fresh();
    const html = toHtmlDocument(doc, home);
    expect(html).toMatch(/<style>[\s\S]*body \{ zoom: min\(1, tan\(atan2\(100cqw, 1440px\)\)\); \}[\s\S]*<\/style>/);
  });

  it("checks tap targets on the phone breakpoint, whichever frame is audited", () => {
    const { doc, home, about } = fresh();
    const [dot] = doc.writeHtml(`<div layer-name="Dot" style="width: 16px; height: 16px"></div>`, {
      parentId: home,
    }) as [string];
    setInteractions(doc, dot, navigate(about));
    expect(auditPage(doc, home).skipped).toContain("tap-target");
    const phone = createBreakpoint(doc, home, { width: 390 });
    const findings = auditPage(doc, home).findings.filter((finding) => finding.rule === "tap-target");
    expect(findings.map((finding) => finding.nodeId)).toEqual([`${phone};${dot}`]);
  });
});

describe("snapshots", () => {
  it("keep tags, an instance's tag override and page SEO through a version and a restore", () => {
    const { doc, pageId, home } = fresh();
    const [title] = doc.writeHtml(`<div layer-name="Title">Hi</div>`, { parentId: home }) as [string];
    setSemantics(doc, [title], { tag: "h1" });
    setPageSeo(doc, home, { title: "Home page", slug: "" });
    const card = doc.createArtboard(pageId, { name: "Card", styles: { left: 0, top: 2000, width: 300, height: 200 } });
    const [label] = doc.writeHtml(`<div layer-name="Label">Go</div>`, { parentId: card }) as [string];
    createComponent(doc, [card]);
    const instance = createInstance(doc, card, { parentId: null, pageId });
    setSemantics(doc, [`${instance};${label}`], { tag: "h3" });
    const snapshot = JSON.parse(JSON.stringify(toSnapshot(doc)));
    const copy = new CanvasDoc(docFromSnapshot(snapshot));
    expect(copy.node(title)?.semantics?.tag).toBe("h1");
    expect(copy.node(home)?.seo?.title).toBe("Home page");
    expect(copy.node(`${instance};${label}`)?.semantics?.tag).toBe("h3");
    setSemantics(doc, [title], { tag: null });
    setPageSeo(doc, home, null);
    restoreSnapshot(doc, snapshot);
    expect(toSnapshot(doc)).toEqual(snapshot);
  });
});
