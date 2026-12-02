import { CanvasDoc } from "@straye/doc";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

/** Tests that fill a page up to its layer limit: thousands of layers, slow on a busy machine. */
const FILL_TIMEOUT_MS = 30_000;

import {
  commentContext,
  inertStyles,
  ROOM_LAYER_LIMIT,
  type RoomCall,
  roomFull,
  rootId,
  runRoomTool,
  tokensHash,
} from "./room-tools";

// The room tools against a real Y.Doc, checked against the result shapes and messages agents rely on.

function setup() {
  const ydoc = new Y.Doc();
  const doc = new CanvasDoc(ydoc, { origin: { userId: "agent:key1" } });
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId, { name: "Board", styles: { width: 400, height: 300 } });
  return { ydoc, doc, pageId, board };
}

function call(tool: string, args: Record<string, unknown>, focus: RoomCall["focus"] = null): RoomCall {
  return { tool, args, file: { id: "file1", name: "Demo" }, focus, origin: "https://canvas.test" };
}

async function run(doc: CanvasDoc, tool: string, args: Record<string, unknown>, focus: RoomCall["focus"] = null) {
  const outcome = await runRoomTool(doc, call(tool, args, focus));
  const body = outcome.result?.content[0];
  const text = body?.type === "text" ? body.text : "";
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  // biome-ignore lint/suspicious/noExplicitAny: test results are read loosely, field by field.
  return { outcome, text, json: json as Record<string, any> | null, isError: !!outcome.result?.isError };
}

afterEach(() => vi.unstubAllEnvs());

describe("header", () => {
  it("names the file and hashes its tokens with FNV-1a (the empty hash is FNV's offset basis)", async () => {
    const { doc } = setup();
    const { outcome } = await run(doc, "get_basic_info", {});
    expect(outcome.header).toEqual({
      type: "text",
      text: JSON.stringify({ file: { id: "file1", name: "Demo" }, contentHash: { tokens: "811c9dc5" } }, null, 2),
    });
    doc.createTokens([{ name: "color-a", type: "color", light: "#fff" }]);
    expect(tokensHash(doc.tokens())).not.toBe("811c9dc5");
  });

  it("hashes the tokens a token tool leaves, so its own change doesn't look like someone else's", async () => {
    const { doc } = setup();
    const hashOf = (outcome: { header: { type: string; text?: string } }) =>
      JSON.parse(outcome.header.text ?? "{}").contentHash.tokens;
    const created = await run(doc, "create_tokens", { tokens: [{ type: "color", name: "--color-a", value: "#fff" }] });
    const after = await run(doc, "get_tokens", {});
    expect(hashOf(created.outcome)).toBe(hashOf(after.outcome));
    expect(hashOf(created.outcome)).not.toBe("811c9dc5");
    const set = await run(doc, "set_tokens", { tokens: [{ name: "--color-a", value: "#000" }] });
    expect(hashOf(set.outcome)).toBe(tokensHash(doc.tokens()));
    expect(hashOf(set.outcome)).not.toBe(hashOf(created.outcome));
  });
});

describe("comment context", () => {
  it("gives pages in order and describes each pin's node by id, name and component, null once the node is gone", () => {
    const { doc, pageId, board } = setup();
    const second = doc.createPage("Second");
    const context = commentContext(doc, [board, rootId(pageId), "gone", rootId("nope")]);
    expect(context.pages).toEqual([
      { id: pageId, name: "Page 1" },
      { id: second, name: "Second" },
    ]);
    expect(context.nodes).toEqual({
      [board]: { id: board, name: "Board", component: "Frame" },
      [rootId(pageId)]: { id: rootId(pageId), name: "(page root)", component: "PageRoot" },
      gone: null,
      [rootId("nope")]: null,
    });
    // The artboard a pin sits on shows the agent at work; page roots and gone nodes show nothing.
    expect(context.touched).toEqual([board]);
  });
});

describe("get_basic_info", () => {
  it("lists the page, its artboards and pages, marking the page the owner is looking at", async () => {
    const { doc, pageId, board } = setup();
    const second = doc.createPage("Second");
    const { json } = await run(doc, "get_basic_info", {}, { pageId: second, selection: [] });
    expect(json?.pageId).toBe(second);
    expect(json?.pages).toEqual([
      { id: pageId, name: "Page 1", isActive: false },
      { id: second, name: "Second", isActive: true },
    ]);
    const first = await run(doc, "get_basic_info", { pageId });
    expect(first.json).toMatchObject({
      pageName: "Page 1",
      rootNodeId: rootId(pageId),
      nodeCount: 2,
      artboardCount: 1,
      artboards: [{ id: board, name: "Board", childCount: 0, width: 400, height: 300, worldX: 0, worldY: 0 }],
      url: "https://canvas.test/file/file1",
    });
  });

  it("refuses a page that doesn't exist, naming the missing id", async () => {
    const { doc } = setup();
    const { text, isError } = await run(doc, "get_basic_info", { pageId: "nope" });
    expect(isError).toBe(true);
    expect(text).toBe('Page not found: "nope". Use get_basic_info to list the pages in the currently open file.');
  });
});

describe("write_html", () => {
  it("adds nodes inside a frame and lists every created node", async () => {
    const { doc, board } = setup();
    const { json, outcome } = await run(doc, "write_html", {
      targetNodeId: board,
      mode: "insert-children",
      html: '<div layer-name="Card" style="display: flex; padding: 16px"><div style="font-size: 20px">Hello</div></div>',
    });
    expect(json?.createdNodes).toHaveLength(2);
    expect(json?.createdNodes[0]).toMatchObject({ name: "Card", component: "Frame" });
    expect(json?.createdNodes[1]).toMatchObject({ name: "Hello", component: "Text" });
    expect(doc.childIds(board)).toHaveLength(1);
    expect(outcome.touched).toEqual([board]);
  });

  it("writes to the top of a page through its root node, and won't replace the root", async () => {
    const { doc, pageId } = setup();
    const { json } = await run(doc, "write_html", {
      targetNodeId: rootId(pageId),
      mode: "insert-children",
      html: '<div style="width: 100px; height: 100px"></div>',
    });
    const id = json?.createdNodes[0].id;
    expect(doc.node(id)?.parentId).toBeNull();
    const replace = await run(doc, "write_html", {
      targetNodeId: rootId(pageId),
      mode: "replace",
      html: "<div></div>",
    });
    expect(replace.text).toBe("Cannot replace a page root node");
  });

  it("clones existing nodes with <x-straye-clone>, their own styles winning", async () => {
    const { doc, board } = setup();
    const [card] = doc.writeHtml('<div layer-name="Card" style="padding: 8px"><div>Hi</div></div>', {
      parentId: board,
    });
    await run(doc, "write_html", {
      targetNodeId: board,
      mode: "insert-children",
      html: `<x-straye-clone node-id="${card}" style="padding: 24px" />`,
    });
    const [, copy] = doc.childIds(board);
    expect(doc.node(copy as string)).toMatchObject({ name: "Card", styles: { padding: "24px" } });
    expect(doc.childIds(copy as string)).toHaveLength(1);
  });

  it("stores data: URL images with the file and refuses images the server can't reach", async () => {
    const { doc, board } = setup();
    const stored: string[] = [];
    const outcome = await runRoomTool(
      doc,
      call("write_html", {
        targetNodeId: board,
        mode: "insert-children",
        html: '<img src="data:image/png;base64,iVBORw0KGgo=" style="width: 10px; height: 10px">',
      }),
      {
        storeDataUrl: async (url) => {
          stored.push(url);
          return "/api/assets/assets/file1/abc.png";
        },
      },
    );
    expect(outcome.result?.isError).toBeFalsy();
    expect(stored).toEqual(["data:image/png;base64,iVBORw0KGgo="]);
    const [image] = doc.childIds(board);
    expect(doc.node(image as string)?.styles.backgroundImage).toBe('url("/api/assets/assets/file1/abc.png")');

    for (const src of ["file:///Users/me/a.png", "custom-scheme://x"]) {
      const refused = await run(doc, "write_html", {
        targetNodeId: board,
        mode: "insert-children",
        html: `<img src="${src}">`,
      });
      expect(refused.isError).toBe(true);
      expect(refused.text).toMatch(/can't reach the image .*only https URLs and data: URLs work/);
    }
    const background = await run(doc, "write_html", {
      targetNodeId: board,
      mode: "insert-children",
      html: `<div style="width:10px;height:10px;background-image:url('file:///Users/me/a.png')"></div>`,
    });
    expect(background.text).toMatch(/can't reach the image file:\/\/\/Users\/me\/a\.png/);
  });

  it("won't put children in a text node", async () => {
    const { doc, board } = setup();
    const [text] = doc.writeHtml("<div>Words</div>", { parentId: board });
    const { text: message } = await run(doc, "write_html", {
      targetNodeId: text,
      mode: "insert-children",
      html: "<div>x</div>",
    });
    expect(message).toBe('Node "Words" (Text) cannot have children');
  });
});

describe("update_styles", () => {
  it("applies styles and reports, then drops, the ones that do nothing where they are", async () => {
    const { doc, board } = setup();
    const [box] = doc.writeHtml('<div style="display: block"><div>a</div></div>', { parentId: board });
    const { json } = await run(doc, "update_styles", {
      updates: [{ nodeIds: [box], styles: { backgroundColor: "#ff0000", gap: 12, flexDirection: "row" } }],
    });
    expect(json?.updates).toEqual([{ nodeId: box, ignoredStyles: ["flexDirection", "gap"] }]);
    expect(doc.node(box as string)?.styles).toMatchObject({ backgroundColor: "#ff0000" });
    expect(doc.node(box as string)?.styles.gap).toBeUndefined();
  });

  it("tunes the animations a layer plays with a longhand alone, and reports it where none play", async () => {
    const { doc, board } = setup();
    const [box, still] = doc.insertSpecs(
      [
        { type: "frame", animation: [{ name: "fadeIn", duration: 500, trigger: "hover" }] },
        { type: "frame", styles: { width: 10 } },
      ],
      { parentId: board },
    ) as [string, string];
    const { json } = await run(doc, "update_styles", {
      updates: [{ nodeIds: [box, still], styles: { animationDuration: "2s" } }],
    });
    expect(doc.node(box)?.animation).toEqual([{ name: "fadeIn", duration: 2000, trigger: "hover" }]);
    expect(doc.node(still)?.animation).toBeUndefined();
    expect(json?.updates).toEqual([{ nodeId: box }, { nodeId: still, ignoredStyles: ["animationDuration"] }]);
  });

  it("moves an artboard with top and left and reports missing nodes per item", async () => {
    const { doc, board } = setup();
    const { json } = await run(doc, "update_styles", {
      updates: [{ nodeIds: [board, "missing"], styles: { left: 500, top: "40px" } }],
    });
    expect(doc.node(board)?.styles).toMatchObject({ left: "500px", top: "40px" });
    expect(json?.errors).toEqual([{ nodeId: "missing", error: "Node not found: missing" }]);
  });

  it("reports styles that do nothing where they sit as inert", () => {
    expect(inertStyles({ flexGrow: "1", flexShrink: "0" }, "block", false)).toEqual(["flexGrow", "flexShrink"]);
    expect(inertStyles({ flexGrow: "1" }, "flex", false)).toEqual([]);
    expect(inertStyles({ alignItems: "center" }, "flex", true)).toEqual([]);
    expect(inertStyles({ position: "relative" }, "flex", false)).toEqual(["position"]);
    expect(inertStyles({ position: "absolute", alignSelf: "center" }, "flex", false)).toEqual(["alignSelf"]);
  });
});

describe("text, names and structure", () => {
  it("set_text_content changes text, follows the layer name, and refuses non-text nodes", async () => {
    const { doc, board } = setup();
    const [text] = doc.writeHtml("<div>Old words</div>", { parentId: board });
    const { json } = await run(doc, "set_text_content", {
      updates: [
        { nodeId: text, textContent: "New words" },
        { nodeId: board, textContent: "x" },
      ],
    });
    expect(json?.updates).toEqual([{ nodeId: text, textContent: "New words" }]);
    expect(json?.errors).toEqual([{ nodeId: board, error: 'Node "Board" is a Frame, not a Text node' }]);
    expect(doc.node(text as string)).toMatchObject({ text: "New words", name: "New words" });
  });

  it("keeps formatted text through write_html, set_text_content, get_computed_styles and get_jsx", async () => {
    const { doc, board } = setup();
    doc.createTokens([{ name: "color-accent", type: "color", light: "#296FF0" }]);
    const write = await run(doc, "write_html", {
      targetNodeId: board,
      mode: "insert-children",
      html: '<p style="font-size: 18px; color: #444">Read <strong>more</strong> on <a href="/about">our team</a>.</p>',
    });
    expect(write.json).toBeTruthy();
    const [text] = doc.childIds(board) as [string];
    expect(doc.node(text)?.runs).toEqual([
      { text: "Read " },
      { text: "more", styles: { fontWeight: "700" } },
      { text: " on " },
      { text: "our team", styles: { textDecorationLine: "underline" }, link: { href: "/about" } },
      { text: "." },
    ]);

    // Plain text keeps the first run's style; the rich form sets runs, a token colour included.
    await run(doc, "set_text_content", { updates: [{ nodeId: text, textContent: "Hello" }] });
    expect(doc.node(text)).toMatchObject({ text: "Hello" });
    expect(doc.node(text)?.runs).toBeUndefined();
    const rich = await run(doc, "set_text_content", {
      updates: [
        {
          nodeId: text,
          runs: [
            { text: "We build " },
            { text: "fast", styles: { fontWeight: "700", color: "var(--color-accent)" } },
            { text: " sites", link: { href: "javascript:alert(1)" } },
          ],
        },
      ],
    });
    expect(rich.json?.updates).toEqual([{ nodeId: text, textContent: "We build fast sites", runs: 3 }]);
    expect(doc.node(text)?.runs?.[1]).toEqual({
      text: "fast",
      styles: { fontWeight: "700", color: "var(--color-accent)" },
    });

    const styles = await run(doc, "get_computed_styles", { nodeIds: [text] });
    const reported = (styles.json as { styles: Record<string, Record<string, string>> }).styles[text];
    expect(JSON.parse(reported?.runs ?? "[]")[1]).toEqual({
      text: "fast",
      styles: { fontWeight: "700", color: "#296FF0" },
    });
    const inline = await run(doc, "get_jsx", { nodeId: text, format: "inline-styles" });
    expect(inline.text).toContain("<span style={{ color: '#296FF0', fontWeight: '700' }}>fast</span>");
    const tailwind = await run(doc, "get_jsx", { nodeId: text });
    expect(tailwind.text).toContain("fast</span>");
    const bad = await run(doc, "set_text_content", { updates: [{ nodeId: text, runs: "nope" }] });
    expect(bad.json?.errors).toEqual([{ nodeId: text, error: expect.stringMatching(/list of runs/) }]);
  });

  it("writes a list as one text with list paragraphs, and get_jsx writes it as a list", async () => {
    const { doc, board } = setup();
    await run(doc, "write_html", {
      targetNodeId: board,
      mode: "insert-children",
      html: "<ol><li>Plan</li><li>Build<ul><li>Ship</li></ul></li></ol>",
    });
    const [text] = doc.childIds(board) as [string];
    expect(doc.node(text)).toMatchObject({ type: "text", text: "Plan\nBuild\nShip" });
    const inline = await run(doc, "get_jsx", { nodeId: text, format: "inline-styles" });
    expect(inline.text).toContain("<ol style={{ listStyleType: 'decimal', margin: '0', paddingLeft: '1.5em' }}>");
    expect(inline.text).toContain("<li>Build<ul");
    const styles = await run(doc, "get_computed_styles", { nodeIds: [text] });
    const runs = JSON.parse(
      (styles.json as { styles: Record<string, Record<string, string>> }).styles[text]?.runs ?? "[]",
    );
    expect(runs.at(-1)).toEqual({ text: "", block: { list: "bullet", indent: 1 } });

    // set_text_content takes list items and soft breaks as runs, and plain words keep them.
    await run(doc, "set_text_content", {
      updates: [
        {
          nodeId: text,
          runs: [
            { text: "Plan" },
            { text: "\n", soft: true },
            { text: "with you" },
            { text: "\n", block: { list: "ordered" } },
            { text: "Ship" },
            { text: "", block: { list: "ordered" } },
          ],
        },
      ],
    });
    const listed = await run(doc, "get_jsx", { nodeId: text, format: "inline-styles" });
    expect(listed.text).toContain("<li>Plan<br />with you</li><li>Ship</li>");
    await run(doc, "set_text_content", { updates: [{ nodeId: text, textContent: "Plan\nwith us\nLaunch" }] });
    const kept = await run(doc, "get_jsx", { nodeId: text, format: "inline-styles" });
    expect(kept.text).toContain("<li>Plan<br />with us</li><li>Launch</li>");
  });

  it("boolean_nodes makes a live group, switches it, shows its result as code, and flattens it", async () => {
    const { doc, board } = setup();
    const [square, dot] = doc.writeHtml(
      '<div style="position:absolute;left:20px;top:20px;width:80px;height:80px;background-color:#0a0a0a"></div>' +
        '<div style="position:absolute;left:60px;top:60px;width:60px;height:60px;border-radius:50%"></div>',
      { parentId: board },
    );
    const made = await run(doc, "boolean_nodes", { nodeIds: [square, dot], operation: "subtract" });
    const [group] = made.json?.nodes ?? [];
    expect(group).toMatchObject({ component: "Boolean", booleanOperation: "subtract", childIds: [square, dot] });
    expect(made.outcome.wrote).toBe(true);
    const info = await run(doc, "get_node_info", { nodeId: group.id });
    expect(info.json).toMatchObject({ component: "Boolean", booleanOperation: "subtract", childCount: 2 });
    const jsx = await run(doc, "get_jsx", { nodeId: group.id, format: "inline-styles" });
    expect(jsx.text).toContain("<svg");
    expect(jsx.text).toContain("<path");
    expect(jsx.text).not.toContain("borderRadius");
    const switched = await run(doc, "boolean_nodes", { nodeIds: [group.id], operation: "intersect" });
    expect(switched.json?.nodes[0]).toMatchObject({ id: group.id, booleanOperation: "intersect", name: "Intersect" });
    const flat = await run(doc, "boolean_nodes", { nodeIds: [group.id], operation: "flatten", name: "Badge" });
    expect(flat.json?.nodes[0]).toMatchObject({ id: group.id, component: "SVG", name: "Badge" });
    expect(doc.has(square as string)).toBe(false);
  });

  it("duplicate_nodes maps every descendant to its clone, without the root", async () => {
    const { doc, board } = setup();
    const [card] = doc.writeHtml("<div><div>A</div><div>B</div></div>", { parentId: board });
    const { json } = await run(doc, "duplicate_nodes", { nodes: [{ id: card }] });
    const [entry] = json?.duplicatedNodes ?? [];
    expect(entry.sourceId).toBe(card);
    const [a, b] = doc.childIds(card as string);
    const [a2, b2] = doc.childIds(entry.newId);
    expect(entry.descendantIdMap).toEqual({ [a as string]: a2, [b as string]: b2 });
    expect(doc.childIds(board)).toEqual([card, entry.newId]);
  });

  it("move_nodes reorders by sibling and reparents, listing the parents that changed", async () => {
    const { doc, board, pageId } = setup();
    const [a, b, c] = doc.writeHtml("<div>A</div><div>B</div><div>C</div>", { parentId: board });
    const { json } = await run(doc, "move_nodes", {
      moves: [
        { nodeId: c, before: a },
        { nodeId: b, parentId: "root" },
        { nodeId: board, parentId: a },
      ],
    });
    expect(doc.childIds(board)).toEqual([c, a]);
    expect(json?.moves).toEqual([
      { nodeId: c, parentId: board, index: 0 },
      { nodeId: b, parentId: rootId(pageId), index: 1 },
    ]);
    expect(json?.errors).toEqual([{ nodeId: board, error: 'Target parent "A" (Text) cannot have children' }]);
    expect(json?.affectedParents).toEqual(
      expect.arrayContaining([
        { parentId: board, childIds: [c, a] },
        { parentId: rootId(pageId), childIds: [board, b] },
      ]),
    );
  });

  it("delete_nodes checks every id first and deletes nothing when one is wrong", async () => {
    const { doc, board } = setup();
    const [a] = doc.writeHtml("<div>A</div>", { parentId: board });
    const bad = await run(doc, "delete_nodes", { nodeIds: [a, "missing"] });
    expect(bad.text).toBe("Node not found: missing");
    expect(doc.has(a as string)).toBe(true);
    const { json, outcome } = await run(doc, "delete_nodes", { nodeIds: [a] });
    expect(json).toEqual({ deletedNodeIds: [a] });
    expect(doc.has(a as string)).toBe(false);
    expect(outcome.touched).toEqual([board]);
  });
});

describe("reading", () => {
  it("get_tree_summary indents children, sizes with ×, and folds deep levels", async () => {
    const { doc, board } = setup();
    doc.writeHtml('<div layer-name="Row" style="width: 100px; height: 20px"><div>Label</div></div>', {
      parentId: board,
    });
    const { json } = await run(doc, "get_tree_summary", { nodeId: board, depth: 1 });
    const row = doc.childIds(board)[0] as string;
    expect(json?.summary).toBe(`Frame "Board" (${board}) 400×300\n  Frame "Row" (${row}) 100×20\n    ... 1 children`);
  });

  it("get_node_info reports parent as the page root for artboards", async () => {
    const { doc, board, pageId } = setup();
    const { json } = await run(doc, "get_node_info", { nodeId: board });
    expect(json).toMatchObject({
      id: board,
      component: "Frame",
      parentId: rootId(pageId),
      artboardId: null,
      textContent: null,
    });
    const missing = await run(doc, "get_node_info", { nodeId: "zzz" });
    expect(missing.text).toMatch(/^Node not found: "zzz"\. The node may have been deleted/);
  });

  it("find_nodes matches colours by what they look like, token uses, and text with wildcards", async () => {
    const { doc, board } = setup();
    doc.createTokens([{ name: "color-ink", type: "color", light: "#111111" }]);
    const [a, b, c] = doc.writeHtml(
      '<div style="color: #CCC">One</div><div style="color: var(--color-ink)">Two</div><div style="border: 1px solid rgb(204, 204, 204)">Get started</div>',
      { parentId: board },
    );
    const grey = await run(doc, "find_nodes", { filters: [{ styleValue: "#cccccc" }] });
    expect(grey.json?.nodes.map((node: { id: string }) => node.id)).toEqual([a, c]);
    expect(grey.json?.nodes[1].matched).toEqual([{ styleName: "border", styleValue: "rgb(204, 204, 204)" }]);
    const ink = await run(doc, "find_nodes", { filters: [{ styleName: "color", styleValue: "#111" }] });
    expect(ink.json?.nodes).toEqual([
      { id: b, name: "Two", component: "Text", matched: [{ styleName: "color", styleValue: "var(--color-ink)" }] },
    ]);
    const token = await run(doc, "find_nodes", { filters: [{ styleValue: "--color-ink" }] });
    expect(token.json?.count).toBe(1);
    const words = await run(doc, "find_nodes", { textValue: "get *" });
    expect(words.json?.nodes.map((node: { id: string }) => node.id)).toEqual([c]);
  });

  it("get_jsx writes resolved, border-box inline styles", async () => {
    const { doc, board } = setup();
    const [card] = doc.writeHtml('<div style="display: flex; padding: 0px; gap: 8px"><div>Hi</div></div>', {
      parentId: board,
    });
    const { text } = await run(doc, "get_jsx", { nodeId: card, format: "inline-styles" });
    expect(text).toBe(
      [
        "(",
        "    <div style={{ boxSizing: 'border-box', display: 'flex', fontSynthesis: 'none', gap: '8px', MozOsxFontSmoothing: 'grayscale', overflowWrap: 'anywhere', WebkitFontSmoothing: 'antialiased' }}>",
        "      <div style={{ boxSizing: 'border-box' }}>",
        "        Hi",
        "      </div>",
        "    </div>",
        "  )",
      ].join("\n"),
    );
  });

  it("get_jsx and get_computed_styles make bare /assets/ paths absolute, so the url works in a codebase", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://convex.test");
    const { doc, board } = setup();
    const [image, remote] = doc.writeHtml(
      '<img src="/assets/assets/file1/abc.png" style="width: 32px; height: 32px"><img src="https://example.com/a.png">',
      { parentId: board },
    );
    const absolute = 'url("https://convex.test/assets/assets/file1/abc.png")';
    const styles = await run(doc, "get_computed_styles", { nodeIds: [image, remote] });
    expect(styles.json?.styles[image as string].backgroundImage).toBe(absolute);
    expect(styles.json?.styles[remote as string].backgroundImage).toBe('url("https://example.com/a.png")');
    // An image fill on its own is an <img> in code (semantics.ts), its src the absolute URL.
    const inline = await run(doc, "get_jsx", { nodeId: image, format: "inline-styles" });
    expect(inline.text).toContain('<img src="https://convex.test/assets/assets/file1/abc.png"');
    const tailwind = await run(doc, "get_jsx", { nodeId: image });
    expect(tailwind.text).toContain('src="https://convex.test/assets/assets/file1/abc.png"');
    expect(tailwind.text).not.toContain('"/assets');
    // Behind other layers it stays a background, made absolute too.
    const [card] = doc.writeHtml(
      '<div style="background-image: url(/assets/assets/file1/abc.png); width: 40px"><p>Hi</p></div>',
      { parentId: board },
    );
    const behind = await run(doc, "get_jsx", { nodeId: card, format: "inline-styles" });
    expect(behind.text).toContain(`backgroundImage: 'url(https://convex.test/assets/assets/file1/abc.png)'`);
    const behindTailwind = await run(doc, "get_jsx", { nodeId: card });
    expect(behindTailwind.text).toContain("bg-[url(https://convex.test/assets/assets/file1/abc.png)]");
    expect(behindTailwind.text).not.toContain("url(/assets");
  });
});
describe("tokens and pages", () => {
  it("create_tokens reports each entry and set_tokens renames, revalues and deletes", async () => {
    const { doc } = setup();
    const created = await run(doc, "create_tokens", {
      tokens: [
        { type: "color", name: "--color-primary", value: "#2563eb" },
        { type: "fontWeight", name: "--font-weight-bold", value: 700 },
        { type: "color", name: "--color-bad", value: "banana" },
      ],
    });
    expect(created.json).toEqual({
      tokens: [
        { name: "--color-primary", result: "created" },
        { name: "--font-weight-bold", result: "created" },
        { result: "error", message: 'Invalid value "banana" for token type "color".' },
      ],
      count: 3,
    });
    const set = await run(doc, "set_tokens", {
      tokens: [
        { name: "--color-primary", newName: "--color-brand", value: "#1d4ed8" },
        { name: "--font-weight-bold", delete: true },
        { name: "--missing" },
      ],
    });
    expect(set.json?.tokens).toEqual([
      { name: "--color-brand", result: "updated" },
      { name: "--font-weight-bold", result: "deleted" },
      { result: "error", message: 'Token not found: "--missing". No token has that CSS variable name.' },
    ]);
    const css = await run(doc, "get_tokens", { format: "tailwind" });
    expect(css.text).toBe("@theme {\n  --color-brand: #1d4ed8;\n}\n");
  });

  it("create_page and rename_pages", async () => {
    const { doc } = setup();
    const { json } = await run(doc, "create_page", {});
    expect(json).toEqual({ pageId: json?.pageId, name: "Page 2" });
    const renamed = await run(doc, "rename_pages", {
      updates: [
        { pageId: json?.pageId, name: "Flows" },
        { pageId: "nope", name: "x" },
      ],
    });
    expect(renamed.json).toEqual({
      updates: [{ pageId: json?.pageId, name: "Flows" }],
      errors: [{ pageId: "nope", error: "Page not found: nope" }],
    });
  });
});

describe("working indicator", () => {
  it("touches the artboard of what a tool read or wrote, and finish releases artboards or everything", async () => {
    const { doc, board } = setup();
    const [text] = doc.writeHtml("<div>A</div>", { parentId: board });
    const read = await run(doc, "get_node_info", { nodeId: text });
    expect(read.outcome.touched).toEqual([board]);
    const all = await run(doc, "finish_working_on_nodes", {});
    expect(all.text).toBe("OK");
    expect(all.outcome.release).toBe("all");
    const some = await run(doc, "finish_working_on_nodes", { nodeIds: [text] });
    expect(some.outcome.release).toEqual([board]);
  });

  it("hands screenshots and exports to the Worker as render jobs", async () => {
    const { doc, board, pageId } = setup();
    const shot = await run(doc, "get_screenshot", { nodeId: board, scale: 2 });
    expect(shot.outcome.job).toEqual({ kind: "screenshot", nodeId: board, scale: 2 });
    const root = await run(doc, "get_screenshot", { nodeId: rootId(pageId) });
    expect(root.text).toMatch(/^Cannot screenshot a page root node/);
    const exported = await run(doc, "export", { nodes: { [board]: [] } });
    expect(exported.outcome.job).toMatchObject({
      kind: "export",
      items: [{ nodeId: board, format: "png", scale: "2x" }],
    });
  });

  it("takes and reports a dark value per token", async () => {
    const { doc } = setup();
    await run(doc, "create_tokens", {
      tokens: [
        { name: "--color-brand", type: "color", value: "#296FF0", darkValue: "#8FB6FF" },
        { name: "--color-plain", type: "color", value: "#111111" },
      ],
    });
    expect(doc.token("color-brand")).toMatchObject({ light: "#296FF0", dark: "#8FB6FF" });
    expect(doc.token("color-plain")).toMatchObject({ light: "#111111", dark: "#111111" });
    // While the themes match, value moves both; once they differ, value is the light one alone.
    await run(doc, "set_tokens", {
      tokens: [
        { name: "--color-plain", value: "#222222" },
        { name: "--color-brand", value: "#1F5FD6" },
      ],
    });
    expect(doc.token("color-plain")).toMatchObject({ light: "#222222", dark: "#222222" });
    expect(doc.token("color-brand")).toMatchObject({ light: "#1F5FD6", dark: "#8FB6FF" });
    await run(doc, "set_tokens", { tokens: [{ name: "--color-plain", darkValue: "#EEEEEE" }] });
    expect(doc.token("color-plain")).toMatchObject({ light: "#222222", dark: "#EEEEEE" });
    const bad = await run(doc, "set_tokens", { tokens: [{ name: "--color-plain", darkValue: "not a colour" }] });
    expect(bad.json).toMatchObject({
      tokens: [{ result: "error", message: 'Invalid darkValue "not a colour" for token type "color".' }],
    });
    const listed = await run(doc, "get_tokens", {});
    expect(listed.json).toMatchObject({
      tokens: expect.arrayContaining([
        { name: "--color-plain", type: "color", value: "#222222", darkValue: "#EEEEEE" },
      ]),
    });
  });

  it("sets, reports and writes code for shader fills", async () => {
    const { doc, board } = setup();
    const fill = { shader: "MeshGradient", params: { colors: ["#ff0000", "#0000ff"], speed: 0.5 } };
    const set = await run(doc, "update_styles", {
      updates: [{ nodeIds: [board], styles: { shader: JSON.stringify(fill), padding: "8px" } }],
    });
    expect(set.json).toMatchObject({ updates: [{ nodeId: board }] });
    expect(doc.node(board)?.shader).toMatchObject({ shader: "mesh-gradient", params: { speed: 0.5 } });
    expect(doc.node(board)?.styles.padding).toBe("8px");

    const styles = await run(doc, "get_computed_styles", { nodeIds: [board] });
    const reported = (styles.json as { styles: Record<string, Record<string, string>> }).styles[board];
    expect(reported?.isolation).toBe("isolate");
    expect(JSON.parse(reported?.shader ?? "{}")).toMatchObject({ shader: "mesh-gradient" });

    const jsx = await run(doc, "get_jsx", { nodeId: board, format: "inline-styles" });
    expect(jsx.text).toMatch(/^import \{ MeshGradient \} from "@paper-design\/shaders-react";/);
    expect(jsx.text).toContain('colors={["#ff0000","#0000ff"]}');
    expect(jsx.text).not.toContain("shader:");
    const tailwind = await run(doc, "get_jsx", { nodeId: board, format: "tailwind" });
    expect(tailwind.text).toMatch(/^import \{ MeshGradient \}[^\n]*\n\n\(/);

    const bad = await run(doc, "update_styles", {
      updates: [{ nodeIds: [board], styles: { shader: '{"shader":"plasma"}' } }],
    });
    expect(bad.text).toMatch(/Unknown shader "plasma"/);
    await run(doc, "update_styles", { updates: [{ nodeIds: [board], styles: { shader: "" } }] });
    expect(doc.node(board)?.shader).toBeUndefined();
  });

  it("sets, reports and writes code for video fills", async () => {
    const { doc, board } = setup();
    const fill = { src: "https://example.com/clip.mp4", poster: "https://example.com/still.jpg", speed: 1.5 };
    const set = await run(doc, "update_styles", {
      updates: [{ nodeIds: [board], styles: { video: JSON.stringify(fill) } }],
    });
    expect(set.json).toMatchObject({ updates: [{ nodeId: board }] });
    expect(doc.node(board)?.video).toMatchObject({ src: fill.src, fit: "cover", loop: true, speed: 1.5 });

    const styles = await run(doc, "get_computed_styles", { nodeIds: [board] });
    const reported = (styles.json as { styles: Record<string, Record<string, string>> }).styles[board];
    expect(reported?.isolation).toBe("isolate");
    expect(JSON.parse(reported?.video ?? "{}")).toMatchObject({ src: fill.src, poster: fill.poster });

    const jsx = await run(doc, "get_jsx", { nodeId: board, format: "inline-styles" });
    expect(jsx.text).toContain("<video\n");
    expect(jsx.text).toContain(`src={"${fill.src}"}`);
    expect(jsx.text).not.toContain("video:");

    const bad = await run(doc, "update_styles", {
      updates: [{ nodeIds: [board], styles: { video: '{"src":"https://example.com/a.mp4","fit":"stretch"}' } }],
    });
    expect(bad.text).toMatch(/fit is one of cover, contain, fill/);
    await run(doc, "update_styles", { updates: [{ nodeIds: [board], styles: { video: "" } }] });
    expect(doc.node(board)?.video).toBeUndefined();
  });

  it("inserts library icons as unmodified SVG layers, and says which names are close", async () => {
    const { doc, board } = setup();
    doc.updateStyles(board, { display: "flex" });
    const placed = await run(doc, "insert_icon", {
      name: "arrow-right",
      parentId: board,
      size: 20,
      color: "var(--color-accent)",
      layerName: "Next",
    });
    const entry = placed.json as { id: string; name: string; icon: { reactComponent: string } };
    expect(entry).toMatchObject({ name: "Next", icon: { reactComponent: "ArrowRight" } });
    const node = doc.requireNode(entry.id);
    expect(node).toMatchObject({ type: "svg", parentId: board });
    expect(node.styles).toMatchObject({ width: "20px", height: "20px", color: "var(--color-accent)" });
    expect(node.styles.position).toBeUndefined();
    const jsx = await run(doc, "get_jsx", { nodeId: board, format: "inline-styles" });
    expect(jsx.text).toContain("<ArrowRight size={20}");

    const huge = await run(doc, "insert_icon", { name: "home-01", set: "hugeicons", parentId: board, x: 4, y: 8 });
    expect(doc.requireNode((huge.json as { id: string }).id).styles).toMatchObject({
      position: "absolute",
      left: "4px",
    });

    const missing = await run(doc, "insert_icon", { name: "arow-right", parentId: board });
    expect(missing.text).toMatch(/Icon not found in Lucide: "arow-right"/);
  });

  it("hands video exports over with their duration and the page colour, and refuses mixed-up formats", async () => {
    const { doc, board, pageId } = setup();
    doc.setPageBackground(pageId, "#101012");
    const video = await run(doc, "export", {
      type: "video",
      nodes: {
        [board]: [
          { format: "webm", scale: "1x", durationSeconds: 4 },
          { format: "png", scale: "1x" },
        ],
      },
    });
    expect(video.outcome.job).toMatchObject({
      kind: "export",
      items: [{ nodeId: board, format: "webm", scale: "1x", durationSeconds: 4, background: "#101012" }],
      errors: [{ nodeId: board, error: "Video exports are mp4, webm or gif, not png." }],
    });
    const plain = await run(doc, "export", { type: "video", nodes: { [board]: [] } });
    expect(plain.outcome.job).toMatchObject({ items: [{ nodeId: board, format: "mp4", scale: "1x" }] });
    const gif = await run(doc, "export", { type: "video", nodes: { [board]: [{ format: "gif", scale: "0.5x" }] } });
    expect(gif.outcome.job).toMatchObject({ items: [{ nodeId: board, format: "gif", background: "#101012" }] });
    const image = await run(doc, "export", { nodes: { [board]: [{ format: "mp4", scale: "1x" }] } });
    expect(image.outcome.job).toMatchObject({
      items: [],
      errors: [{ nodeId: board, error: 'Export mp4 with type "video".' }],
    });
  });
});

describe("a room near its memory limit", () => {
  // Stands in for a page full of layers: entries in the nodes map, on a page no tool here reads.
  function fill(ydoc: Y.Doc, count: number) {
    const nodes = ydoc.getMap("nodes");
    ydoc.transact(() => {
      for (let i = 0; nodes.size < count; i++) {
        const node = new Y.Map<unknown>();
        node.set("pageId", "filler");
        nodes.set(`filler${i}`, node);
      }
    });
  }

  it(
    "refuses tools that add layers past the limit, saying what to do instead",
    async () => {
      const { ydoc, doc, board } = setup();
      fill(ydoc, ROOM_LAYER_LIMIT);
      for (const [tool, args] of [
        ["write_html", { html: "<div>more</div>", targetNodeId: board, mode: "insert-children" }],
        ["create_artboard", { name: "Another" }],
        ["duplicate_nodes", { nodes: [{ id: board }] }],
      ] as const) {
        const refused = await run(doc, tool, args);
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(/holds 12,000 layers.*another page \(create_page\)/);
      }
      expect(doc.nodesMap.size).toBe(ROOM_LAYER_LIMIT);
    },
    FILL_TIMEOUT_MS,
  );

  it("still lets the agent read, restyle and delete, so it can make room", async () => {
    const { ydoc, doc, board } = setup();
    fill(ydoc, ROOM_LAYER_LIMIT + 5);
    expect((await run(doc, "get_basic_info", {})).isError).toBe(false);
    expect(
      (await run(doc, "update_styles", { updates: [{ nodeIds: [board], styles: { opacity: 0.5 } }] })).isError,
    ).toBe(false);
    expect((await run(doc, "delete_nodes", { nodeIds: [board] })).isError).toBe(false);
  });

  it(
    "takes new layers below the limit",
    async () => {
      const { ydoc, doc, board } = setup();
      fill(ydoc, ROOM_LAYER_LIMIT - 10);
      const wrote = await run(doc, "write_html", {
        html: "<div>fits</div>",
        targetNodeId: board,
        mode: "insert-children",
      });
      expect(wrote.isError).toBe(false);
      expect(roomFull(doc)).toBeNull();
    },
    FILL_TIMEOUT_MS,
  );

  it("names a page or a file by the room it is", () => {
    expect(roomFull({ nodesMap: { size: ROOM_LAYER_LIMIT }, pageId: "p1" })).toMatch(/^This page/);
    expect(roomFull({ nodesMap: { size: ROOM_LAYER_LIMIT }, pageId: null })).toMatch(/^This file/);
  });
});
