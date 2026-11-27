import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { envForTests, setup, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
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

async function withFile() {
  const t = setup();
  const { users, teamId } = await team(t, people);
  const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Buddy" });
  const start = (as: (typeof users)[keyof typeof users]["as"], body = "Too bright?", mentions: string[] = []) =>
    as.mutation(api.comments.create, {
      fileId,
      pageId: "page1",
      nodeId: "node1",
      offset: { x: 10, y: 20 },
      x: 110,
      y: 220,
      body,
      mentions,
    });
  return { t, users, teamId, fileId, start };
}

describe("comments", () => {
  it("let everyone in the file comment, viewers included, and track unread per person", async () => {
    const { users, fileId, start } = await withFile();
    const maya = users["maya@fieldnote.app"];
    const soren = users["soren@straye.dev"];
    const threadId = await start(maya.as, "Can we drop the pane a step?");

    const forMaya = await maya.as.query(api.comments.threads, { fileId });
    expect(forMaya[0]).toMatchObject({ body: "Can we drop the pane a step?", unread: false, replyCount: 0 });
    expect(forMaya[0]?.author.name).toBe("maya");
    const forSoren = await soren.as.query(api.comments.threads, { fileId });
    expect(forSoren[0]).toMatchObject({ unread: true, nodeId: "node1", offset: { x: 10, y: 20 } });

    await soren.as.mutation(api.comments.setRead, { threadId, read: true });
    expect((await soren.as.query(api.comments.threads, { fileId }))[0]?.unread).toBe(false);

    await soren.as.mutation(api.comments.reply, { threadId, body: "Done.", mentions: [] });
    expect((await maya.as.query(api.comments.threads, { fileId }))[0]).toMatchObject({ unread: true, replyCount: 1 });
    expect((await soren.as.query(api.comments.threads, { fileId }))[0]?.unread).toBe(false);

    // Mark as unread brings it back for yourself, even after your own reply.
    await soren.as.mutation(api.comments.setRead, { threadId, read: false });
    expect((await soren.as.query(api.comments.threads, { fileId }))[0]?.unread).toBe(true);
  });

  it("keep only teammates as mentions", async () => {
    const { users, start } = await withFile();
    const soren = users["soren@straye.dev"];
    const threadId = await start(soren.as, "@maya look", [users["maya@fieldnote.app"].userId, "stranger"]);
    const comments = await soren.as.query(api.comments.thread, { threadId });
    expect(comments?.[0]?.mentions).toEqual([users["maya@fieldnote.app"].userId]);
  });

  it("resolve and reopen", async () => {
    const { users, fileId, start } = await withFile();
    const threadId = await start(users["soren@straye.dev"].as);
    await users["maya@fieldnote.app"].as.mutation(api.comments.setResolved, { threadId, resolved: true });
    expect((await users["tamsin@straye.dev"].as.query(api.comments.threads, { fileId }))[0]?.resolved).toBe(true);
    await users["tamsin@straye.dev"].as.mutation(api.comments.setResolved, { threadId, resolved: false });
    expect((await users["tamsin@straye.dev"].as.query(api.comments.threads, { fileId }))[0]?.resolved).toBe(false);
  });

  it("let people edit and delete their own comments, admins delete any, and deleting the first ends the thread", async () => {
    const { users, fileId, start } = await withFile();
    const soren = users["soren@straye.dev"];
    const maya = users["maya@fieldnote.app"];
    const threadId = await start(soren.as, "First");
    const replyId = await maya.as.mutation(api.comments.reply, { threadId, body: "Second", mentions: [] });
    const [first] = (await soren.as.query(api.comments.thread, { threadId })) ?? [];
    if (!first) throw new Error("no comment");

    await expect(
      maya.as.mutation(api.comments.edit, { commentId: first._id, body: "Hijack", mentions: [] }),
    ).rejects.toThrow(/your own/);
    await expect(maya.as.mutation(api.comments.remove, { commentId: first._id })).rejects.toThrow(/your own/);
    await soren.as.mutation(api.comments.edit, { commentId: first._id, body: "First, edited", mentions: [] });
    const edited = await maya.as.query(api.comments.thread, { threadId });
    expect(edited?.[0]).toMatchObject({ body: "First, edited", mine: false, canDelete: false });
    expect(edited?.[0]?.editedAt).not.toBeNull();

    // An admin can delete someone else's reply; the thread stays.
    await expect(users["tamsin@straye.dev"].as.mutation(api.comments.remove, { commentId: replyId })).resolves.toEqual({
      threadDeleted: false,
    });
    expect((await soren.as.query(api.comments.threads, { fileId }))[0]?.replyCount).toBe(0);

    await expect(soren.as.mutation(api.comments.remove, { commentId: first._id })).resolves.toEqual({
      threadDeleted: true,
    });
    expect(await soren.as.query(api.comments.threads, { fileId })).toEqual([]);
  });

  it("let the thread's author (or an admin) move its pin onto another node or the page", async () => {
    const { users, fileId, start } = await withFile();
    const threadId = await start(users["soren@straye.dev"].as);
    const spot = { nodeId: "node2", offset: { x: 4, y: 8 }, x: 300, y: 400 };
    await expect(users["maya@fieldnote.app"].as.mutation(api.comments.move, { threadId, ...spot })).rejects.toThrow(
      /started a thread/,
    );
    await users["soren@straye.dev"].as.mutation(api.comments.move, { threadId, ...spot });
    expect((await users["maya@fieldnote.app"].as.query(api.comments.threads, { fileId }))[0]).toMatchObject(spot);
    // Onto the page: no node.
    await users["tamsin@straye.dev"].as.mutation(api.comments.move, { threadId, offset: { x: 0, y: 0 }, x: 1, y: 2 });
    expect((await users["maya@fieldnote.app"].as.query(api.comments.threads, { fileId }))[0]).toMatchObject({
      nodeId: null,
      x: 1,
      y: 2,
    });
  });

  it("refuse empty comments, outsiders and other people's Scratchpads", async () => {
    const { t, users, fileId, start } = await withFile();
    await expect(start(users["soren@straye.dev"].as, "   ")).rejects.toThrow(/Write something/);
    await expect(t.query(api.comments.threads, { fileId })).rejects.toThrow(/forbidden/);
    const { users: others } = await team(t, { "someone@else.com": "admin" });
    await expect(others["someone@else.com"].as.query(api.comments.threads, { fileId })).rejects.toThrow(
      /no longer exists/,
    );
  });

  it("go when their file is deleted", async () => {
    const { t, users, fileId, start } = await withFile();
    await start(users["soren@straye.dev"].as);
    await users["soren@straye.dev"].as.mutation(api.files.remove, { fileIds: [fileId as Id<"files">] });
    expect(await t.run((ctx) => ctx.db.query("comments").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("commentThreads").collect())).toEqual([]);
  });
});
