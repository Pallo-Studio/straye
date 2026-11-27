import { describe, expect, it } from "vitest";
import {
  batches,
  indexDiff,
  indexPlan,
  likePattern,
  SEARCH_TEXT_CHARS,
  type SearchRow,
  type StoredIndexRow,
  searchRowOf,
} from "./page-index";

const nodes = new Map([
  ["frame", { id: "frame", name: "Hero", pageId: "p1" }],
  ["title", { id: "title", name: "Title", text: "Ship faster", pageId: "p1" }],
  ["moved", { id: "moved", name: "Moved", pageId: "p2" }],
]);
const page = { pageId: "p1", read: (id: string) => nodes.get(id) ?? null, ids: () => nodes.keys() };

describe("a page's index rows", () => {
  it("keep a node's name and its text, cut short", () => {
    expect(searchRowOf({ id: "t", name: "Body", text: "x".repeat(2_000) })).toEqual({
      nodeId: "t",
      name: "Body",
      text: "x".repeat(SEARCH_TEXT_CHARS),
    });
    expect(searchRowOf({ id: "f", name: "Frame" })).toEqual({ nodeId: "f", name: "Frame", text: "" });
  });

  it("list every node on the page after a load", () => {
    expect(indexDiff("all", page)).toEqual({
      full: true,
      rows: [
        { nodeId: "frame", name: "Hero", text: "" },
        { nodeId: "title", name: "Title", text: "Ship faster" },
      ],
      removed: [],
    });
  });

  it("send only what changed, removing what left the page or was deleted", () => {
    expect(indexDiff(["title", "gone", "moved", "title"], page)).toEqual({
      full: false,
      rows: [{ nodeId: "title", name: "Title", text: "Ship faster" }],
      removed: ["gone", "moved"],
    });
  });
});

describe("the shell's index writes", () => {
  const stored = (rows: [string, StoredIndexRow][]) => new Map(rows);
  const here = (name: string, text = ""): StoredIndexRow => ({ pageId: "p1", name, text });

  it("write nothing when a full republish finds the page as the shell has it", () => {
    // 7,500 layers: before, this cleared the page and wrote every row back, about 60,000 billed rows a publish.
    const rows: SearchRow[] = Array.from({ length: 7_500 }, (_, i) => ({
      nodeId: `n${i}`,
      name: `Layer ${i}`,
      text: "",
    }));
    const held = stored(rows.map((row) => [row.nodeId, here(row.name, row.text)]));
    expect(indexPlan("p1", { full: true, rows, removed: [] }, held)).toEqual({ pages: [], search: [], remove: [] });
  });

  it("write only the changed, new and gone rows of a full republish", () => {
    const plan = indexPlan(
      "p1",
      {
        full: true,
        rows: [
          { nodeId: "same", name: "Same", text: "hi" },
          { nodeId: "renamed", name: "New name", text: "" },
          { nodeId: "retyped", name: "Text", text: "new words" },
          { nodeId: "added", name: "Added", text: "" },
          { nodeId: "unsearched", name: "No search row", text: "" },
        ],
        removed: [],
      },
      stored([
        ["same", here("Same", "hi")],
        ["renamed", here("Old name")],
        ["retyped", here("Text", "old words")],
        ["unsearched", { pageId: "p1", name: null, text: null }],
        ["gone", here("Deleted while the room was asleep")],
      ]),
    );
    expect(plan.pages).toEqual(["added"]);
    expect(plan.search.map((row) => row.nodeId)).toEqual(["renamed", "retyped", "added", "unsearched"]);
    expect(plan.remove).toEqual(["gone"]);
  });

  it("move a node here from another page, page and search row both", () => {
    const plan = indexPlan(
      "p1",
      { full: false, rows: [{ nodeId: "moved", name: "M", text: "" }], removed: [] },
      stored([["moved", { pageId: "p2", name: "M", text: "" }]]),
    );
    expect(plan).toEqual({ pages: ["moved"], search: [{ nodeId: "moved", name: "M", text: "" }], remove: [] });
  });

  it("remove a node only while the shell still has it on this page", () => {
    const plan = indexPlan(
      "p1",
      { full: false, rows: [], removed: ["deleted", "moved", "unknown", "deleted"] },
      stored([
        ["deleted", here("D")],
        ["moved", { pageId: "p2", name: "M", text: "" }],
      ]),
    );
    expect(plan).toEqual({ pages: [], search: [], remove: ["deleted"] });
  });

  it("never touch another page's rows on a full republish", () => {
    const plan = indexPlan(
      "p1",
      { full: true, rows: [], removed: [] },
      stored([["elsewhere", { pageId: "p2", name: "E", text: "" }]]),
    );
    expect(plan.remove).toEqual([]);
  });

  it("write nothing for an edit that left a node's name and text alone", () => {
    const plan = indexPlan(
      "p1",
      { full: false, rows: [{ nodeId: "a", name: "A", text: "x" }], removed: [] },
      stored([["a", here("A", "x")]]),
    );
    expect(plan).toEqual({ pages: [], search: [], remove: [] });
  });
});

describe("search and lookups", () => {
  it("match anywhere, with LIKE's own characters taken literally", () => {
    expect(likePattern("  hero ")).toBe("%hero%");
    expect(likePattern("50%_off\\")).toBe("%50\\%\\_off\\\\%");
    expect(likePattern("   ")).toBeNull();
  });

  it("bind at most a hundred ids a statement", () => {
    const ids = Array.from({ length: 250 }, (_, i) => String(i));
    expect(batches(ids).map((batch) => batch.length)).toEqual([100, 100, 50]);
    expect(batches([])).toEqual([]);
  });
});
