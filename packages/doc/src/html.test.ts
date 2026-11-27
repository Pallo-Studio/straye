import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { parseStyleAttribute, serializeStyles } from "./css";
import { CanvasDoc } from "./doc";
import { toHtml, toJsx } from "./export";
import { decodeEntities, htmlToSpecs, parseHtml } from "./html";

describe("style strings", () => {
  it("parses to camelCase and back", () => {
    const styles = parseStyleAttribute(
      "display: flex; flex-direction: column; -webkit-line-clamp: 2; --gap: 4px; COLOR: red !important;",
    );
    expect(styles).toEqual({
      display: "flex",
      flexDirection: "column",
      WebkitLineClamp: "2",
      "--gap": "4px",
      color: "red",
    });
    expect(serializeStyles(styles)).toBe(
      "display: flex; flex-direction: column; -webkit-line-clamp: 2; --gap: 4px; color: red",
    );
  });

  it("keeps semicolons inside url() and quotes", () => {
    const styles = parseStyleAttribute(
      "background-image: url(data:image/png;base64,AAA=); font-family: 'A;B', sans-serif",
    );
    expect(styles.backgroundImage).toBe("url(data:image/png;base64,AAA=)");
    expect(styles.fontFamily).toBe("'A;B', sans-serif");
  });
});

describe("the parser", () => {
  it("decodes named entities to the characters they name", () => {
    expect(decodeEntities("a&nbsp;b &mdash; c&hellip; &copy; &rarr; 5&times;2 &euro;")).toBe("a b — c… © → 5×2 €");
  });

  it("keeps no-break spaces when it collapses whitespace in text", () => {
    const [text] = htmlToSpecs("<p>Fish&nbsp;&amp;&nbsp;chips\n   and   peas</p>");
    expect(text?.text).toBe("Fish & chips and peas");
    // A box holding only a no-break space still holds text.
    expect(htmlToSpecs("<div><span>&nbsp;</span></div>")[0]?.text).toBe(" ");
  });

  it("reads nesting, attributes, entities, comments and void elements", () => {
    const [div] = parseHtml(`<!-- hi --><div id=a data-x='1' hidden>Tom &amp; Jerry<br><img src="x.png"></div>`);
    expect(div).toMatchObject({ kind: "element", tag: "div", attrs: { id: "a", "data-x": "1", hidden: "" } });
    if (div?.kind !== "element") throw new Error();
    expect(div.children.map((child) => (child.kind === "text" ? child.text : child.tag))).toEqual([
      "Tom & Jerry",
      "br",
      "img",
    ]);
  });

  it("keeps SVG source whole, nested SVGs included", () => {
    const svg = `<svg viewBox="0 0 24 24"><svg><path d="M0 0"/></svg><path d="M1 1"/></svg>`;
    const [node] = parseHtml(`${svg}<p>after</p>`);
    expect(node).toMatchObject({ tag: "svg", raw: svg });
  });

  it("survives broken markup", () => {
    expect(() => parseHtml("<div><span>open <b>bold</div></p> < 3 <")).not.toThrow();
  });
});

describe("HTML to nodes", () => {
  it("turns blocks with only inline content into one text node", () => {
    const specs = htmlToSpecs(`
      <div style="display:flex; flex-direction:column; gap:12px; padding:24px; margin: 8px">
        <h1 style="font-size:40px">Hello <strong>there</strong>,<br>world</h1>
        <p>Plain</p>
      </div>`);
    expect(specs).toHaveLength(1);
    const [frame] = specs;
    expect(frame).toMatchObject({
      type: "frame",
      styles: { display: "flex", flexDirection: "column", gap: "12px", padding: "24px" },
    });
    expect(frame?.styles).not.toHaveProperty("margin");
    expect(frame?.children).toEqual([
      {
        type: "text",
        name: "Hello there, world",
        styles: { fontSize: "40px" },
        text: "Hello there,\nworld",
        // The strong word keeps its weight as a run (rich-text.ts).
        runs: [{ text: "Hello " }, { text: "there", styles: { fontWeight: "700" } }, { text: ",\nworld" }],
        semantics: { tag: "h1" },
      },
      { type: "text", name: "Plain", styles: {}, text: "Plain", semantics: { tag: "p" } },
    ]);
  });

  it("keeps the type styles of a span wrapping a label, the innermost winning", () => {
    const [button, plain] = htmlToSpecs(
      `<div style="display:flex; padding:12px; background-color:#000"><span style="font-size:16px; color:#FFFFFF">Start free</span></div>
       <p style="color:#555"> <span style="color:#222"><b style="font-weight:700">Bold</b></span> </p>`,
    );
    expect(button?.children).toEqual([
      {
        type: "text",
        name: "Start free",
        text: "Start free",
        styles: { fontSize: "16px", color: "#FFFFFF" },
        semantics: { tag: "span" },
      },
    ]);
    expect(plain).toMatchObject({ type: "text", text: "Bold", styles: { color: "#222", fontWeight: "700" } });
  });

  it("reads layer-name, locked, hidden and display none", () => {
    const [a, b] = htmlToSpecs(
      `<div layer-name="Card" data-locked></div><div hidden style="display:none;display:block"></div>`,
    );
    expect(a).toMatchObject({ name: "Card", locked: true });
    expect(b).toMatchObject({ hidden: true });
    expect(b?.styles).toEqual({});
  });

  it("turns img into an image-filled frame", () => {
    const [image] = htmlToSpecs(
      `<img src="https://x.test/a.png" alt="Logo" width="120" height="40" style="object-fit: contain">`,
    );
    expect(image).toMatchObject({
      type: "frame",
      name: "Logo",
      styles: {
        width: "120px",
        height: "40px",
        backgroundImage: 'url("https://x.test/a.png")',
        backgroundSize: "contain",
      },
    });
  });

  it("keeps a flex box around text as a frame", () => {
    const [button] = htmlToSpecs(
      `<button style="display:flex;justify-content:center;padding:8px 12px;font-weight:600">Save</button>`,
    );
    expect(button).toMatchObject({
      type: "frame",
      styles: { display: "flex", justifyContent: "center", fontWeight: "600" },
      children: [{ type: "text", text: "Save" }],
    });
  });

  it("makes each child of a flex box its own item, spans included", () => {
    const [row] = htmlToSpecs(
      `<div style="display:flex;justify-content:space-between"><span style="font-weight:600">Card 1</span> <span style="color:#888">#1</span></div>`,
    );
    expect(row?.children).toEqual([
      { type: "text", name: "Card 1", text: "Card 1", styles: { fontWeight: "600" }, semantics: { tag: "span" } },
      { type: "text", name: "#1", text: "#1", styles: { color: "#888" }, semantics: { tag: "span" } },
    ]);
    const [tags] = htmlToSpecs(
      `<div style="display:flex;gap:6px">Hello <b>there</b><span style="padding:4px 8px;background:#eef">tag</span></div>`,
    );
    expect(tags?.children?.map((child) => [child.text, child.styles])).toEqual([
      ["Hello", {}],
      ["there", {}],
      ["tag", { padding: "4px 8px", backgroundColor: "#eef" }],
    ]);
  });

  it("gathers loose text between blocks", () => {
    const specs = htmlToSpecs(`<div>Intro <em>text</em><div>Block</div>tail</div>`);
    expect(specs[0]?.children?.map((child) => child.text)).toEqual(["Intro text", "Block", "tail"]);
  });

  it("splits a one-part background into the fill it is", () => {
    const [a, b, c] = htmlToSpecs(
      `<div style="background: #1d1d1d"></div><div style="background: linear-gradient(90deg, red, blue)"></div><div style="background: url(a.png) center / cover"></div>`,
    );
    expect(a?.styles).toEqual({ backgroundColor: "#1d1d1d" });
    expect(b?.styles).toEqual({ backgroundImage: "linear-gradient(90deg, red, blue)" });
    expect(c?.styles).toEqual({ background: "url(a.png) center / cover" });
  });

  it("drops scripts, styles and classes", () => {
    const specs = htmlToSpecs(`<style>.a{}</style><script>x()</script><div class="a" style="color:red">Hi</div>`);
    expect(specs).toEqual([{ type: "text", name: "Hi", styles: { color: "red" }, text: "Hi" }]);
  });

  it("reads svg as an svg node", () => {
    const [svg] = htmlToSpecs(`<svg width="24" height="24" viewBox="0 0 24 24"><path d="M0 0h24"/></svg>`);
    expect(svg).toMatchObject({ type: "svg", styles: { width: "24px", height: "24px" } });
    expect(svg?.svg).toContain("<path");
  });

  it("moves the svg root's style, layer name, lock and visibility onto the node, out of its markup", () => {
    const [svg] = htmlToSpecs(
      `<svg layer-name="Mark" data-locked width="20" height="20" viewBox="0 0 20 20" fill="none" style="position:absolute;left:100px;width:60px"><path d="M3 2.5 16.5 8Z" style="fill:red"/></svg>`,
    );
    expect(svg).toMatchObject({
      type: "svg",
      name: "Mark",
      locked: true,
      styles: { position: "absolute", left: "100px", width: "60px", height: "20px" },
    });
    // The markup keeps its own attributes (case and all) and inner styles; only the root's node attributes go.
    expect(svg?.svg).toBe(
      `<svg width="20" height="20" viewBox="0 0 20 20" fill="none"><path d="M3 2.5 16.5 8Z" style="fill:red"/></svg>`,
    );
  });

  it("leaves svg markup without node attributes exactly as written", () => {
    const source = `<svg viewBox='0 0 2 2' fill-rule=evenodd><path d="M0 0"/></svg>`;
    expect(htmlToSpecs(source)[0]?.svg).toBe(source);
  });
});

describe("write_html and export", () => {
  function doc() {
    const canvas = new CanvasDoc(new Y.Doc());
    const pageId = canvas.ensurePage();
    return { canvas, pageId };
  }

  it("writes HTML into a parent and exports it back the same", () => {
    const { canvas, pageId } = doc();
    const board = canvas.createArtboard(pageId, { name: "Board", styles: { width: 400, height: 300 } });
    const html = `<div layer-name="Card" style="display: flex; gap: 8px"><div layer-name="Title" style="font-size: 20px">Hi &lt;there&gt;</div></div>`;
    const [card] = canvas.writeHtml(html, { parentId: board });
    const out = toHtml(canvas, [card as string]);
    expect(out).toBe(
      `<div layer-name="Card" style="display: flex; gap: 8px">\n  <h2 layer-name="Title" style="font-size: 20px; white-space: pre-wrap">Hi &lt;there&gt;</h2>\n</div>`,
    );
    // Round trip: the export parses back to the same tree.
    const [again] = canvas.writeHtml(out, { parentId: board });
    expect(canvas.toSpec(again as string)).toMatchObject({
      name: "Card",
      children: [{ name: "Title", text: "Hi <there>" }],
    });
  });

  it("places top-level HTML on the page in empty space", () => {
    const { canvas, pageId } = doc();
    canvas.createArtboard(pageId, { styles: { width: 100 } });
    const [id] = canvas.writeHtml(`<div style="width:200px;height:100px"></div>`, { pageId });
    expect(canvas.node(id as string)?.styles).toMatchObject({ left: "180px", top: "0" });
  });

  it("replaces a node in place", () => {
    const { canvas, pageId } = doc();
    const board = canvas.createArtboard(pageId);
    const [a, b] = canvas.insertSpecs(
      [
        { type: "frame", name: "A" },
        { type: "frame", name: "B" },
      ],
      { parentId: board },
    ) as [string, string];
    const [x] = canvas.writeHtml(`<div layer-name="X"></div>`, { parentId: a }, "replace");
    expect(canvas.childIds(board)).toEqual([x, b]);
    expect(canvas.has(a)).toBe(false);
  });

  it("exports JSX with inline style objects", () => {
    const { canvas, pageId } = doc();
    const board = canvas.createArtboard(pageId, { name: "Board", styles: { width: 400, height: 300 } });
    canvas.writeHtml(
      `<div style="display:flex"><p style="color: var(--color-text)">Say "hi"
second</p><svg viewBox="0 0 2 2" stroke-width="2"><path d="M0 0" fill-rule="evenodd"/></svg></div>`,
      { parentId: board },
    );
    const jsx = toJsx(canvas, [board]);
    expect(jsx).toContain(
      `<div style={{ display: "flex", flexDirection: "column", backgroundColor: "#FFFFFF", width: "400px", height: "300px" }}>`,
    );
    expect(jsx).toContain(
      `<p style={{ color: "var(--color-text)", whiteSpace: "pre-wrap" }}>{"Say \\"hi\\" second"}</p>`,
    );
    expect(jsx).toContain(`<svg viewBox="0 0 2 2" strokeWidth="2">`);
    expect(jsx).toContain(`<path d="M0 0" fillRule="evenodd" />`);
    expect(jsx).not.toContain("left");
  });

  it("gives frames with placed children a containing block", () => {
    const { canvas, pageId } = doc();
    const board = canvas.createArtboard(pageId, { styles: { display: null, flexDirection: null } });
    canvas.createNode({ type: "rectangle", styles: { position: "absolute", left: 10, top: 20 } }, { parentId: board });
    expect(toHtml(canvas, [board])).toContain("position: relative");
  });
});
