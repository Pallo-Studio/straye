import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { auditPage } from "./audit";
import { CanvasDoc } from "./doc";
import { toHtml, toJsx } from "./export";
import { htmlToSpecs } from "./html";
import { renderDocumentHtml, renderNodeMarkup } from "./render";
import type { TextRun } from "./rich-text";
import { runsHtml } from "./rich-text-code";
import { toTailwindJsx } from "./tailwind";

function setup() {
  const doc = new CanvasDoc(new Y.Doc());
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId, { name: "Home" });
  const about = doc.createArtboard(pageId, { name: "About us" });
  return { doc, pageId, board, about };
}

const paragraph = (about: string): TextRun[] => [
  { text: "We build " },
  { text: "fast", styles: { fontWeight: "700" } },
  { text: " sites in " },
  { text: "your colours", styles: { color: "var(--color-accent)", fontStyle: "italic" } },
  { text: ". " },
  { text: "Meet the team", styles: { textDecorationLine: "underline" }, link: { nodeId: about } },
];

describe("parsing formatted HTML", () => {
  it("keeps an inline link inside a paragraph, underlined as a browser draws it", () => {
    const [spec] = htmlToSpecs('<p>Read <a href="/x">more</a></p>');
    expect(spec).toMatchObject({
      type: "text",
      text: "Read more",
      runs: [{ text: "Read " }, { text: "more", styles: { textDecorationLine: "underline" }, link: { href: "/x" } }],
      semantics: { tag: "p" },
    });
  });

  it("reads tags and inline styles as runs, and lifts what every word shares to the layer", () => {
    const [spec] = htmlToSpecs(
      '<p style="font-size: 18px"><b>All</b> <b>bold</b>, <span style="color: rgb(255, 0, 0); font-weight: 400; text-transform: none">red</span> and <em>slanted</em> <u>lines</u> <mark>here</mark></p>',
    );
    expect(spec?.styles).toEqual({ fontSize: "18px" });
    expect(spec?.runs).toEqual([
      { text: "All bold", styles: { fontWeight: "700" } },
      { text: ", " },
      { text: "red", styles: { color: "rgb(255, 0, 0)" } },
      { text: " and " },
      { text: "slanted", styles: { fontStyle: "italic" } },
      { text: " " },
      { text: "lines", styles: { textDecorationLine: "underline" } },
      { text: " " },
      { text: "here", styles: { backgroundColor: "yellow" } },
    ]);
    const [bold] = htmlToSpecs("<p><strong>Every word</strong> <b>bold</b></p>");
    expect(bold).toMatchObject({ text: "Every word bold", styles: { fontWeight: "700" } });
    expect(bold).not.toHaveProperty("runs");
  });

  it("lifts a line or a highlight only when the spaces between the words carry it too", () => {
    const [menu] = htmlToSpecs('<p><a href="/">Home</a> <a href="/about">About</a></p>');
    expect(menu?.styles?.textDecorationLine).toBeUndefined();
    expect(menu?.runs).toEqual([
      { text: "Home", styles: { textDecorationLine: "underline" }, link: { href: "/" } },
      { text: " " },
      { text: "About", styles: { textDecorationLine: "underline" }, link: { href: "/about" } },
    ]);
    const [marked] = htmlToSpecs("<p><mark>Two</mark> <mark>words</mark></p>");
    expect(marked?.styles?.backgroundColor).toBeUndefined();
    const [lined] = htmlToSpecs("<p><u>Every <b>word</b></u></p>");
    expect(lined?.styles?.textDecorationLine).toBe("underline");
  });

  it("keeps a span that undoes the paragraph's weight", () => {
    const [spec] = htmlToSpecs('<p style="font-weight: 700">Bold <span style="font-weight: normal">light</span></p>');
    expect(spec?.styles?.fontWeight).toBe("700");
    expect(spec?.runs?.[1]).toEqual({ text: "light", styles: { fontWeight: "400" } });
  });

  it("collapses whitespace across runs like a browser", () => {
    const [spec] = htmlToSpecs("<p>  One <b> two </b>  three<br>  four  </p>");
    expect(spec?.text).toBe("One two three\nfour");
  });
});

describe("the audit", () => {
  it("checks inline links' words and where they go, and contrast run by run", () => {
    const { doc, board, about } = setup();
    const id = doc.createNode(
      {
        type: "text",
        runs: [
          { text: "Our work. " },
          { text: "Read more", link: { href: "/work" } },
          { text: " or " },
          { text: "see the team", link: { nodeId: "gone" } },
          { text: ". Faint words", styles: { color: "#DDDDDD" } },
          { text: " and " },
          { text: "about us", link: { nodeId: about } },
        ],
      },
      { parentId: board },
    );
    const findings = auditPage(doc, board).findings.filter((finding) => finding.nodeId === id);
    expect(findings.map((finding) => finding.message)).toEqual(
      expect.arrayContaining([
        'Inline link text says "Read more"',
        'Inline link "see the team" goes nowhere',
        expect.stringMatching(/^Text contrast 1\.\d+:1 in light$/),
      ]),
    );
    const contrast = findings.find((finding) => finding.rule === "contrast");
    expect(contrast?.hint).toContain('("Faint words")');
    expect(findings.filter((finding) => finding.rule === "link-href")).toHaveLength(1);
  });
});

describe("formatted text in code", () => {
  it("writes spans and links in HTML that paste reads back the same", () => {
    const { doc, board, about } = setup();
    const id = doc.createNode({ type: "text", name: "Intro", runs: paragraph(about) }, { parentId: board });
    const html = toHtml(doc, [id]);
    expect(html).toContain('<span style="font-weight: 700">fast</span>');
    expect(html).toContain(
      '<a href="/about-us" data-link-node="' +
        about +
        '" style="text-decoration-line: underline; color: inherit">Meet the team</a>',
    );
    const [back] = htmlToSpecs(html);
    // The frame link comes back with its path too, for a paste into a file without that frame.
    const runs = structuredClone(doc.node(id)?.runs) as TextRun[];
    (runs[5] as TextRun).link = { href: "/about-us", nodeId: about };
    expect(back?.runs).toEqual(runs);
  });

  it("indents a list that starts deeper or skips a level as far as the canvas does", () => {
    const runs: TextRun[] = [
      { text: "Intro" },
      { text: "\n" },
      { text: "Sub point" },
      { text: "\n", block: { list: "bullet", indent: 1 } },
      { text: "Top" },
      { text: "\n", block: { list: "bullet" } },
      { text: "Deep" },
      { text: "", block: { list: "bullet", indent: 2 } },
    ];
    const html = runsHtml(runs, null);
    expect(html).toContain(
      '<ul style="margin: 0; padding-left: calc(1.5em * 2); list-style-type: circle"><li>Sub point</li></ul>',
    );
    expect(html).toContain(
      '<li>Top<ul style="margin: 0; padding-left: calc(1.5em * 2); list-style-type: square"><li>Deep</li></ul></li>',
    );
  });

  it("writes JSX with inline styles and with Tailwind classes", () => {
    const { doc, board, about } = setup();
    const id = doc.createNode({ type: "text", runs: paragraph(about) }, { parentId: board });
    const jsx = toJsx(doc, [id]);
    expect(jsx).toContain('{"We build "}<span style={{ fontWeight: "700" }}>fast</span>');
    expect(jsx).toContain('<a href="/about-us" style={{ textDecorationLine: "underline", color: "inherit" }}>');
    const tailwind = toTailwindJsx(doc, [id]);
    expect(tailwind).toContain('<span className="font-bold">fast</span>');
    expect(tailwind).toMatch(/<a href="\/about-us" className="[^"]*underline[^"]*">Meet the team<\/a>/);
  });

  it("never puts a link inside a link or a button", () => {
    const { doc, board } = setup();
    const id = doc.createNode(
      {
        type: "text",
        runs: [{ text: "Go " }, { text: "now", link: { href: "/now" } }],
        semantics: { tag: "a", href: "/go" },
      },
      { parentId: board },
    );
    const html = toHtml(doc, [id]);
    expect(html.match(/<a\b/g)).toHaveLength(1);
    expect(toJsx(doc, [id]).match(/<a\b/g)).toHaveLength(1);
    const button = doc.createNode(
      { type: "frame", name: "Buy button", children: [{ type: "text", runs: [{ text: "x", link: { href: "/y" } }] }] },
      { parentId: board },
    );
    expect(toHtml(doc, [button])).not.toContain("<a ");
  });

  it("draws runs as spans on the render page, their fonts loaded", () => {
    const { doc, board } = setup();
    const id = doc.createNode(
      { type: "text", runs: [{ text: "Hi " }, { text: "there", styles: { fontFamily: "Lora", fontWeight: "700" } }] },
      { parentId: board },
    );
    expect(renderNodeMarkup(doc, id)).toContain(
      '<span data-run style="font-family: Lora; font-weight: 700">there</span>',
    );
    expect(renderDocumentHtml(doc, [board])).toContain("family=Lora");
  });
});
