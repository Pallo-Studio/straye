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

async function op(t: T, body: unknown, secret = "internal") {
  const response = await t.fetch("/mcp/op", {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    // biome-ignore lint/suspicious/noExplicitAny: responses are read loosely, field by field.
    body: (response.status === 200 ? await response.json() : null) as Record<string, any> | null,
  };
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

describe("the /mcp/op route", () => {
  it("answers only to the Worker's secret and reports key errors as unauthorized", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const { hash } = await keyFor(t, users["soren@straye.dev"].as);
    expect((await op(t, { op: "identify", args: { hash } }, "wrong")).status).toBe(401);
    const ok = await op(t, { op: "listFiles", args: { hash } });
    expect(ok.body).toMatchObject({ ok: true, result: { teamName: "Straye team", count: expect.any(Number) } });
    const bad = await op(t, { op: "identify", args: { hash: "nope" } });
    expect(bad.body).toMatchObject({ ok: false, code: "unauthorized" });
    expect((await op(t, { op: "dropTables", args: {} })).status).toBe(400);
  });

  it("resolves the file the key's owner is looking at, with their page and selection", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const editor = users["soren@straye.dev"];
    const { hash } = await keyFor(t, editor.as);
    const noFocus = await op(t, { op: "file", args: { hash } });
    expect(noFocus.body).toMatchObject({ ok: false, error: expect.stringMatching(/No file is open/) });
    const fileId = await editor.as.mutation(api.files.create, { name: "Landing" });
    await editor.as.mutation(api.mcp.focus, { fileId, pageId: "p1", selection: ["n1", "n2"] });
    const focused = await op(t, { op: "file", args: { hash } });
    expect(focused.body?.result).toMatchObject({
      id: fileId,
      name: "Landing",
      focus: { fileId, pageId: "p1", selection: ["n1", "n2"] },
    });
    const listed = await op(t, { op: "listFiles", args: { hash } });
    expect(listed.body?.result.files[0]).toMatchObject({ id: fileId, open: true, active: true });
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
