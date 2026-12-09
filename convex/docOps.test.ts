import { CanvasDoc, ShellDoc } from "@straye/doc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { McpRoomCall } from "../src/lib/server/mcp/room-rpc";
import type { RoomOutcome } from "../src/lib/server/mcp/room-tools";
import type { DuplicateCopy } from "../src/lib/server/page-ops";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { joinParts } from "./lib/syncWire";
import { envForTests, setup, type T, team } from "./test.setup";

// The server-side doc operations (docOps.ts): the MCP tools on a file's docs in Convex, and the editor's versions,
// restore, search and detach, all on the same docs browsers sync.

const SECRET = "room-token-secret-for-tests";
const AGENT = { keyId: "key1", name: "Claude Code" };

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  for (const [name, value] of Object.entries({ ...envForTests, ROOM_TOKEN_SECRET: SECRET })) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = { "soren@straye.dev": "editor", "maya@fieldnote.app": "viewer" } as const;

async function file(t: T) {
  const { users } = await team(t, people);
  const fileId = (await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Live" })) as Id<"files">;
  const pass = async (email: keyof typeof people) => (await users[email].as.action(api.rooms.token, { fileId })).token;
  const outline = await op<{ pages: { id: string }[] }>(t, fileId, "outline");
  return {
    users,
    fileId,
    pageId: outline.pages[0]?.id as string,
    editor: await pass("soren@straye.dev"),
    viewer: await pass("maya@fieldnote.app"),
  };
}

/** One doc operation, as the Worker's host runs it (POST /docs/op runs the same action). */
async function op<R>(t: T, fileId: Id<"files">, name: string, args: Record<string, unknown> = {}): Promise<R> {
  const answer = JSON.parse(await t.action(internal.docOps.run, { fileId, op: name, args: JSON.stringify(args) })) as
    | { ok: true; result: R }
    | { ok: false; code: string; error: string };
  if (!answer.ok) throw new Error(`${answer.code}: ${answer.error}`);
  return answer.result;
}

function call(fileId: string, tool: string, args: Record<string, unknown>): McpRoomCall {
  return {
    tool,
    args,
    file: { id: fileId, name: "Live" },
    focus: null,
    origin: "https://app.straye.test",
    agent: AGENT,
  };
}

/** A tool on one page, as an agent. */
async function onPage(t: T, fileId: Id<"files">, pageId: string, tool: string, args: Record<string, unknown>) {
  return op<RoomOutcome>(t, fileId, "pageMcp", { pageId, call: call(fileId, tool, args) });
}

const parsed = (outcome: RoomOutcome) => {
  const first = outcome.result?.content[0] as { type: string; text: string } | undefined;
  return JSON.parse(first?.text ?? "null") as Record<string, unknown>;
};

/** Reads a doc the way a browser does: head, chunks, then updates after it. */
async function read(t: T, pass: string, doc: string): Promise<Y.Doc> {
  const ydoc = new Y.Doc();
  const head = await t.query(api.sync.head, { pass, doc });
  for (let seq = 0; seq < head.chunks; seq += 1) {
    const chunk = await t.query(api.sync.chunk, { pass, doc, gen: head.gen, seq });
    if (chunk) Y.applyUpdate(ydoc, new Uint8Array(chunk));
  }
  const { updates } = await t.query(api.sync.updates, { pass, doc, after: head.upTo });
  for (const update of joinParts(updates).complete) Y.applyUpdate(ydoc, update);
  return ydoc;
}

async function pageNames(t: T, pass: string, pageId: string): Promise<string[]> {
  const shell = new ShellDoc(await read(t, pass, "shell"));
  const page = new CanvasDoc(await read(t, pass, pageId), { shell, pageId });
  return page
    .allNodes()
    .map((node) => node.name)
    .sort();
}

const CARD =
  '<div layer-name="Card" style="width: 200px; height: 100px"><p layer-name="Greeting">Hello agent</p></div>';

describe("MCP tools on the docs in Convex", () => {
  it("writes HTML on a page as the agent, publishes it into the shell and indexes its nodes at once", async () => {
    const t = setup();
    const { fileId, pageId, viewer } = await file(t);
    const outcome = await onPage(t, fileId, pageId, "write_html", { targetNodeId: `root_node_${pageId}`, html: CARD });
    expect(outcome.wrote).toBe(true);
    const created = parsed(outcome).createdNodes as { id: string; name: string }[];
    expect(created.map((node) => node.name)).toEqual(["Card", "Greeting"]);

    // The browser reads the same doc, and the change is the agent's.
    expect(await pageNames(t, viewer, pageId)).toContain("Greeting");
    const rows = await t.run((ctx) =>
      ctx.db
        .query("docUpdates")
        .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", pageId))
        .collect(),
    );
    expect(rows.some((row) => row.by === "agent:key1" && !row.quiet)).toBe(true);

    // locate finds the new nodes through the node index without waiting for the sweep.
    const card = created[0]?.id as string;
    expect(await op(t, fileId, "locate", { nodeIds: [card, "nope"] })).toEqual({ [card]: pageId });
    // The shell's page meta lists the new frame.
    const shell = new ShellDoc(await read(t, viewer, "shell"));
    expect(shell.pageMeta(pageId)?.frames?.map((frame) => frame.name)).toContain("Card");
  });

  it("writes nothing for a tool that only reads, even on a doc with deletions", async () => {
    const t = setup();
    const { fileId, pageId } = await file(t);
    const outcome = await onPage(t, fileId, pageId, "write_html", { targetNodeId: `root_node_${pageId}`, html: CARD });
    const card = (parsed(outcome).createdNodes as { id: string }[])[0]?.id as string;
    await onPage(t, fileId, pageId, "write_html", { targetNodeId: card, mode: "replace", html: CARD });
    const count = () => t.run(async (ctx) => (await ctx.db.query("docUpdates").collect()).length);
    const before = await count();
    await onPage(t, fileId, pageId, "get_basic_info", {});
    await op(t, fileId, "shellMcp", { call: call(fileId, "get_tokens", {}) });
    await op(t, fileId, "commentContext", { pageId, nodeIds: [card] });
    expect(await count()).toBe(before);
  });

  it("refuses what a tool refuses, as a tool error", async () => {
    const t = setup();
    const { fileId, pageId } = await file(t);
    await expect(op(t, fileId, "takeForMove", { pageId, nodeId: `root_node_${pageId}` })).rejects.toThrow(
      /tool: Cannot move a page root node/,
    );
  });

  it("locates nodes only on pages the file still has", async () => {
    const t = setup();
    const { fileId, pageId } = await file(t);
    const outcome = await onPage(t, fileId, pageId, "write_html", { targetNodeId: `root_node_${pageId}`, html: CARD });
    const card = (parsed(outcome).createdNodes as { id: string }[])[0]?.id as string;
    // A row left behind by a page the file no longer lists.
    await t.mutation(internal.docStore.writeIndex, {
      fileId,
      pageId: "gonepage",
      upsert: [{ nodeId: "orphan", name: "Old", text: "" }],
      remove: [],
    });
    expect(await op(t, fileId, "locate", { nodeIds: [card, "orphan"] })).toEqual({ [card]: pageId });
  });

  it("duplicates onto another page once per operation, however often the call runs", async () => {
    const t = setup();
    const { fileId, pageId, viewer } = await file(t);
    await op(t, fileId, "shellMcp", { call: call(fileId, "create_page", { name: "Second" }) });
    const second = (await op<{ pages: { id: string }[] }>(t, fileId, "outline")).pages[1]?.id as string;
    expect(second).toBeTruthy();
    const outcome = await onPage(t, fileId, pageId, "write_html", { targetNodeId: `root_node_${pageId}`, html: CARD });
    const card = (parsed(outcome).createdNodes as { id: string }[])[0]?.id as string;

    const copy = await op<{ spec: unknown; subtree: string[] }>(t, fileId, "copyForDuplicate", {
      pageId,
      nodeId: card,
    });
    const receive = () =>
      op<DuplicateCopy>(t, fileId, "receiveDuplicate", {
        pageId: second,
        opId: "op1",
        copy: { spec: copy.spec, sourceId: card },
        parentId: null,
        agent: AGENT,
      });
    const first = await receive();
    const again = await receive();
    expect(again).toEqual(first);
    expect((await pageNames(t, viewer, second)).filter((name) => name === "Card")).toHaveLength(1);
  });

  it("keeps an agent's working indicator for the artboards it touched, until it finishes", async () => {
    const t = setup();
    const { fileId, pageId } = await file(t);
    await op(t, fileId, "working", { agent: AGENT, pageId, touched: ["a1", "a2"] });
    const row = async () => t.run((ctx) => ctx.db.query("agentPresence").first());
    expect(await row()).toMatchObject({ keyId: "key1", pageId, nodeIds: ["a1", "a2"] });
    await op(t, fileId, "working", { agent: AGENT, pageId, touched: [], release: ["a1"] });
    expect((await row())?.nodeIds).toEqual(["a2"]);
    await op(t, fileId, "working", { agent: AGENT, pageId, touched: [], release: "all" });
    expect(await row()).toBeNull();
  });

  it("writes an agent's indicator only when it changes, with one expiry job however many calls", async () => {
    const t = setup();
    const { fileId, pageId } = await file(t);
    const touch = (touched: string[], release?: string[]) =>
      t.mutation(internal.docOpsData.working, {
        fileId,
        agent: AGENT,
        pageId,
        touched,
        ...(release ? { release } : {}),
      });
    const row = () => t.run((ctx) => ctx.db.query("agentPresence").first());
    const jobs = () =>
      t.run(async (ctx) =>
        (await ctx.db.system.query("_scheduled_functions").collect()).filter(
          (job) => job.name.includes("expireWorking") && job.state.kind === "pending",
        ),
      );
    await touch(["a1"]);
    const first = await row();
    // Tool calls touching the same frame a moment later, two at once as agents send them: nothing written.
    vi.advanceTimersByTime(1_000);
    await Promise.all([touch(["a1"]), touch(["a1"])]);
    expect(await row()).toEqual(first);
    // A new frame is written at once.
    await touch(["a2"]);
    expect((await row())?.nodeIds).toEqual(["a1", "a2"]);
    // Once the expiry is closer than WORKING_MS, a touch pushes it out again.
    vi.advanceTimersByTime(6_000);
    const before = (await row())?.expiresAt as number;
    await touch(["a2"]);
    expect((await row())?.expiresAt).toBeGreaterThan(before);
    expect(await jobs()).toHaveLength(1);

    // The one job comes back while the agent is still working, and drops the row once it has run out.
    vi.advanceTimersByTime(40_000);
    await t.finishInProgressScheduledFunctions();
    expect(await row()).not.toBeNull();
    expect(await jobs()).toHaveLength(1);
    vi.advanceTimersByTime(10_000);
    await t.finishInProgressScheduledFunctions();
    expect(await row()).toBeNull();
    expect(await jobs()).toHaveLength(0);
  });

  it("notes moves between pages until they are cleared", async () => {
    const t = setup();
    const { fileId } = await file(t);
    await op(t, fileId, "noteMoves", { nodeIds: ["n1", "n2"], from: "p1", to: "p2" });
    expect(await op(t, fileId, "pendingMoves", { nodeIds: ["n1", "n3"] })).toEqual([
      { nodeId: "n1", from: "p1", to: "p2" },
    ]);
    await op(t, fileId, "clearMoves", { nodeIds: ["n1", "n2"] });
    expect(await op(t, fileId, "pendingMoves", { nodeIds: ["n1", "n2"] })).toEqual([]);
  });
});

describe("the editor's versions, search and detach", () => {
  it("names a version and reads it back with the room pass: the manifest, then one page", async () => {
    const t = setup();
    const { fileId, pageId, editor, viewer } = await file(t);
    await onPage(t, fileId, pageId, "write_html", { targetNodeId: `root_node_${pageId}`, html: CARD });
    await expect(t.action(api.docOps.nameVersion, { pass: viewer, name: "Nope" })).rejects.toThrow(/Viewers/);
    const saved = await t.action(api.docOps.nameVersion, { pass: editor, name: "  Client   review " });
    expect(saved?.key).toMatch(new RegExp(`^snapshots/${fileId}/\\d+-[a-f0-9]{16}\\.json$`));
    const version = await t.run((ctx) => ctx.db.get(saved?.versionId as Id<"versions">));
    expect(version?.name).toBe("Client review");

    const get = (query: string, pass = viewer) =>
      t.fetch(`/docs/version?${query}`, {
        headers: { Authorization: `Bearer ${pass}`, Origin: "https://app.straye.test" },
      });
    const key = encodeURIComponent(saved?.key as string);
    const manifest = await get(`key=${key}`);
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("Access-Control-Allow-Origin")).toBe("https://app.straye.test");
    const body = (await manifest.json()) as { format: number; pages: { id: string }[] };
    expect(body.format).toBe(2);
    expect(body.pages.map((page) => page.id)).toEqual([pageId]);
    const page = (await (await get(`key=${key}&page=${pageId}`)).json()) as { nodes: { name: string }[] };
    expect(page.nodes.map((node) => node.name).sort()).toEqual(["Card", "Greeting"]);
    // Another file's key, a bad pass, or no pass at all opens nothing.
    expect((await get(`key=${encodeURIComponent(`snapshots/other/1-0123456789abcdef.json`)}`)).status).toBe(404);
    expect((await get(`key=${key}`, `${viewer}x`)).status).toBe(401);
    expect((await t.fetch(`/docs/version?key=${key}`)).status).toBe(401);
  });

  it("restores a version page by page, after saving the file as it is as Before restore", async () => {
    const t = setup();
    const { fileId, pageId, editor, viewer } = await file(t);
    await onPage(t, fileId, pageId, "write_html", { targetNodeId: `root_node_${pageId}`, html: CARD });
    const saved = await t.action(api.docOps.nameVersion, { pass: editor, name: "With card" });
    const before = await pageNames(t, viewer, pageId);
    await onPage(t, fileId, pageId, "write_html", {
      targetNodeId: `root_node_${pageId}`,
      html: '<div layer-name="Later" style="width: 50px; height: 50px"></div>',
    });
    expect(await pageNames(t, viewer, pageId)).toContain("Later");

    await expect(t.action(api.docOps.restore, { pass: viewer, key: saved?.key as string })).rejects.toThrow(/Viewers/);
    await expect(t.action(api.docOps.restore, { pass: editor, key: "snapshots/other/1.json" })).rejects.toThrow(
      /isn't one of this file's versions/,
    );
    const result = await t.action(api.docOps.restore, { pass: editor, key: saved?.key as string });
    expect(result).toEqual({ pages: [pageId], missing: [] });
    expect(await pageNames(t, viewer, pageId)).toEqual(before);
    const names = (await t.run((ctx) => ctx.db.query("versions").collect())).map((row) => row.name);
    expect(names).toEqual(expect.arrayContaining(["With card", "Before restore"]));
  });

  it("searches layer names and text across the file with the room pass", async () => {
    const t = setup();
    const { fileId, pageId, viewer } = await file(t);
    await onPage(t, fileId, pageId, "write_html", { targetNodeId: `root_node_${pageId}`, html: CARD });
    const hits = await t.query(api.docOpsData.search, { pass: viewer, q: "hello" });
    expect(hits).toEqual([expect.objectContaining({ pageId, name: "Greeting", text: "Hello agent" })]);
    expect(await t.query(api.docOpsData.search, { pass: viewer, q: "card" })).toEqual([
      expect.objectContaining({ name: "Card" }),
    ]);
    expect(await t.query(api.docOpsData.search, { pass: viewer, q: "  " })).toEqual([]);
    expect(await op(t, fileId, "textPages", { prefix: "Hello" })).toEqual([pageId]);
    expect(await op(t, fileId, "textPages", { prefix: "Goodbye" })).toEqual([]);
  });

  it("detaches library instances on pages the editor hasn't loaded, for editors only", async () => {
    const t = setup();
    const { pageId, editor, viewer } = await file(t);
    await expect(t.action(api.docOps.detach, { pass: viewer, refs: ["lib:x"], pageIds: [pageId] })).rejects.toThrow(
      /Viewers/,
    );
    expect(await t.action(api.docOps.detach, { pass: editor, refs: ["lib:x"], pageIds: [pageId, "gone"] })).toEqual([
      { pageId, detached: 0 },
    ]);
  });
});
