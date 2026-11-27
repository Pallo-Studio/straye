import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { THUMBNAIL_GAP_MS, THUMBNAIL_QUIET_MS, thumbnailDueAt } from "../src/lib/server/room-thumbnail";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { envForTests, setup, type T, team } from "./test.setup";

// Server-drawn thumbnails: the sweep books one after agents' edits (never after a person's, whose browser draws
// its own), it starts once due, and a failed drawing is booked again, up to three times.

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  for (const [name, value] of Object.entries({ ...envForTests, ROOM_TOKEN_SECRET: "secret" })) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const buffer = (bytes: Uint8Array) => bytes.slice().buffer as ArrayBuffer;

async function file(t: T) {
  const { users } = await team(t, { "soren@straye.dev": "editor" });
  const editor = users["soren@straye.dev"];
  const fileId = (await editor.as.mutation(api.files.create, { name: "Live" })) as Id<"files">;
  const pass = (await editor.as.action(api.rooms.token, { fileId })).token;
  const outline = JSON.parse(await t.action(internal.docOps.run, { fileId, op: "outline", args: "{}" })) as {
    result: { pages: { id: string }[] };
  };
  return { fileId, pass, pageId: outline.result.pages[0]?.id as string };
}

/** An agent's write_html on the page, as the MCP tools make it. */
async function agentEdit(t: T, fileId: Id<"files">, pageId: string) {
  const answer = JSON.parse(
    await t.action(internal.docOps.run, {
      fileId,
      op: "pageMcp",
      args: JSON.stringify({
        pageId,
        call: {
          tool: "write_html",
          args: {
            html: "<div style='width: 80px; height: 40px'>Hi</div>",
            targetNodeId: `root_node_${pageId}`,
            mode: "insert-children",
          },
          file: { id: fileId, name: "Live" },
          focus: null,
          origin: envForTests.SITE_URL,
          agent: { keyId: "k1", name: "Agent" },
        },
      }),
    }),
  ) as { ok: boolean };
  expect(answer.ok).toBe(true);
}

const work = (t: T) => t.run((ctx) => ctx.db.query("thumbnailWork").collect());

describe("server-drawn thumbnails", () => {
  it("are due 8 s after the edits stop, a minute after the first at the latest, a minute apart", () => {
    expect(thumbnailDueAt({ now: 100_000, lastAt: 0, queuedAt: 100_000 })).toBe(100_000 + THUMBNAIL_QUIET_MS);
    expect(thumbnailDueAt({ now: 155_000, lastAt: 0, queuedAt: 100_000 })).toBe(100_000 + THUMBNAIL_GAP_MS);
    expect(thumbnailDueAt({ now: 100_000, lastAt: 90_000, queuedAt: 100_000 })).toBe(90_000 + THUMBNAIL_GAP_MS);
  });

  it("are booked by the sweep for an agent's edits only, and a failed drawing is booked again", async () => {
    const t = setup();
    const { fileId, pass, pageId } = await file(t);

    // A person's save: their browser draws the card itself.
    const local = new Y.Doc();
    local.getMap("m").set("k", 1);
    await t.mutation(api.sync.push, { pass, doc: pageId, data: buffer(Y.encodeStateAsUpdate(local)) });
    await t.mutation(internal.syncWork.sweep, {});
    expect(await work(t)).toEqual([]);

    // An agent's edit to the first page.
    await agentEdit(t, fileId, pageId);
    const before = Date.now();
    await t.mutation(internal.syncWork.sweep, {});
    const [booked] = await work(t);
    expect(booked).toMatchObject({ fileId, docs: [pageId], failures: 0 });
    expect(booked?.dueAt).toBeGreaterThanOrEqual(before + THUMBNAIL_QUIET_MS);
    expect(booked?.dueAt).toBeLessThanOrEqual(Date.now() + THUMBNAIL_QUIET_MS);
    expect(booked?.running).toBeUndefined();

    // Not due yet: nothing starts.
    await t.mutation(internal.syncWork.sweep, {});
    expect((await work(t))[0]?.running).toBeUndefined();

    // Due: it starts. This deployment's renderer can't be reached, so the drawing fails and is booked a minute on.
    vi.stubEnv("CHROMIUM_URL", "http://127.0.0.1:9");
    vi.advanceTimersByTime(THUMBNAIL_QUIET_MS + 1_000);
    await t.mutation(internal.syncWork.sweep, {});
    expect((await work(t))[0]?.running).toBeTypeOf("number");
    const started = Date.now();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [failed] = await work(t);
    expect(failed).toMatchObject({ failures: 1, docs: [pageId] });
    expect(failed?.running).toBeUndefined();
    expect(failed?.dueAt).toBeGreaterThanOrEqual(started + THUMBNAIL_GAP_MS);
    expect((await t.run((ctx) => ctx.db.get(fileId)))?.thumbnailKey).toBeUndefined();
  });

  it("are skipped, not failed, on a deployment with no renderer", async () => {
    const t = setup();
    const { fileId, pageId } = await file(t);
    await agentEdit(t, fileId, pageId);
    await t.mutation(internal.syncWork.sweep, {});
    vi.advanceTimersByTime(THUMBNAIL_QUIET_MS + 1_000);
    await t.mutation(internal.syncWork.sweep, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [row] = await work(t);
    expect(row).toMatchObject({ failures: 0 });
    expect(row?.running).toBeUndefined();
    expect(row?.dueAt).toBeUndefined();
  });
});
