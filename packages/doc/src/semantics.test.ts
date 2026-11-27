import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { componentCode } from "./component-code";
import { addVariant, combineAsVariants, createComponent, createInstance, resetOverrides } from "./component-ops";
import { CanvasDoc } from "./doc";
import { toHtml, toJsx } from "./export";
import { htmlToSpecs } from "./html";
import { codeTag, inferTag, normalizeSemantics } from "./semantics";
import { setSemantics } from "./semantics-ops";
import { docFromSnapshot, toSnapshot } from "./snapshot";
import { toTailwindJsx } from "./tailwind";
import type { NodeData } from "./types";

function setup() {
  const doc = new CanvasDoc(new Y.Doc());
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId, { name: "Home", styles: { width: 1440, height: 900 } });
  return { doc, pageId, board };
}

const node = (partial: Partial<NodeData>): NodeData => ({
  id: "n",
  type: "frame",
  parentId: "p",
  pageId: "page",
  index: "a0",
  name: "Frame",
  styles: {},
  locked: false,
  hidden: false,
  ...partial,
});

const context = { parentTag: "div", hasChildren: true, inInteractive: false };

describe("parsing tags from HTML", () => {
  it("keeps headings, paragraphs, landmarks and lists instead of collapsing them to div", () => {
    const [page] = htmlToSpecs(`<main>
      <header style="display:flex"><nav style="display:flex"><a href="/">Home</a><a href="/about" target="_blank">About</a></nav></header>
      <section><h1>Title</h1><h2>Sub</h2><p>Copy</p></section>
      <ul><li>One</li><li><a href="/two">Two</a></li></ul>
      <footer><small>Fine print</small></footer>
    </main>`);
    expect(page?.semantics).toEqual({ tag: "main" });
    const [header, section, list, footer] = page?.children ?? [];
    expect(header?.semantics).toEqual({ tag: "header" });
    const nav = header?.children?.[0];
    expect(nav?.semantics).toEqual({ tag: "nav" });
    expect(nav?.children?.map((child) => child.semantics)).toEqual([
      { tag: "a", href: "/" },
      { tag: "a", href: "/about", target: "_blank" },
    ]);
    expect(section?.children?.map((child) => child.semantics?.tag)).toEqual(["h1", "h2", "p"]);
    expect(list?.semantics).toEqual({ tag: "ul" });
    const [one, two] = list?.children ?? [];
    expect(one).toMatchObject({ type: "text", text: "One", semantics: { tag: "li" } });
    // A list item holding only a link keeps the link: the item, with the link inside.
    expect(two).toMatchObject({ type: "frame", semantics: { tag: "li" } });
    expect(two?.children?.[0]).toMatchObject({ type: "text", text: "Two", semantics: { tag: "a", href: "/two" } });
    expect(footer?.semantics).toEqual({ tag: "footer" });
  });

  it("reads image alt, decorative, loading and size hints", () => {
    const [photo, spacer, svg] = htmlToSpecs(
      `<img src="/a.png" alt="Team at work" loading="lazy" width="2400" height="1600" style="width:300px">` +
        `<img src="/b.png" alt="">` +
        `<svg aria-hidden="true" viewBox="0 0 1 1"></svg>`,
    );
    expect(photo).toMatchObject({
      type: "frame",
      styles: { width: "300px", backgroundImage: 'url("/a.png")' },
      semantics: { tag: "img", alt: "Team at work", loading: "lazy", width: 2400, height: 1600 },
    });
    expect(spacer?.semantics).toEqual({ tag: "img", decorative: true });
    expect(svg?.semantics).toEqual({ decorative: true });
  });

  it("reads aria-label, role, lang and datetime, and leaves bad values behind", () => {
    const [button, time] = htmlToSpecs(
      `<button aria-label="Close dialog" role="button" lang="en-GB">X</button><time datetime="2026-10-01">Today</time>`,
    );
    expect(button?.semantics).toEqual({ tag: "button", ariaLabel: "Close dialog", role: "button", lang: "en-GB" });
    expect(time?.semantics).toEqual({ tag: "time", dateTime: "2026-10-01" });
    const [link] = htmlToSpecs(`<a href="javascript:alert(1)" lang="not a lang">Bad</a>`);
    expect(link?.semantics).toEqual({ tag: "a" });
  });

  it("stores nothing for plain divs", () => {
    const [box] = htmlToSpecs(`<div style="display:flex"><div>Hi</div></div>`);
    expect(box?.semantics).toBeUndefined();
    expect(box?.children?.[0]?.semantics).toBeUndefined();
  });
});

describe("smart defaults", () => {
  it("suggests headings from text layer names", () => {
    const text = (name: string) => inferTag(node({ type: "text", name }), context);
    expect(text("Heading 1")).toBe("h1");
    expect(text("H2")).toBe("h2");
    expect(text("heading-3")).toBe("h3");
    expect(text("Hero title")).toBe("h1");
    expect(text("Title")).toBe("h2");
    expect(text("Card title")).toBe("h3");
    expect(text("Description")).toBe("p");
    expect(text("Label")).toBeNull();
  });

  it("suggests landmarks, lists, links and buttons from frame names", () => {
    const frame = (name: string, parentTag = "div") => inferTag(node({ name }), { ...context, parentTag });
    expect(frame("Nav")).toBe("nav");
    expect(frame("Navigation")).toBe("nav");
    expect(frame("Header")).toBe("header");
    expect(frame("Site footer")).toBe("footer");
    expect(frame("Main")).toBe("main");
    expect(frame("Pricing section")).toBe("section");
    expect(frame("Feature list")).toBe("ul");
    expect(frame("Anything", "ul")).toBe("li");
    expect(frame("Sign up button")).toBe("button");
    expect(frame("Pricing link")).toBe("a");
    expect(frame("Card")).toBeNull();
    // Interactive elements can't nest.
    expect(inferTag(node({ name: "Pricing link" }), { ...context, inInteractive: true })).toBeNull();
  });

  it("makes an image fill with no children an img", () => {
    const image = node({ styles: { backgroundImage: 'url("/a.png")', backgroundSize: "cover" } });
    expect(inferTag(image, { ...context, hasChildren: false })).toBe("img");
    expect(inferTag(image, context)).toBeNull();
    const gradient = node({ styles: { backgroundImage: "linear-gradient(red, blue)" } });
    expect(inferTag(gradient, { ...context, hasChildren: false })).toBeNull();
  });

  it("never gives the page frame or an SVG a tag", () => {
    expect(inferTag(node({ name: "Header", parentId: null }), context)).toBeNull();
    expect(inferTag(node({ name: "Link", type: "svg" }), context)).toBeNull();
  });
});

describe("validation", () => {
  it("normalizes and refuses", () => {
    expect(normalizeSemantics({ tag: "H1", href: " /x ", width: "120" })).toEqual({
      tag: "h1",
      href: "/x",
      width: 120,
    });
    expect(() => normalizeSemantics({ tag: "table" })).toThrow(/Unknown tag/);
    expect(() => normalizeSemantics({ href: "javascript:void(0)" })).toThrow(/javascript/);
    expect(() => normalizeSemantics({ href: "\u0001javascript:void(0)" })).toThrow(/javascript/);
    expect(() => normalizeSemantics({ loading: "soon" })).toThrow(/lazy/);
    expect(() => normalizeSemantics({ lang: "english language" })).toThrow(/language tag/);
    expect(() => normalizeSemantics({ colour: "red" })).toThrow(/Unknown semantics field/);
  });

  it("refuses tags a layer can't take", () => {
    const { doc, board } = setup();
    const [text, svg] = doc.writeHtml(`<p>Hi</p><svg viewBox="0 0 1 1"></svg>`, { parentId: board }) as [
      string,
      string,
    ];
    expect(() => setSemantics(doc, [text], { tag: "img" })).toThrow(/can't be <img>/);
    expect(() => setSemantics(doc, [svg], { tag: "nav" })).toThrow(/SVG/);
    setSemantics(doc, [svg], { ariaLabel: "Logo" });
    expect(doc.node(svg)?.semantics).toEqual({ ariaLabel: "Logo" });
  });
});

describe("emitting tags", () => {
  const page = `<div layer-name="Header" style="display:flex"><div layer-name="Nav" style="display:flex"><div layer-name="Pricing link" style="color:#111">Pricing</div></div></div>
    <div layer-name="Heading 1" style="font-size:40px">Sites that ship</div>
    <img layer-name="Hero photo" src="/api/assets/hero.png" alt="A studio" loading="eager" width="2400" height="1600" style="width:400px;height:200px">
    <div layer-name="Get started button" style="display:flex;padding:12px"><div>Get started</div></div>`;

  it("writes tags and attributes in HTML, and paste reads them back", () => {
    const { doc, board } = setup();
    const ids = doc.writeHtml(page, { parentId: board });
    const link = doc.childIds(doc.childIds(ids[0] as string)[0] as string)[0] as string;
    setSemantics(doc, [link], { href: "/pricing" });
    const html = toHtml(doc, [board]);
    expect(html).toContain('<header layer-name="Header"');
    expect(html).toContain('<nav layer-name="Nav"');
    expect(html).toContain('<a href="/pricing" layer-name="Pricing link"');
    expect(html).toContain('<h1 layer-name="Heading 1"');
    expect(html).toContain(
      '<img src="/api/assets/hero.png" alt="A studio" width="2400" height="1600" loading="eager" layer-name="Hero photo" style="width: 400px; height: 200px; object-fit: cover">',
    );
    // A div inside a button is a span (buttons hold phrasing content), keeping its block layout.
    expect(html).toContain('<button type="button" layer-name="Get started button"');
    expect(html).toContain('<span layer-name="Get started" style="white-space: pre-wrap; display: block">');
    expect(html).toContain("display: block");
    const [again] = htmlToSpecs(html);
    expect(again?.children?.[2]).toMatchObject({
      type: "frame",
      styles: { backgroundImage: 'url("/api/assets/hero.png")' },
      semantics: { tag: "img", alt: "A studio", width: 2400, height: 1600, loading: "eager" },
    });
    expect(again?.children?.[0]?.children?.[0]?.children?.[0]?.semantics).toEqual({ tag: "a", href: "/pricing" });
  });

  it("writes a paragraph or a heading inside a button as a span, and keeps a heading inside a link", () => {
    const { doc, board } = setup();
    doc.writeHtml(
      `<div layer-name="Send button" style="display:flex"><p>Send message</p></div>
      <div layer-name="Card link" style="display:flex"><h3 layer-name="Card title">Northwind</h3></div>`,
      { parentId: board },
    );
    const card = doc.childIds(board)[1] as string;
    setSemantics(doc, [card], { tag: "a", href: "/work" });
    const html = toHtml(doc, [board]);
    expect(html).toContain('<button type="button" layer-name="Send button"');
    expect(html).toMatch(/<button [^>]*>\s*<span [^>]*display: block[^>]*>Send message<\/span>/);
    expect(html).not.toMatch(/<p[ >]/);
    expect(html).toMatch(/<a href="\/work" [^>]*>\s*<h3 layer-name="Card title"/);
  });

  it("writes them in inline JSX and Tailwind", () => {
    const { doc, board } = setup();
    doc.writeHtml(page, { parentId: board });
    for (const jsx of [toJsx(doc, [board]), toTailwindJsx(doc, [board])]) {
      expect(jsx).toMatch(/<header[ >]/);
      expect(jsx).toMatch(/<\/header>/);
      expect(jsx).toMatch(/<h1[ >]/);
      expect(jsx).toContain(
        '<img src="/api/assets/hero.png" alt="A studio" width={2400} height={1600} loading="eager"',
      );
      expect(jsx).not.toContain("backgroundImage");
      expect(jsx).toContain('<button type="button"');
    }
    expect(toTailwindJsx(doc, [board])).toContain("object-cover");
  });

  it("gives SVGs accessibility attributes only", () => {
    const { doc, board } = setup();
    const [logo, icon] = doc.writeHtml(`<svg viewBox="0 0 1 1"></svg><svg viewBox="0 0 1 1"></svg>`, {
      parentId: board,
    }) as [string, string];
    setSemantics(doc, [logo], { ariaLabel: "Northwind" });
    setSemantics(doc, [icon], { decorative: true });
    const html = toHtml(doc, [logo, icon]);
    expect(html).toContain('<svg role="img" aria-label="Northwind"');
    expect(html).toContain('<svg aria-hidden="true"');
    expect(toJsx(doc, [logo])).toContain('<svg role="img" aria-label="Northwind"');
  });

  it("keeps a stored img with children a div that says it is an image", () => {
    const { doc, board } = setup();
    const [frame] = doc.writeHtml(`<div style="background-image:url(/a.png)"><p>Caption</p></div>`, {
      parentId: board,
    }) as [string];
    setSemantics(doc, [frame], { tag: "img", alt: "Map" });
    expect(toHtml(doc, [frame])).toMatch(/^<div role="img" aria-label="Map"/);
    expect(codeTag(doc, frame)).toBe("div");
  });
});

describe("copies, snapshots and components", () => {
  it("survives duplicate, copy specs and snapshots", () => {
    const { doc, board } = setup();
    const [title] = doc.writeHtml(`<h2>Pricing</h2>`, { parentId: board }) as [string];
    doc.transact(() => doc.ynode(board).set("seo", { title: "Home page" }));
    const { ids } = doc.duplicateNodes([board]);
    const copy = ids[0] as string;
    expect(doc.node(copy)?.seo).toEqual({ title: "Home page" });
    expect(doc.node(doc.childIds(copy)[0] as string)?.semantics).toEqual({ tag: "h2" });
    expect(doc.toSpec(title).semantics).toEqual({ tag: "h2" });
    const restored = new CanvasDoc(docFromSnapshot(toSnapshot(doc)));
    expect(restored.node(title)?.semantics).toEqual({ tag: "h2" });
    expect(restored.node(board)?.seo).toEqual({ title: "Home page" });
  });

  it("gives instances their main's tags, overridable per instance, and resets them", () => {
    const { doc, board } = setup();
    const [card] = doc.writeHtml(
      `<div layer-name="Card" style="display:flex"><h3 layer-name="Card title">Basic</h3><a layer-name="More" href="/basic">More</a></div>`,
      { parentId: board },
    ) as [string];
    const main = createComponent(doc, [card]);
    const [titleId, moreId] = doc.childIds(main) as [string, string];
    const instance = createInstance(doc, main, { parentId: board });
    const title = `${instance};${titleId}`;
    const more = `${instance};${moreId}`;
    expect(doc.node(title)?.semantics).toEqual({ tag: "h3" });
    setSemantics(doc, [title], { tag: "h2" });
    setSemantics(doc, [more], { href: "/pro", ariaLabel: "More about Pro" });
    expect(doc.node(title)?.semantics).toEqual({ tag: "h2" });
    expect(doc.node(more)?.semantics).toEqual({ tag: "a", href: "/pro", ariaLabel: "More about Pro" });
    // The main is untouched.
    expect(doc.node(titleId)?.semantics).toEqual({ tag: "h3" });
    expect(toHtml(doc, [instance])).toContain("<h2");
    // Component code: the main writes its own tags, the instance passes its overrides as props.
    const code = componentCode(doc, [instance], "inline") as string;
    expect(code).toContain('cardTitleAs: CardTitleAs = "h3"');
    expect(code).toContain("<CardTitleAs");
    expect(code).toContain("href={moreHref}");
    expect(code).toMatch(/cardTitleAs="h2"/);
    expect(code).toMatch(/moreHref="\/pro"/);
    resetOverrides(doc, title, "semantics.tag");
    // An image's alt as a prop keeps the self-closing tag tidy.
    const [cover] = doc.writeHtml(
      `<div layer-name="Cover" style="width:100px;height:60px;background-image:url(/a.png);background-size:cover"></div>`,
      { parentId: main },
    ) as [string];
    setSemantics(doc, [`${instance};${cover}`], { alt: "A road" });
    const withCover = componentCode(doc, [instance], "inline") as string;
    expect(withCover).toMatch(/\}\} alt=\{coverAlt\} \/>/);
    expect(doc.node(title)?.semantics).toEqual({ tag: "h3" });
    resetOverrides(doc, instance);
    expect(doc.node(more)?.semantics).toEqual({ tag: "a", href: "/basic" });
  });

  it("names a set's variants from the set, and never makes the set itself an element", () => {
    const { doc, board } = setup();
    const [button] = doc.writeHtml(
      `<div layer-name="Button" style="display:flex;padding:12px"><span layer-name="Label">Start</span></div>`,
      { parentId: board },
    ) as [string];
    const main = createComponent(doc, [button]);
    const setId = combineAsVariants(doc, [main]);
    const hover = addVariant(doc, setId);
    expect(doc.node(setId)?.name).toBe("Button");
    expect(codeTag(doc, setId)).toBe("div");
    expect(codeTag(doc, main)).toBe("button");
    expect(codeTag(doc, hover)).toBe("button");
    const instance = createInstance(doc, hover, { parentId: board });
    const code = componentCode(doc, [instance], "inline") as string;
    expect(code).toContain('<button type="button"');
    expect(code).not.toMatch(/<span[^>]*display: "flex"/);
  });
});
