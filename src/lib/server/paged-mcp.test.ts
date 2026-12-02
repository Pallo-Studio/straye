import { CanvasDoc, createComponent, createInstance } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { pdfOrder, segmentShifts } from "./mcp/browser";
import { joinRenderHtml } from "./mcp/render-html";
import type { McpRoomCall } from "./mcp/room-rpc";
import { ROOM_LAYER_LIMIT, type RoomOutcome } from "./mcp/room-tools";
import { FakePagedFile } from "./paged-fakes";
import { globPrefix, mergeOutcomes, nodeIdsOf, renderGroups, routeCall, runPagedCall } from "./paged-mcp";

/** Tests that fill a page up to its layer limit: thousands of layers, slow on a busy machine. */
const FILL_TIMEOUT_MS = 30_000;

// The MCP server on a file stored per page, against an in-memory shell and page docs (paged-fakes.ts) that run the
// same page-ops.ts functions the rooms run.

/**
 * Three pages: Home (a Hero frame with a heading in Geist), Components (a Button main in Inter) and About (a Team
 * frame in Lora holding an instance of the Button), so mains and instances sit on different pages.
 */
function fixture() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  const home = doc.ensurePage();
  doc.renamePage(home, "Home");
  const components = doc.createPage("Components");
  const about = doc.createPage("About");
  doc.createTokens([{ name: "color-brand", type: "color", light: "#296FF0" }]);
  const [hero] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Hero",
        styles: { left: 0, top: 0, width: 800, height: 600, display: "flex" },
        children: [
          { type: "text", name: "Title", text: "Sign up today", styles: { fontFamily: "Geist", color: "#296FF0" } },
        ],
      },
    ],
    { parentId: null, pageId: home },
  ) as [string];
  const [buttonFrame] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Button",
        styles: { left: 0, top: 0, width: 120, height: 40, backgroundColor: "#ff0000" },
        children: [{ type: "text", name: "Label", text: "Sign in", styles: { fontFamily: "Inter" } }],
      },
    ],
    { parentId: null, pageId: components },
  ) as [string];
  const button = createComponent(doc, [buttonFrame], { name: "Button" });
  const [team] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Team",
        styles: { left: 0, top: 0, width: 600, height: 400 },
        children: [{ type: "text", name: "Bio", text: "About us", styles: { fontFamily: "Lora", color: "#ff0000" } }],
      },
    ],
    { parentId: null, pageId: about },
  ) as [string];
  const instance = createInstance(doc, button, { parentId: team });
  const title = doc.childIds(hero)[0] as string;
  const bio = doc.childIds(team)[0] as string;
  const file = FakePagedFile.from(doc);
  return { doc, file, home, components, about, hero, title, button, team, bio, instance };
}

function call(tool: string, args: Record<string, unknown>, focus: McpRoomCall["focus"] = null): McpRoomCall {
  return {
    tool,
    args,
    file: { id: "file1", name: "Demo" },
    focus,
    origin: "https://canvas.test",
    agent: { keyId: "key1", name: "Agent" },
  };
}

function json<T = Record<string, unknown>>(outcome: RoomOutcome): T {
  const content = outcome.result?.content[0];
  if (content?.type !== "text") throw new Error("Expected a text result.");
  return JSON.parse(content.text) as T;
}

const pageRooms = (file: FakePagedFile) =>
  file.visits.filter((visit) => visit.room.startsWith("page:")).map((visit) => visit.room);

describe("routing a call on a paged file", () => {
  const pages = ["home", "components", "about"];
  const index = new Map([
    ["hero", "home"],
    ["button", "components"],
    ["team", "about"],
  ]);
  const context = (focus: string | null = null) => ({
    pages,
    focus,
    locate: async (ids: string[]) =>
      new Map(ids.flatMap((id) => (index.has(id) ? [[id, index.get(id) as string]] : []))),
  });

  it("goes to the pageId argument first", async () => {
    const routing = await routeCall([], { pageId: "about" }, context("components"));
    expect(routing.fallback).toBe("about");
  });

  it("reads a page root's page from its id", async () => {
    const routing = await routeCall(["root_node_components"], {}, context("home"));
    expect(routing.pageOf.get("root_node_components")).toBe("components");
  });

  it("finds nodes through the shell's index, an instance's layers by the instance", async () => {
    const routing = await routeCall(["team", "button;label"], {}, context("home"));
    expect(Object.fromEntries(routing.pageOf)).toEqual({ team: "about", "button;label": "components" });
  });

  it("falls back to the page the person is looking at, then to the first page", async () => {
    expect((await routeCall([], {}, context("components"))).fallback).toBe("components");
    expect((await routeCall([], {}, context(null))).fallback).toBe("home");
    // A focus on a page the file no longer has counts for nothing.
    expect((await routeCall([], {}, context("gone"))).fallback).toBe("home");
  });

  it("splits ids across pages, unknown ones going where the call would go anyway", async () => {
    const routing = await routeCall(["hero", "team", "missing"], { pageId: "components" }, context("home"));
    expect(Object.fromEntries(routing.pageOf)).toEqual({ hero: "home", team: "about", missing: "components" });
  });

  it("reads the ids each tool names", () => {
    expect(nodeIdsOf("update_styles", { updates: [{ nodeIds: ["a", "b"] }, { nodeIds: ["c"] }] }, null)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(
      nodeIdsOf(
        "move_nodes",
        {
          moves: [
            { nodeId: "a", parentId: "root" },
            { nodeId: "b", after: "c" },
          ],
        },
        null,
      ),
    ).toEqual(["a", "b", "c"]);
    expect(nodeIdsOf("export", { nodes: { x: [], y: [] } }, null)).toEqual(["x", "y"]);
    expect(nodeIdsOf("get_selection", {}, { pageId: "p", selection: ["s"] })).toEqual(["s"]);
    expect(nodeIdsOf("write_html", { targetNodeId: "root_node_p" }, null)).toEqual(["root_node_p"]);
  });
});

describe("running a call on a paged file", () => {
  it("runs a call naming nodes on two pages once per page, one room at a time, and merges the answers", async () => {
    const { file, title, bio, home, about } = fixture();
    const outcome = await runPagedCall(
      file.host(),
      call("update_styles", { updates: [{ nodeIds: [bio, title], styles: { opacity: "0.5" } }] }),
    );
    expect(json(outcome)).toEqual({ updates: [{ nodeId: title }, { nodeId: bio }] });
    expect(pageRooms(file)).toEqual([`page:${home}`, `page:${about}`]);
    expect(file.maxOpen).toBe(1);
    expect(file.read(home).node(title)?.styles.opacity).toBe("0.5");
    expect(file.read(about).node(bio)?.styles.opacity).toBe("0.5");
  });

  it("writes each page's part in that page's own doc", async () => {
    const { file, home, about, title, bio } = fixture();
    await runPagedCall(
      file.host(),
      call("rename_nodes", {
        updates: [
          { nodeId: title, name: "Heading" },
          { nodeId: bio, name: "About text" },
        ],
      }),
    );
    expect(file.read(home).node(title)?.name).toBe("Heading");
    expect(file.read(about).node(bio)?.name).toBe("About text");
    expect(pageRooms(file)).toEqual([`page:${home}`, `page:${about}`]);
    expect(file.worked.map((each) => each.pageId)).toEqual([home, about]);
  });

  it("merges outcomes: lists joined, counts added, the first error standing for the call", () => {
    const header = { type: "text" as const, text: "h" };
    const a: RoomOutcome = {
      header,
      touched: ["x"],
      result: { content: [{ type: "text", text: '{"nodes":[1],"count":1}' }] },
    };
    const b: RoomOutcome = {
      header,
      touched: ["y"],
      result: { content: [{ type: "text", text: '{"nodes":[2],"count":1}' }] },
    };
    expect(json(mergeOutcomes([a, b]))).toEqual({ nodes: [1, 2], count: 2 });
    expect(mergeOutcomes([a, b]).touched).toEqual(["x", "y"]);
    const failed: RoomOutcome = {
      header,
      touched: [],
      result: { content: [{ type: "text", text: "Nope" }], isError: true },
    };
    expect(mergeOutcomes([a, failed]).result).toEqual(failed.result);
  });

  it("renames keyframes on every page, and imports write_html's under a free name when the file has its own", async () => {
    const { file, home, about, hero, team } = fixture();
    const own = "from { opacity: 0 }";
    await runPagedCall(file.host(), call("set_keyframes", { name: "rise", css: own }));
    await runPagedCall(file.host(), call("set_animation", { nodeIds: [hero, team], animations: [{ name: "rise" }] }));
    // write_html on About brings a different "rise": it comes in as rise-2, which only the new layer plays.
    const html = `<style>@keyframes rise { to { scale: 2 } }</style><div style="width: 10px; animation: rise 1s"></div>`;
    const wrote = json<{ createdNodes: { id: string }[]; keyframesRenamed: Record<string, string> }>(
      await runPagedCall(file.host(), call("write_html", { targetNodeId: team, mode: "insert-children", html })),
    );
    expect(wrote.keyframesRenamed).toEqual({ rise: "rise-2" });
    const made = wrote.createdNodes[0]?.id as string;
    const names = () => new CanvasDoc(new Y.Doc(), { shell: file.shell }).keyframes();
    expect(names()).toEqual([
      { name: "rise", css: "0% { opacity: 0; }" },
      { name: "rise-2", css: "100% { scale: 2; }" },
    ]);
    expect(file.read(about).node(made)?.animation?.[0]?.name).toBe("rise-2");
    expect(file.read(about).node(team)?.animation?.[0]?.name).toBe("rise");
    // A rename runs on the shell; each page's animations follow when the page next opens.
    await runPagedCall(file.host(), call("set_keyframes", { name: "rise", rename: "lift" }));
    for (const nodeId of [hero, team]) await runPagedCall(file.host(), call("get_node_info", { nodeId }));
    expect(file.shell.renames()).toMatchObject([{ from: "rise", to: "lift", kind: "keyframes" }]);
    expect(file.read(home).node(hero)?.animation?.[0]?.name).toBe("lift");
    expect(file.read(about).node(team)?.animation?.[0]?.name).toBe("lift");
    expect(file.read(about).node(made)?.animation?.[0]?.name).toBe("rise-2");
  });

  it("runs a shell tool on the shell without opening a page", async () => {
    const { file } = fixture();
    const outcome = await runPagedCall(file.host(), call("get_tokens", {}));
    expect(json(outcome)).toMatchObject({ tokens: [{ name: "--color-brand" }] });
    expect(pageRooms(file)).toEqual([]);
  });

  it("refuses a boolean of layers on two pages", async () => {
    const { file, title, bio } = fixture();
    await expect(
      runPagedCall(file.host(), call("boolean_nodes", { nodeIds: [title, bio], operation: "union" })),
    ).rejects.toThrow("Boolean layers need to be on the same page.");
  });
});

describe("whole-file tools on a paged file", () => {
  it("get_basic_info: the page's artboards and counts, with every page's fonts and the shell's pages and tokens", async () => {
    const { file, about, team, home, components } = fixture();
    const info = json<{
      pageId: string;
      artboards: { id: string }[];
      pages: { id: string; isActive: boolean }[];
      fontFamilies: string[];
      tokens: { items: { name: string }[] };
    }>(await runPagedCall(file.host(), call("get_basic_info", {}, { pageId: about, selection: [] })));
    expect(info.pageId).toBe(about);
    expect(info.artboards.map((board) => board.id)).toEqual([team]);
    expect(info.pages.map((page) => [page.id, page.isActive])).toEqual([
      [home, false],
      [components, false],
      [about, true],
    ]);
    expect(info.fontFamilies.sort()).toEqual(["Geist", "Inter", "Lora"]);
    expect(info.tokens.items.map((token) => token.name)).toEqual(["--color-brand"]);
    expect(pageRooms(file)).toEqual([`page:${about}`]);
  });

  it("find_nodes with no scope: every page in order, and a text search only the pages whose text can match", async () => {
    const { file, title, bio, home, about } = fixture();
    const red = json<{ nodes: { id: string }[]; count: number }>(
      await runPagedCall(file.host(), call("find_nodes", { filters: [{ styleName: "color", styleValue: "#ff0000" }] })),
    );
    expect(red.nodes.map((node) => node.id)).toEqual([bio]);
    expect(pageRooms(file)).toHaveLength(3);

    file.visits.length = 0;
    const signs = json<{ nodes: { id: string }[] }>(
      await runPagedCall(file.host(), call("find_nodes", { textValue: "Sign up*" })),
    );
    expect(signs.nodes.map((node) => node.id)).toEqual([title]);
    expect(pageRooms(file)).toEqual([`page:${home}`]);
    expect(globPrefix("*up")).toBeNull();
    expect(globPrefix("Sign*")).toBe("Sign");
    void about;
  });

  it("find_nodes stops at 200 matches across pages", async () => {
    const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
    const first = doc.ensurePage();
    const second = doc.createPage("Second");
    for (const pageId of [first, second])
      doc.insertSpecs(
        [
          {
            type: "frame",
            name: "Board",
            styles: { left: 0, top: 0, width: 100, height: 100 },
            children: Array.from({ length: 150 }, (_, i) => ({ type: "text" as const, text: `Item ${i}` })),
          },
        ],
        { parentId: null, pageId },
      );
    const file = FakePagedFile.from(doc);
    const found = json<{ count: number; truncated?: boolean }>(
      await runPagedCall(file.host(), call("find_nodes", { textValue: "Item*" })),
    );
    expect(found).toMatchObject({ count: 200, truncated: true });
  });

  it("list_components: every page's mains from the shell, counting instances on every page", async () => {
    const { file, button, components } = fixture();
    const listed = json<{ components: { componentId: string; pageId: string; instanceCount: number }[] }>(
      await runPagedCall(file.host(), call("list_components", {})),
    );
    expect(listed.components).toEqual([
      expect.objectContaining({ componentId: button, pageId: components, instanceCount: 1, name: "Button" }),
    ]);
    expect(pageRooms(file)).toEqual([]);
  });

  it("list_flows with no page reads each page in turn", async () => {
    const { file, home, components, about } = fixture();
    const flows = json<{ frames: { pageId: string }[]; count: number }>(
      await runPagedCall(file.host(), call("list_flows", {})),
    );
    expect(flows.frames.map((frame) => frame.pageId)).toEqual([home, components, about]);
    expect(flows.count).toBe(0);
  });
});

describe("moving and duplicating between pages", () => {
  it("moves a layer to another page with its id, target first, and the same call again leaves one copy", async () => {
    const { file, home, about, team, hero } = fixture();
    const moved = json<{ moves: { nodeId: string; parentId: string }[] }>(
      await runPagedCall(file.host(), call("move_nodes", { moves: [{ nodeId: team, parentId: `root_node_${home}` }] })),
    );
    expect(moved.moves).toEqual([{ nodeId: team, parentId: `root_node_${home}`, index: 1 }]);
    expect(file.read(home).childIds(null, home)).toEqual([hero, team]);
    expect(file.read(about).node(team)).toBeNull();
    const order = file.visits.filter((visit) => visit.room.startsWith("page:")).map((visit) => visit.what);
    expect(order).toEqual(["takeForMove", "receiveMove", "releaseMove"]);

    // Again: the shell now says it is on Home, so it is a move within Home, and nothing is copied.
    await runPagedCall(file.host(), call("move_nodes", { moves: [{ nodeId: team, parentId: `root_node_${home}` }] }));
    expect(file.read(home).childIds(null, home)).toEqual([hero, team]);
    expect(file.locate([team]).get(team)).toBe(home);
  });

  it("a move cut short after the target has the layer finishes when run again, without a second copy", async () => {
    const { file, home, about, team, instance } = fixture();
    file.failNextRelease = true;
    const first = json<{ errors?: { error: string }[] }>(
      await runPagedCall(file.host(), call("move_nodes", { moves: [{ nodeId: team, parentId: `root_node_${home}` }] })),
    );
    expect(first.errors?.[0]?.error).toBe("The room went away.");
    // Cut short: both pages have it, never neither.
    expect(file.read(home).node(team)).not.toBeNull();
    expect(file.read(about).node(team)).not.toBeNull();
    expect(file.moves.get(team)).toEqual({ from: about, to: home });
    // The shell noted the unfinished move: the same call lets go of the source first, then moves within Home.
    await runPagedCall(file.host(), call("move_nodes", { moves: [{ nodeId: team, parentId: `root_node_${home}` }] }));
    expect(file.moves.size).toBe(0);
    expect(file.read(about).node(team)).toBeNull();
    expect(
      file
        .read(home)
        .childIds(null, home)
        .filter((id) => id === team),
    ).toHaveLength(1);
    expect(file.read(home).node(instance)?.instance).toBeTruthy();
  });

  it("duplicates a layer onto another page once per operation, with a map of its layers", async () => {
    const { file, home, about, team, bio } = fixture();
    const result = json<{
      duplicatedNodes: { sourceId: string; newId: string; descendantIdMap: Record<string, string> }[];
    }>(
      await runPagedCall(
        file.host(),
        call("duplicate_nodes", { nodes: [{ id: team, parentId: `root_node_${home}` }] }),
      ),
    );
    const [copy] = result.duplicatedNodes;
    expect(copy?.sourceId).toBe(team);
    expect(file.read(home).node(copy?.newId as string)?.name).toBe("Team");
    expect(file.read(home).node(copy?.descendantIdMap[bio] as string)?.text).toBe("About us");
    expect(file.read(about).node(team)).not.toBeNull();

    // The target room asked twice for the same operation makes one copy.
    const host = file.host();
    const spec = await host.page(about).copyForDuplicate(team);
    const once = await host.page(home).receiveDuplicate("op-1", { spec: spec.spec, sourceId: team }, null);
    const twice = await host.page(home).receiveDuplicate("op-1", { spec: spec.spec, sourceId: team }, null);
    expect(twice.newId).toBe(once.newId);
    expect(file.read(home).childIds(null, home)).toHaveLength(3);
  });

  it(
    "refuses moves and duplicates onto a page that is full, leaving the layer where it was",
    async () => {
      const { file, home, about, team } = fixture();
      const nodes = file.pages.get(home)?.getMap("nodes");
      if (!nodes) throw new Error("home");
      for (let i = 0; nodes.size < ROOM_LAYER_LIMIT; i++) {
        const filler = new Y.Map<unknown>();
        filler.set("pageId", "filler");
        nodes.set(`filler${i}`, filler);
      }
      const moved = json<{ errors?: { error: string }[] }>(
        await runPagedCall(
          file.host(),
          call("move_nodes", { moves: [{ nodeId: team, parentId: `root_node_${home}` }] }),
        ),
      );
      expect(moved.errors?.[0]?.error).toMatch(/^This page holds 12,000 layers/);
      expect(file.read(about).node(team)).not.toBeNull();
      expect(file.read(home).node(team)).toBeNull();

      // A refusal from another page's room comes back as a ToolError, which the MCP handler answers as the tool's error.
      await expect(
        runPagedCall(file.host(), call("duplicate_nodes", { nodes: [{ id: team, parentId: `root_node_${home}` }] })),
      ).rejects.toThrow(/^This page holds 12,000 layers/);
      expect(nodes.size).toBe(ROOM_LAYER_LIMIT);
    },
    FILL_TIMEOUT_MS,
  );
});

describe("the combined PDF on a paged file", () => {
  it("collects every page's nodes into one job and draws them page by page, in the file's page order", async () => {
    const { file, hero, team, home, about } = fixture();
    const outcome = await runPagedCall(file.host(), call("export_combined_pdf", { nodeIds: [team, hero] }));
    expect(outcome.job).toEqual({ kind: "pdf", nodeIds: [team, hero], name: "Demo" });
    expect(renderGroups([team, hero], outcome)).toEqual([
      { pageId: home, nodeIds: [hero] },
      { pageId: about, nodeIds: [team] },
    ]);
  });

  it("stacks each page's drawing below the last, so the PDF reads page after page", () => {
    // Home's two artboards side by side, About's one at the same canvas position as Home's first.
    const home = [
      { id: "h1", rect: { x: 0, y: 0, width: 100, height: 100 } },
      { id: "h2", rect: { x: 200, y: 0, width: 100, height: 100 } },
    ];
    const about = [{ id: "a1", rect: { x: 0, y: -50, width: 100, height: 100 } }];
    const shifts = segmentShifts([
      { top: 0, bottom: 100 },
      { top: -50, bottom: 50 },
    ]);
    const placed = [
      ...home.map((entry) => ({ ...entry, rect: { ...entry.rect, y: entry.rect.y + (shifts[0] ?? 0) } })),
      ...about.map((entry) => ({ ...entry, rect: { ...entry.rect, y: entry.rect.y + (shifts[1] ?? 0) } })),
    ];
    expect(pdfOrder([...placed].reverse()).map((entry) => entry.id)).toEqual(["h1", "h2", "a1"]);
    expect(shifts[0]).toBe(0);
    expect((placed[2]?.rect.y ?? 0) - 100).toBeGreaterThan(0);
  });

  it("joins render pages into one, each page's drawing in its own part", () => {
    const page = (font: string, body: string) =>
      `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${font}"><style>\n#world {}\n</style></head><body><div id="world">${body}</div></body></html>`;
    const joined = joinRenderHtml([
      page("a.css", "<div>A</div>"),
      page("b.css", "<div>B</div>"),
      page("a.css", "<i>C</i>"),
    ]);
    expect(joined.match(/<link [^>]*>/g)).toEqual([
      '<link rel="stylesheet" href="a.css">',
      '<link rel="stylesheet" href="b.css">',
    ]);
    expect(joined).toContain(
      '<div data-straye-segment="0" style="position: absolute; left: 0; top: 0;"><div>A</div></div>',
    );
    expect(joined).toContain(
      '<div data-straye-segment="2" style="position: absolute; left: 0; top: 0;"><i>C</i></div>',
    );
    expect(joined.endsWith("</div></body></html>")).toBe(true);
  });
});

describe("tokens and libraries on a paged file", () => {
  it("renames a token in the shell, on its rename log, and each page follows when its room next opens it", async () => {
    const { file, title, bio, home, about } = fixture();
    await runPagedCall(
      file.host(),
      call("update_styles", { updates: [{ nodeIds: [title, bio], styles: { color: "var(--color-brand)" } }] }),
    );
    file.visits.length = 0;
    const renamed = await runPagedCall(
      file.host(),
      call("set_tokens", { tokens: [{ name: "--color-brand", newName: "--color-primary" }] }),
    );
    expect(json(renamed)).toMatchObject({ tokens: [{ result: "updated" }] });
    expect(pageRooms(file)).toEqual([]);
    expect(file.shell.renames().map((entry) => [entry.from, entry.to])).toEqual([["color-brand", "color-primary"]]);
    expect(file.shell.tokens().map((token) => token.name)).toEqual(["color-primary"]);
    // The next call on each page catches it up first.
    const styles = json<{ styles: Record<string, { color: string }> }>(
      await runPagedCall(file.host(), call("get_computed_styles", { nodeIds: [title, bio] })),
    );
    expect(file.read(home).node(title)?.styles.color).toBe("var(--color-primary)");
    expect(file.read(about).node(bio)?.styles.color).toBe("var(--color-primary)");
    expect(Object.keys(styles.styles)).toEqual([title, bio]);
  });

  it("detaches a library's instances on a page through that page's room, leaving other refs alone", async () => {
    const { file, instance, about, button } = fixture();
    expect(await file.detachOn(about, ["kit:other"])).toBe(0);
    expect(file.read(about).rawNode(instance)?.instance?.componentId).toBe(button);
    expect(await file.detachOn(about, [button])).toBe(1);
    expect(file.read(about).rawNode(instance)?.instance).toBeUndefined();
    // Its room republished the page: the shell no longer counts an instance there.
    expect(file.shell.pagesUsing([button])).toEqual([]);
  });
});

describe("comments on a paged file", () => {
  it("reads each pinned node in the room of its page", async () => {
    const { file, title, bio } = fixture();
    const { pagedCommentContext } = await import("./paged-mcp");
    const context = await pagedCommentContext(file.host(), [bio, title, "gone"], { keyId: "key1", name: "Agent" });
    expect(context.pages.map((page) => page.name)).toEqual(["Home", "Components", "About"]);
    expect(context.nodes).toEqual({
      [title]: { id: title, name: "Title", component: "Text" },
      [bio]: { id: bio, name: "Bio", component: "Text" },
      gone: null,
    });
  });
});
