import { CanvasDoc, type Page } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { type IndexHit, searchFile, searchPaged, snippetOf } from "./search";

function file() {
  const doc = new CanvasDoc();
  const home = doc.createPage("Home");
  const about = doc.createPage("About");
  const hero = doc.createNode({ type: "frame", name: "Hero", styles: {} }, { parentId: null, pageId: home });
  doc.createNode({ type: "text", text: "Design incredible things", styles: {} }, { parentId: hero });
  doc.createNode({ type: "rectangle", name: "Design swatch", styles: {} }, { parentId: hero });
  const team = doc.createNode({ type: "frame", name: "Team", styles: {} }, { parentId: null, pageId: about });
  doc.createNode(
    { type: "text", name: "Caption", text: "Made by a small design team", styles: {} },
    { parentId: team },
  );
  return doc;
}

const run = (doc: CanvasDoc, query: string) =>
  searchFile(doc.pages(), doc.allNodes(), (parent, page) => doc.childIds(parent, page), query);

describe("search in file", () => {
  it("finds names and text on every page, grouped by page, case-insensitively", () => {
    const { groups, total } = run(file(), "DESIGN");
    expect(total).toBe(3);
    expect(groups.map((group) => group.page.name)).toEqual(["Home", "About"]);
    const [home, about] = groups;
    expect(home?.hits.map((hit) => [hit.field, hit.name, hit.artboard])).toEqual([
      ["text", "Design incredible things", "Hero"],
      ["name", "Design swatch", "Hero"],
    ]);
    expect(about?.hits[0]).toMatchObject({ field: "text", name: "Caption", artboard: "Team" });
  });

  it("finds nothing for an empty query", () => {
    expect(run(file(), "   ")).toEqual({ groups: [], total: 0 });
  });

  it("cuts long text around the hit", () => {
    const text = `${"a ".repeat(40)}needle${" b".repeat(60)}`;
    const snippet = snippetOf(text, "NEEDLE");
    expect(snippet?.hit).toBe("needle");
    expect(snippet?.before.startsWith("…")).toBe(true);
    expect(snippet?.after.endsWith("…")).toBe(true);
    expect(snippetOf("nothing here", "needle")).toBeNull();
  });
});

describe("search in a file stored per page", () => {
  /** Home is loaded in the browser; About only answers through the shell's index. */
  function split() {
    const doc = file();
    const [home, about] = doc.pages() as [Page, Page];
    const loaded = [
      {
        pageId: home.id,
        nodes: doc.allNodes().filter((node) => node.pageId === home.id),
        childIds: (parent: string | null, page: string) => doc.childIds(parent, page),
      },
    ];
    const nodeOn = (pageId: string, name: string) =>
      doc.allNodes().find((node) => node.pageId === pageId && (node.name === name || node.text === name));
    return { doc, home, about, loaded, nodeOn };
  }

  it("merges live hits on loaded pages with the index's for the rest, in page order", () => {
    const { doc, about, loaded, nodeOn } = split();
    const caption = nodeOn(about.id, "Caption");
    const index: IndexHit[] = [
      { nodeId: caption?.id ?? "", pageId: about.id, name: "Caption", text: "Made by a small design team" },
    ];
    const { groups, total } = searchPaged(doc.pages(), loaded, index, "design");
    expect(total).toBe(3);
    expect(groups.map((group) => group.page.name)).toEqual(["Home", "About"]);
    expect(groups[1]?.hits).toEqual([
      {
        id: caption?.id,
        pageId: about.id,
        name: "Caption",
        type: "text",
        field: "text",
        snippet: { before: "Made by a small ", hit: "design", after: " team" },
        artboard: null,
      },
    ]);
    // Same as searching the whole file, but for what only the doc knows (the artboard).
    const whole = run(doc, "design");
    expect(groups[0]?.hits).toEqual(whole.groups[0]?.hits);
  });

  it("answers a loaded page from its doc alone, ignoring its index rows, which can be stale", () => {
    const { doc, home, loaded } = split();
    const stale: IndexHit[] = [
      { nodeId: "gone", pageId: home.id, name: "Design that was deleted", text: "" },
      { nodeId: "gone", pageId: home.id, name: "Design that was deleted", text: "" },
    ];
    const { groups, total } = searchPaged(doc.pages(), loaded, stale, "design");
    expect(total).toBe(2);
    expect(groups[0]?.hits.map((hit) => hit.id)).not.toContain("gone");
  });

  it("drops index rows that don't match, and an index hit found twice", () => {
    const { doc, about, loaded } = split();
    const index: IndexHit[] = [
      { nodeId: "a", pageId: about.id, name: "Team", text: "" },
      { nodeId: "b", pageId: about.id, name: "Design notes", text: "" },
      { nodeId: "b", pageId: about.id, name: "Design notes", text: "" },
    ];
    const { groups } = searchPaged(doc.pages(), loaded, index, "design");
    expect(groups[1]?.hits.map((hit) => [hit.id, hit.field, hit.type])).toEqual([["b", "name", null]]);
    expect(searchPaged(doc.pages(), loaded, index, "  ")).toEqual({ groups: [], total: 0 });
  });
});
