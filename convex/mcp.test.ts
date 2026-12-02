import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { sha256Hex } from "./lib/crypto";
import { envForTests, setup, type T, team } from "./test.setup";

// Access keys as the MCP server sees them: checked by hash on every call, revocation immediate, the creator's
// role carried and narrowed, usage counted.

beforeEach(() => {
  for (const [name, value] of Object.entries({ ...envForTests, INTERNAL_API_SECRET: "internal" }))
    vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = {
  "tamsin@straye.dev": "admin",
  "soren@straye.dev": "editor",
  "maya@fieldnote.app": "viewer",
} as const;

async function keyFor(
  _t: T,
  as: { action: (fn: typeof api.accessKeys.create, args: { name: string }) => Promise<{ secret: string }> },
  name = "Laptop",
) {
  const { secret } = await as.action(api.accessKeys.create, { name });
  return { secret, hash: await sha256Hex(secret) };
}

/** One JSON-RPC message to POST /mcp on the Convex site, as an MCP client sends it; the answer may come as SSE. */
async function mcp(t: T, bearer: string | null, message: Record<string, unknown>) {
  const response = await t.fetch("/mcp", {
    method: "POST",
    headers: {
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "Mcp-Protocol-Version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...message }),
  });
  const text = await response.text();
  const data = text.trimStart().startsWith("{")
    ? text
    : (text
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5) ?? "null");
  // biome-ignore lint/suspicious/noExplicitAny: answers are read loosely, field by field.
  return { status: response.status, headers: response.headers, body: JSON.parse(data) as any };
}

/** A tools/call through /mcp; the result's text blocks parsed where they are JSON. */
async function call(t: T, bearer: string, name: string, args: Record<string, unknown>) {
  const answer = await mcp(t, bearer, { method: "tools/call", params: { name, arguments: args } });
  const result = answer.body.result as { content: { type: string; text?: string }[]; isError?: boolean };
  const texts = result.content.filter((block) => block.type === "text").map((block) => block.text ?? "");
  const parsed = texts.map((text) => {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  });
  return { isError: result.isError === true, texts, parsed };
}

describe("access keys for MCP", () => {
  it("act as their creator, with the creator's role", async () => {
    const t = setup();
    const { users } = await team(t, people);
    for (const [email, role] of Object.entries(people) as [keyof typeof people, string][]) {
      const { hash } = await keyFor(t, users[email].as);
      const who = await t.mutation(internal.mcp.identify, { hash, clientName: "claude-code" });
      expect(who).toMatchObject({ role, userId: users[email].userId, clientName: "claude-code", keyName: "Laptop" });
    }
  });

  it("stop working the moment they are revoked, and never work with a wrong key", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const { hash } = await keyFor(t, users["soren@straye.dev"].as);
    const [key] = await users["soren@straye.dev"].as.query(api.accessKeys.list, {});
    await users["soren@straye.dev"].as.mutation(api.accessKeys.revoke, { keyId: key?._id as never });
    await expect(t.mutation(internal.mcp.begin, { hash, tool: "get_basic_info" })).rejects.toThrow(/revoked/);
    await expect(t.mutation(internal.mcp.identify, { hash: await sha256Hex("pk_live_wrong") })).rejects.toThrow(
      /isn't valid/,
    );
  });

  it("narrow to the creator's current role, and stop when the creator leaves", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"];
    const { hash } = await keyFor(t, editor.as);
    await t.run((ctx) => ctx.db.patch(editor.memberId, { role: "viewer" }));
    expect((await t.mutation(internal.mcp.identify, { hash })).role).toBe("viewer");
    // Promoting the person back doesn't lift the key past the role it was made with.
    await t.run((ctx) => ctx.db.patch(editor.memberId, { role: "admin" }));
    expect((await t.mutation(internal.mcp.identify, { hash })).role).toBe("editor");
    await t.run((ctx) => ctx.db.delete(editor.memberId));
    await expect(t.mutation(internal.mcp.identify, { hash })).rejects.toThrow(/no longer on the team/);
  });

  it("refuse writes for a viewer's key", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const { hash } = await keyFor(t, users["maya@fieldnote.app"].as);
    await expect(t.mutation(internal.mcp.createFile, { hash, name: "Nope" })).rejects.toThrow(/viewer/);
  });

  it("put files an agent makes, clones or opens in the key owner's Recents, and no one else's", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"];
    const admin = users["tamsin@straye.dev"];
    const { hash } = await keyFor(t, editor.as);
    const recents = async (who: typeof editor) =>
      (await who.as.query(api.files.recents, {})).filter((file) => !file.isScratchpad).map((file) => file.name);

    const made = await t.mutation(internal.mcp.createFile, { hash, name: "Agent made" });
    await t.mutation(internal.mcp.createFile, { hash, cloneFileId: made.id });
    expect(await recents(editor)).toEqual(expect.arrayContaining(["Agent made", "Agent made copy"]));
    const theirs = await admin.as.mutation(api.files.create, { name: "Admin's" });
    expect(await recents(editor)).not.toContain("Admin's");
    await t.mutation(internal.mcp.openFile, { hash, fileId: theirs });
    expect((await recents(editor))[0]).toBe("Admin's");
    expect(await recents(admin)).not.toContain("Agent made");
  });

  it("count tool calls per key and for the week, and stamp last use", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const admin = users["tamsin@straye.dev"];
    const { hash } = await keyFor(t, admin.as);
    for (let i = 0; i < 3; i++) await t.mutation(internal.mcp.begin, { hash, tool: "get_basic_info" });
    expect(await admin.as.query(api.accessKeys.weeklyToolCalls, {})).toBe(3);
    const [key] = await admin.as.query(api.accessKeys.list, {});
    expect(key?.callCount).toBe(3);
    expect(key?.lastUsedAt).toBeTypeOf("number");
  });

  it("show members their own keys and admins everyone's; only admins revoke others' keys", async () => {
    const t = setup();
    const { users } = await team(t, people);
    await keyFor(t, users["soren@straye.dev"].as, "Soren CI");
    await keyFor(t, users["maya@fieldnote.app"].as, "Maya laptop");
    const mine = await users["maya@fieldnote.app"].as.query(api.accessKeys.list, {});
    expect(mine.map((key) => key.name)).toEqual(["Maya laptop"]);
    const all = await users["tamsin@straye.dev"].as.query(api.accessKeys.list, {});
    expect(all.map((key) => key.name).sort()).toEqual(["Maya laptop", "Soren CI"]);
    const sorens = all.find((key) => key.name === "Soren CI");
    await expect(
      users["maya@fieldnote.app"].as.mutation(api.accessKeys.revoke, { keyId: sorens?._id as never }),
    ).rejects.toThrow(/Only admins/);
    await users["tamsin@straye.dev"].as.mutation(api.accessKeys.revoke, { keyId: sorens?._id as never });
  });
});

describe("the /mcp HTTP action", () => {
  it("refuses a request without a bearer, or with one Convex doesn't know, with the OAuth challenge", async () => {
    const t = setup();
    const missing = await mcp(t, null, { method: "tools/list" });
    expect(missing.status).toBe(401);
    expect(missing.headers.get("WWW-Authenticate")).toMatch(
      /^Bearer realm="Straye", resource_metadata="https:\/\/[^"]+\/\.well-known\/oauth-protected-resource\/mcp"/,
    );
    expect(missing.headers.get("WWW-Authenticate")).not.toContain("invalid_token");
    expect(missing.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const wrong = await mcp(t, "pk_live_wrong", { method: "tools/list" });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
    expect(wrong.body.error.message).toMatch(/isn't valid/);
    const preflight = await t.fetch("/mcp", { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");
  });

  it("lists all 61 tools for an editor's key and only the read tools for a viewer's", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = await keyFor(t, users["soren@straye.dev"].as);
    const viewer = await keyFor(t, users["maya@fieldnote.app"].as);
    const init = await mcp(t, editor.secret, {
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "1" } },
    });
    expect(init.body.result.serverInfo).toMatchObject({ name: "straye" });
    const listed = await mcp(t, editor.secret, { method: "tools/list" });
    expect(listed.body.result.tools).toHaveLength(61);
    const read = await mcp(t, viewer.secret, { method: "tools/list" });
    const names = (read.body.result.tools as { name: string; annotations: { readOnlyHint?: boolean } }[]).map(
      (tool) => tool.annotations.readOnlyHint,
    );
    expect(names.length).toBeLessThan(61);
    expect(names.every(Boolean)).toBe(true);
    const refused = await call(t, viewer.secret, "create_file", { name: "Nope" });
    expect(refused).toMatchObject({ isError: true, texts: [expect.stringMatching(/belongs to a viewer/)] });
  });

  it("offers the Rive and Spline recipe as a prompt, the same text docs/agents/rive-spline.md has", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = await keyFor(t, users["soren@straye.dev"].as);
    const init = await mcp(t, editor.secret, {
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "1" } },
    });
    expect(init.body.result.capabilities).toMatchObject({ tools: {}, prompts: {} });
    const listed = await mcp(t, editor.secret, { method: "prompts/list" });
    expect(listed.body.result.prompts).toEqual([
      { name: "rive-spline", description: expect.stringMatching(/Rive and Spline/) },
    ]);
    const got = await mcp(t, editor.secret, { method: "prompts/get", params: { name: "rive-spline" } });
    const text = got.body.result.messages[0].content.text as string;
    expect(text).toBe(readFileSync(new URL("../docs/agents/rive-spline.md", import.meta.url), "utf8"));
    expect(text).toContain("http://127.0.0.1:9791/mcp");
    expect(text).toContain("https://mcp.spline.design/mcp");
    expect(text).toContain("Straye never holds Rive or Spline credentials");
    const guide = await call(t, editor.secret, "get_guide", { topic: "rive-spline" });
    expect(guide.texts.join("\n")).toContain("place_spline");
  });

  it("runs a write tool on the live docs as the agent, credited to its key", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"];
    const { secret, hash } = await keyFor(t, editor.as);
    const made = await call(t, secret, "create_file", { name: "From an agent" });
    expect(made.isError).toBe(false);
    const fileId = made.parsed[0].fileId as string;
    expect(made.parsed[0].url).toBe(`${envForTests.SITE_URL}/file/${fileId}`);
    const info = await call(t, secret, "get_basic_info", { fileId });
    const rootNodeId = info.parsed[1].rootNodeId as string;
    const wrote = await call(t, secret, "write_html", {
      fileId,
      targetNodeId: rootNodeId,
      mode: "insert-children",
      html: '<div style="width: 200px; height: 100px; background: #123456">Hi</div>',
    });
    expect(wrote.isError).toBe(false);
    expect(wrote.parsed[1].createdNodes.length).toBeGreaterThan(0);
    const { keyId } = await t.mutation(internal.mcp.identify, { hash });
    const updates = await t.run((ctx) =>
      ctx.db
        .query("docUpdates")
        .withIndex("by_file", (q) => q.eq("fileId", fileId as never))
        .collect(),
    );
    expect(updates.some((row) => row.by === `agent:${keyId}`)).toBe(true);
    // Every call was counted against the key.
    const [key] = await editor.as.query(api.accessKeys.list, {});
    expect(key?.callCount).toBe(3);
  });

  it("keeps no .riv from a place_rive call that fails", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://convex.test");
    const t = setup();
    const { users } = await team(t, people);
    const { secret } = await keyFor(t, users["soren@straye.dev"].as);
    const fileId = (await call(t, secret, "create_file", { name: "Embeds" })).parsed[0].fileId as string;
    const riv = readFileSync(new URL("../src/editor/embeds/fixtures/digital_music_player.riv", import.meta.url));
    const failed = await call(t, secret, "place_rive", {
      fileId,
      file: riv.toString("base64"),
      parentId: "no-such-node",
    });
    expect(failed.isError).toBe(true);
    expect(failed.texts.join(" ")).toContain("Node not found: no-such-node");
    const kept = await t.run((ctx) => ctx.db.query("blobs").collect());
    expect(kept.filter((row) => row.key.endsWith(".riv"))).toEqual([]);
    // One that works keeps its file.
    const placed = await call(t, secret, "place_rive", { fileId, file: riv.toString("base64") });
    expect(placed.isError).toBe(false);
    const after = await t.run((ctx) => ctx.db.query("blobs").collect());
    expect(after.filter((row) => row.key.endsWith(".riv"))).toHaveLength(1);
  });

  it("answers tools that need a renderer with what to set up when the deployment has none", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const { secret } = await keyFor(t, users["soren@straye.dev"].as);
    const made = await call(t, secret, "create_file", { name: "Shots" });
    const fileId = made.parsed[0].fileId as string;
    const info = await call(t, secret, "get_basic_info", { fileId });
    const wrote = await call(t, secret, "write_html", {
      fileId,
      targetNodeId: info.parsed[1].rootNodeId,
      mode: "insert-children",
      html: '<div style="width: 200px; height: 100px">Hi</div>',
    });
    const nodeId = wrote.parsed[1].createdNodes[0].id as string;
    const shot = await call(t, secret, "get_screenshot", { fileId, nodeId });
    expect(shot.isError).toBe(true);
    expect(shot.texts.at(-1)).toMatch(/need a renderer.*CHROMIUM_URL.*CF_BROWSER_RENDERING_TOKEN/);
  });
});

describe("where tool calls run", () => {
  /** One agent session; ids are swapped for their order of appearance so two runs can be compared. */
  async function session(runtime: "node" | "default") {
    if (runtime === "node") vi.stubEnv("MCP_TOOLS_RUNTIME", "node");
    const t = setup();
    const { users } = await team(t, people);
    const { secret } = await keyFor(t, users["soren@straye.dev"].as);
    const step = async (name: string, args: Record<string, unknown>) => {
      const result = await call(t, secret, name, args);
      expect(result.isError, `${name}: ${result.texts.join(" ")}`).toBe(false);
      return result;
    };
    const fileId = (await step("create_file", { name: "Parity" })).parsed[0].fileId as string;
    const first = (await step("get_basic_info", { fileId })).parsed[1];
    const page = (await step("create_page", { fileId, name: "Second" })).parsed;
    const pages = (await step("get_basic_info", { fileId })).parsed[1];
    const wrote = await step("write_html", {
      fileId,
      targetNodeId: first.rootNodeId,
      mode: "insert-children",
      html: '<div style="width: 240px; height: 120px; display: flex; gap: 8px"><p>One</p><p>Two</p></div>',
    });
    const box = wrote.parsed[1].createdNodes[0].id as string;
    await step("update_styles", { fileId, updates: [{ nodeIds: [box], styles: { backgroundColor: "#EAF1FE" } }] });
    // Across pages: a doc op that still runs in the Node action, from either path.
    const secondRoot = JSON.stringify(pages)
      .match(/"rootNodeId":"([^"]+)"/g)
      ?.at(-1)
      ?.split('"')[3] as string;
    const moved = await step("move_nodes", { fileId, moves: [{ nodeId: box, parentId: secondRoot }] });
    const jsx = await step("get_jsx", { fileId, nodeId: box });
    const children = await step("get_children", { fileId, nodeId: secondRoot });
    const ids = new Map<string, string>();
    const plain = (value: unknown) =>
      JSON.stringify(value).replace(/\b(?:root_node_)?[a-z0-9]{12,32}\b/g, (id) => {
        if (!ids.has(id)) ids.set(id, `id${ids.size}`);
        return ids.get(id) as string;
      });
    vi.unstubAllEnvs();
    for (const [name, value] of Object.entries({ ...envForTests, INTERNAL_API_SECRET: "internal" }))
      vi.stubEnv(name, value);
    return plain({ page: page.length, moved: moved.texts, jsx: jsx.texts, children: children.texts });
  }

  it("gives the same answers whether a call runs here or in the Node action", async () => {
    const here = await session("default");
    const node = await session("node");
    expect(JSON.parse(here)).toEqual(JSON.parse(node));
    expect(here).toContain("One");
  });

  it("sends only the tools that draw to the Node action, decided before they run", async () => {
    const { drawsWith } = await import("./lib/mcpCloud");
    for (const name of ["get_screenshot", "get_fill_image", "export", "export_combined_pdf"])
      expect(drawsWith(name, {})).toBe(true);
    for (const name of ["get_basic_info", "write_html", "update_styles", "move_nodes", "get_jsx", "find_nodes"])
      expect(drawsWith(name, {})).toBe(false);
    // SEO with a frame to render as the social image draws after writing; one with a URL doesn't draw.
    expect(drawsWith("set_page_seo", { seo: { socialImage: { frameId: "f" } } })).toBe(true);
    expect(drawsWith("set_page_seo", { seo: { socialImage: { url: "https://example.com/a.png" } } })).toBe(false);
    expect(drawsWith("set_page_seo", { seo: { title: "Home" } })).toBe(false);
  });
});

describe("the MCP file ops", () => {
  it("resolve the file the key's owner is looking at, with their page and selection", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"];
    const { hash } = await keyFor(t, editor.as);
    await expect(t.query(internal.mcp.file, { hash })).rejects.toThrow(/No file is open/);
    const fileId = await editor.as.mutation(api.files.create, { name: "Landing" });
    await editor.as.mutation(api.mcp.focus, { fileId, pageId: "p1", selection: ["n1", "n2"] });
    expect(await t.query(internal.mcp.file, { hash })).toMatchObject({
      id: fileId,
      name: "Landing",
      focus: { fileId, pageId: "p1", selection: ["n1", "n2"] },
    });
    const listed = await t.query(internal.mcp.listFiles, { hash });
    expect(listed.files[0]).toMatchObject({ id: fileId, open: true, active: true });
  });
});

describe("comment tools", () => {
  /**
   * Comment activity is ordered by millisecond timestamps (unread, and who wrote last), and the in-memory backend
   * can run two writes in the same millisecond, which made these tests fail now and then. Each write that the
   * tests order waits for the clock to move first.
   */
  const tick = () => new Promise((resolve) => setTimeout(resolve, 2));

  async function threads(t: T) {
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"];
    const viewer = users["maya@fieldnote.app"];
    const fileId = await editor.as.mutation(api.files.create, { name: "Landing" });
    const spot = { offset: { x: 4, y: 8 }, x: 10, y: 20, mentions: [] };
    const onHero = await editor.as.mutation(api.comments.create, {
      fileId,
      pageId: "p2",
      nodeId: "hero",
      ...spot,
      body: "Tighten the headline",
    });
    await tick();
    await viewer.as.mutation(api.comments.reply, { threadId: onHero, body: "Agreed, and the CTA", mentions: [] });
    await tick();
    const onPage = await viewer.as.mutation(api.comments.create, {
      fileId,
      pageId: "p1",
      ...spot,
      body: "x".repeat(300),
    });
    return { editor, viewer, fileId, onHero, onPage };
  }

  it("list threads in their fixed shape: open only by default, page order, previews cut to length", async () => {
    const t = setup();
    const { editor, viewer, fileId, onHero, onPage } = await threads(t);
    const { hash } = await keyFor(t, editor.as);
    const list = (query: object) =>
      t.query(internal.mcp.listCommentThreads, { hash, fileId, query, pageOrder: ["p1", "p2"] });

    const all = await list({});
    expect(all).toMatchObject({ count: 2, offset: 0 });
    expect(all.commentThreads.map((thread) => thread.commentThreadId)).toEqual([onPage, onHero]);
    expect(all.commentThreads[1]).toMatchObject({
      pageId: "p2",
      pageName: null,
      nodeId: "hero",
      node: null,
      status: "open",
      messageCount: 2,
      replyCount: 1,
      authorUserId: editor.userId,
      authorDisplayName: expect.any(String),
      firstMessagePreview: { text: "Tighten the headline", truncated: false, authorUserId: editor.userId },
    });
    // A thread on a spot of the page is pinned to the page root.
    expect(all.commentThreads[0]?.nodeId).toBe("root_node_p1");
    const cut = all.commentThreads[0]?.firstMessagePreview;
    expect(cut).toMatchObject({ truncated: true });
    expect(cut?.text).toHaveLength(240);
    expect(cut?.text.endsWith("... [truncated]")).toBe(true);

    expect((await list({ participantUserId: viewer.userId })).count).toBe(2);
    expect((await list({ threadAuthorUserId: "current-user" })).commentThreads).toHaveLength(1);
    expect((await list({ search: "cta" })).count).toBe(1);
    expect((await list({ search: "cta", searchScope: "first-message" })).count).toBe(0);
    expect((await list({ nodeId: "root_node_p1" })).count).toBe(1);
    const paged = await list({ limit: 1 });
    expect(paged).toMatchObject({
      count: 2,
      truncated: true,
      truncatedMessage: "Showing 1 of 2 matching comment threads. Increase offset to see more.",
    });

    // Resolving takes a thread out of the default list; "all" and "resolved" still find it.
    const resolved = await t.mutation(internal.mcp.setCommentThreadStatus, {
      hash,
      fileId,
      commentThreadId: onHero,
      status: "resolved",
    });
    expect(resolved).toEqual({ commentThreadId: onHero, status: "resolved" });
    expect((await list({})).count).toBe(1);
    expect((await list({ status: "resolved" })).commentThreads[0]?.commentThreadId).toBe(onHero);
    expect((await list({ status: "all" })).count).toBe(2);
  });

  it("read a whole thread and its authors, and credit the agent when it resolves one", async () => {
    const t = setup();
    const { editor, viewer, fileId, onHero } = await threads(t);
    const { hash } = await keyFor(t, editor.as, "Design bot");
    const thread = await t.query(internal.mcp.getCommentThread, { hash, fileId, commentThreadId: onHero });
    expect(thread).toMatchObject({ xOffset: 4, yOffset: 8, messageCount: 2, replyCount: 1 });
    expect(thread.messages.map((message: { text: string }) => message.text)).toEqual([
      "Tighten the headline",
      "Agreed, and the CTA",
    ]);
    expect(thread.messages[1]).toMatchObject({ authorUserId: viewer.userId, reactions: [], attachments: [] });
    await expect(t.query(internal.mcp.getCommentThread, { hash, fileId, commentThreadId: "nope" })).rejects.toThrow(
      /Comment thread not found: nope/,
    );

    const { authors } = await t.query(internal.mcp.listCommentThreadAuthors, { hash, fileId });
    // The viewer wrote last, so leads.
    expect(authors.map((author) => [author.userId, author.threadsStarted, author.messageCount])).toEqual([
      [viewer.userId, 1, 2],
      [editor.userId, 1, 1],
    ]);
    expect((await t.query(internal.mcp.listCommentThreadAuthors, { hash, fileId, pageId: "p2" })).count).toBe(2);

    await tick();
    await t.mutation(internal.mcp.setCommentThreadStatus, {
      hash,
      fileId,
      commentThreadId: onHero,
      status: "resolved",
    });
    const panel = await editor.as.query(api.comments.threads, { fileId });
    const row = panel.find((entry) => entry._id === onHero);
    // The agent's activity makes the thread unread for its owner, like a teammate's would.
    expect(row).toMatchObject({ resolved: true, unread: true });
    const stored = await t.run((ctx) => ctx.db.get(onHero));
    expect(stored?.resolvedBy).toMatch(/^agent:/);
    // Setting the same status again is a no-op that still answers.
    await expect(
      t.mutation(internal.mcp.setCommentThreadStatus, { hash, fileId, commentThreadId: onHero, status: "resolved" }),
    ).resolves.toEqual({ commentThreadId: onHero, status: "resolved" });
  });

  it("refuse status changes from a viewer's key and statuses that don't exist", async () => {
    const t = setup();
    const { viewer, editor, fileId, onHero } = await threads(t);
    const viewerKey = await keyFor(t, viewer.as);
    await expect(
      t.mutation(internal.mcp.setCommentThreadStatus, {
        hash: viewerKey.hash,
        fileId,
        commentThreadId: onHero,
        status: "resolved",
      }),
    ).rejects.toThrow(/viewer/);
    const { hash } = await keyFor(t, editor.as);
    await expect(
      t.mutation(internal.mcp.setCommentThreadStatus, { hash, fileId, commentThreadId: onHero, status: "all" }),
    ).rejects.toThrow(/Invalid status/);
  });
});
