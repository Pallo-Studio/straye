import { CanvasDoc } from "@straye/doc";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { type RoomCall, runRoomTool } from "./room-tools";
import { TOOL_DEFINITIONS } from "./tool-definitions";
import { validateArgs } from "./validate";

// The SEO tools (seo-tools.ts) against a real doc, through runRoomTool as the room runs them.

function setup() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: { userId: "agent:key1" } });
  const pageId = doc.ensurePage();
  const board = doc.createArtboard(pageId, { name: "Home", styles: { width: 1440, height: 900 } });
  const [title, image, link] = doc.writeHtml(
    `<h1>Sites that ship</h1><img src="/api/assets/a.png" style="width:200px;height:100px"><a style="padding:4px">Click here</a>`,
    { parentId: board },
  ) as [string, string, string];
  return { doc, pageId, board, title, image, link };
}

async function run(doc: CanvasDoc, tool: string, args: Record<string, unknown>, focus: RoomCall["focus"] = null) {
  const outcome = await runRoomTool(doc, {
    tool,
    args: { fileId: "file1", ...args },
    file: { id: "file1", name: "Demo" },
    focus,
    origin: "https://canvas.test",
  });
  const body = outcome.result?.content[0];
  const text = body?.type === "text" ? body.text : "";
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  // biome-ignore lint/suspicious/noExplicitAny: results are read loosely, field by field.
  return { outcome, text, json: json as Record<string, any> | null, isError: !!outcome.result?.isError };
}

const schema = (name: string) => TOOL_DEFINITIONS.find((tool) => tool.name === name)?.inputSchema ?? {};

afterEach(() => vi.unstubAllEnvs());

describe("SEO tool schemas", () => {
  it("are listed with the core tools and accept real calls", () => {
    const names = TOOL_DEFINITIONS.map((tool) => tool.name);
    for (const name of ["get_page_seo", "set_page_seo", "set_semantics", "audit_page"]) expect(names).toContain(name);
    const F = "file1";
    expect(
      validateArgs(schema("set_semantics"), {
        fileId: F,
        updates: [{ nodeIds: ["a"], semantics: { tag: "h1", href: null } }],
      }),
    ).toEqual([]);
    expect(
      validateArgs(schema("set_page_seo"), {
        fileId: F,
        nodeId: "a",
        seo: {
          title: "T",
          socialImage: { url: "https://x/og.png", width: 1200, height: 630 },
          jsonLd: [{ preset: "Custom", json: { "@type": "Thing" } }],
        },
        addJsonLdPresets: ["Organization"],
      }),
    ).toEqual([]);
    expect(validateArgs(schema("audit_page"), { fileId: F, minSeverity: "warning" })).toEqual([]);
    expect(validateArgs(schema("get_jsx"), { fileId: F, nodeId: "a", metadata: "next" })).toEqual([]);
  });

  it("refuse bad shapes before anything runs", () => {
    expect(
      validateArgs(schema("set_semantics"), { fileId: "f", updates: [{ nodeIds: ["a"], semantics: { tag: "table" } }] })
        .length,
    ).toBeGreaterThan(0);
    expect(
      validateArgs(schema("set_semantics"), { fileId: "f", updates: [{ nodeIds: [], semantics: {} }] }).length,
    ).toBeGreaterThan(0);
    expect(
      validateArgs(schema("set_page_seo"), { fileId: "f", nodeId: "a", seo: { keywords: "x" } }).length,
    ).toBeGreaterThan(0);
    expect(
      validateArgs(schema("set_page_seo"), { fileId: "f", nodeId: "a", addJsonLdPresets: ["Recipe"] }).length,
    ).toBeGreaterThan(0);
    expect(validateArgs(schema("audit_page"), { fileId: "f", minSeverity: "fatal" }).length).toBeGreaterThan(0);
  });
});

describe("set_semantics", () => {
  it("sets tags and attributes, reports what the code writes, and clears with null", async () => {
    const { doc, image, link } = setup();
    const result = await run(doc, "set_semantics", {
      updates: [
        { nodeIds: [image], semantics: { alt: "The team", loading: "lazy" } },
        { nodeIds: [link], semantics: { href: "/pricing", ariaLabel: "See pricing" } },
      ],
    });
    expect(result.isError).toBe(false);
    expect(result.outcome.wrote).toBe(true);
    const [img, a] = result.json?.updated ?? [];
    expect(img).toMatchObject({ semantics: { tag: "img", alt: "The team", loading: "lazy" }, htmlTag: "img" });
    expect(img.htmlAttributes.src).toBe("/api/assets/a.png");
    expect(a).toMatchObject({ htmlTag: "a", htmlAttributes: { href: "/pricing", "aria-label": "See pricing" } });
    const cleared = await run(doc, "set_semantics", { updates: [{ nodeIds: [link], semantics: { ariaLabel: null } }] });
    expect(cleared.json?.updated[0].semantics).toEqual({ tag: "a", href: "/pricing" });
  });

  it("reports per node errors and refuses when nothing changed", async () => {
    const { doc, title } = setup();
    const partial = await run(doc, "set_semantics", {
      updates: [{ nodeIds: [title, "nope"], semantics: { tag: "h2" } }],
    });
    expect(partial.json?.updated).toHaveLength(1);
    expect(partial.json?.errors[0]).toMatchObject({ nodeId: "nope" });
    const refused = await run(doc, "set_semantics", { updates: [{ nodeIds: [title], semantics: { tag: "img" } }] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/can't be <img>/);
  });
});

describe("page SEO", () => {
  it("sets, merges and reads page SEO from any layer in the page, with the head it makes", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://convex.test");
    const { doc, board, title } = setup();
    const set = await run(doc, "set_page_seo", {
      nodeId: title,
      seo: {
        title: "Northwind, websites for founders in a hurry",
        description: "Short.",
        socialImage: { url: "/assets/og.png", width: 1200, height: 630 },
      },
      addJsonLdPresets: ["Organization", "WebSite"],
    });
    expect(set.isError).toBe(false);
    expect(set.json?.frameId).toBe(board);
    expect(set.json?.seo.jsonLd.map((block: { preset: string }) => block.preset)).toEqual(["Organization", "WebSite"]);
    // The presets start from example.com while the page has no address of its own, and the agent is told so.
    expect(set.json?.findings.map((finding: { rule: string }) => finding.rule)).toEqual([
      "description-length",
      "json-ld-sample",
      "lang-missing",
    ]);
    const got = await run(doc, "get_page_seo", { nodeId: board });
    expect(got.json?.path).toBe("/");
    expect(got.json?.head).toContain("<title>Northwind, websites for founders in a hurry</title>");
    expect(got.json?.head).toContain('<meta property="og:image" content="https://convex.test/assets/og.png">');
    expect(got.json?.head).toContain('"@type":"Organization"');
    await run(doc, "set_page_seo", { nodeId: board, seo: { description: null, lang: "en" } });
    expect(doc.node(board)?.seo).toMatchObject({ lang: "en" });
    expect(doc.node(board)?.seo?.description).toBeUndefined();
  });

  it("refuses bad values with what is wrong", async () => {
    const { doc, board } = setup();
    const bad = await run(doc, "set_page_seo", { nodeId: board, seo: { canonical: "/home" } });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/full URL/);
    const json = await run(doc, "set_page_seo", { nodeId: board, seo: { jsonLd: [{ json: "{oops" }] } });
    expect(json.text).toMatch(/not valid JSON/);
  });
});

describe("audit_page", () => {
  it("finds problems with the layer to fix, then passes once they are fixed", async () => {
    const { doc, board, image, link } = setup();
    const first = await run(doc, "audit_page", { nodeId: image, minSeverity: "warning" });
    const rules = first.json?.findings.map((finding: { rule: string }) => finding.rule);
    expect(rules).toEqual(
      expect.arrayContaining([
        "img-alt",
        "link-text",
        "link-href",
        "title-missing",
        "description-missing",
        "social-image",
        "lang-missing",
      ]),
    );
    expect(first.json?.findings.find((finding: { rule: string }) => finding.rule === "img-alt").nodeId).toBe(image);
    expect(first.json?.skipped).toEqual([{ rule: "tap-target", reason: expect.any(String) }]);

    await run(doc, "set_semantics", {
      updates: [
        { nodeIds: [image], semantics: { alt: "The team at work" } },
        { nodeIds: [link], semantics: { href: "/pricing" } },
      ],
    });
    doc.setText(link, "See pricing");
    await run(doc, "set_page_seo", {
      nodeId: board,
      seo: {
        title: "Northwind, websites for founders in a hurry",
        description: "Northwind designs and builds marketing sites for early stage founders, from sketch to launch.",
        lang: "en",
        socialImage: { url: "https://n.studio/og.png" },
      },
    });
    const after = await run(doc, "audit_page", { nodeId: board, minSeverity: "warning" });
    expect(after.json?.findings).toEqual([]);
    expect(after.json?.summary.errors).toBe(0);
  });

  it("audits the selection's page when no node is named", async () => {
    const { doc, board, title, pageId } = setup();
    const result = await run(doc, "audit_page", {}, { pageId, selection: [title] });
    expect(result.json?.frameId).toBe(board);
  });
});

describe("get_jsx with metadata", () => {
  it("writes a Next.js or TanStack Start page module with the page head", async () => {
    const { doc, board, title } = setup();
    await run(doc, "set_page_seo", { nodeId: board, seo: { title: "Northwind home page, sites that ship fast" } });
    const next = await run(doc, "get_jsx", { nodeId: title, metadata: "next" });
    expect(next.text).toContain("export const metadata: Metadata = {");
    expect(next.text).toContain('title: "Northwind home page, sites that ship fast",');
    expect(next.text).toContain("export default function Page() {");
    expect(next.text).toContain("<h1");
    const tanstack = await run(doc, "get_jsx", { nodeId: board, metadata: "tanstack", format: "inline-styles" });
    expect(tanstack.text).toContain('export const Route = createFileRoute("/")({');
    expect(tanstack.text).toContain("head: () => ({");
  });
});

describe("social image from a frame", () => {
  it("writes the rest and leaves the frame to Browser Rendering, then takes the rendered image", async () => {
    const { doc, pageId, board } = setup();
    const card = doc.createArtboard(pageId, {
      name: "OG card",
      styles: { left: 2000, top: 0, width: 1200, height: 630 },
    });
    expect(
      validateArgs(schema("set_page_seo"), {
        fileId: "file1",
        nodeId: board,
        seo: { title: "Home, sites that ship", socialImage: { frameId: card, alt: "The card" } },
      }),
    ).toEqual([]);
    const { outcome } = await run(doc, "set_page_seo", {
      nodeId: board,
      seo: { title: "Home, sites that ship", socialImage: { frameId: card, alt: "The card" } },
    });
    expect(outcome.result).toBeUndefined();
    expect(outcome.job).toEqual({ kind: "socialImage", pageId: board, sourceId: card, alt: "The card" });
    expect(doc.requireNode(board).seo?.title).toBe("Home, sites that ship");
    const bad = await run(doc, "set_page_seo", { nodeId: board, seo: { socialImage: { frameId: "nope" } } });
    expect(bad.isError).toBe(true);
    // The Worker stores the picture and sets it as the room would for an uploaded one.
    const stored = await run(doc, "set_page_seo", {
      nodeId: board,
      seo: { socialImage: { url: "/api/assets/assets/file1/0123456789abcdef01234567.png", frameId: card } },
    });
    expect(doc.requireNode(board).seo?.socialImage?.url).toBe("/api/assets/assets/file1/0123456789abcdef01234567.png");
    expect(stored.isError).toBe(false);
  });
});
