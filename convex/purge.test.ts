import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { envForTests, setup, team } from "./test.setup";

beforeEach(() => {
  vi.useFakeTimers();
  for (const [name, value] of Object.entries({
    ...envForTests,
    INTERNAL_API_SECRET: "internal",
    GATEWAY_URL: "https://gateway.test",
  })) {
    vi.stubEnv(name, value);
  }
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = { "soren@straye.dev": "editor", "maya@fieldnote.app": "viewer" } as const;

/** Captures what Convex sends the Worker through the gateway. */
function gateway(respond: () => Response = () => Response.json({ ok: true, objects: 3, room: true })) {
  const calls: { path: string; body: unknown }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, body: JSON.parse(String(init?.body ?? "null")) });
    return respond();
  });
  return calls;
}

type Users = Awaited<ReturnType<typeof team<typeof people>>>["users"];

async function fileWithEverything(t: ReturnType<typeof setup>, users: Users) {
  const soren = users["soren@straye.dev"];
  const fileId = await soren.as.mutation(api.files.create, { name: "Buddy" });
  await soren.as.mutation(api.favorites.toggle, { fileId }).catch(() => {});
  await t.mutation(internal.versions.record, {
    fileId,
    key: `snapshots/${fileId}/1-0123456789abcdef.json`,
    createdAt: 1,
    editors: [],
    name: null,
    namedBy: null,
  });
  const threadId = await users["maya@fieldnote.app"].as.mutation(api.comments.create, {
    fileId,
    pageId: "p",
    offset: { x: 0, y: 0 },
    x: 0,
    y: 0,
    body: "@soren look",
    mentions: [soren.userId],
  });
  await soren.as.mutation(api.comments.reply, { threadId, body: "On it", mentions: [] });
  await soren.as.action(api.sharing.link, { fileId }).catch(() => {});
  await soren.as.mutation(api.mcp.focus, { fileId, pageId: "p", selection: [] });
  return fileId;
}

describe("permanent delete", () => {
  it("removes every row a file owns and has the Worker purge each file's R2 objects and room", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const calls = gateway();
    const first = await fileWithEverything(t, users);
    const second = await fileWithEverything(t, users);
    const kept = await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Kept" });

    await users["soren@straye.dev"].as.mutation(api.files.remove, { fileIds: [first, second] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const left = await t.run(async (ctx) => ({
      files: (await ctx.db.query("files").collect()).map((file) => file._id),
      versions: await ctx.db.query("versions").collect(),
      threads: await ctx.db.query("commentThreads").collect(),
      comments: await ctx.db.query("comments").collect(),
      reads: await ctx.db.query("commentReads").collect(),
      notices: await ctx.db.query("mentionNotices").collect(),
      favorites: await ctx.db.query("favorites").collect(),
      focus: await ctx.db.query("editorFocus").collect(),
      purges: await ctx.db.query("purges").collect(),
    }));
    expect(left.files).toEqual([kept]);
    for (const table of ["versions", "threads", "comments", "reads", "notices", "favorites", "focus"] as const) {
      expect(left[table]).toEqual([]);
    }
    expect(left.purges.map((purge) => [purge.fileId, purge.status, purge.removed])).toEqual([
      [first, "done", { objects: 3, room: true }],
      [second, "done", { objects: 3, room: true }],
    ]);
    const purgeCalls = calls.filter((call) => call.path === "/api/internal/files/purge");
    expect(purgeCalls.map((call) => call.body)).toEqual([{ fileId: first }, { fileId: second }]);
  });

  it("waits, then replays, when the Worker can't be reached", async () => {
    const t = setup();
    const { users } = await team(t, people);
    vi.stubEnv("GATEWAY_URL", "");
    const calls = gateway();
    const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, {});
    await users["soren@straye.dev"].as.mutation(api.files.remove, { fileIds: [fileId as Id<"files">] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await t.run((ctx) => ctx.db.query("purges").collect()))[0]?.status).toBe("waiting");

    vi.stubEnv("GATEWAY_URL", "https://gateway.test");
    expect(await t.mutation(internal.purge.replay, {})).toBe(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await t.run((ctx) => ctx.db.query("purges").collect()))[0]?.status).toBe("done");
    expect(calls.filter((call) => call.path === "/api/internal/files/purge")).toHaveLength(1);
  });

  it("retries while the Worker has a bad moment", async () => {
    const t = setup();
    const { users } = await team(t, people);
    let failures = 2;
    vi.spyOn(console, "error").mockImplementation(() => {});
    gateway(() =>
      failures-- > 0 ? new Response("busy", { status: 503 }) : Response.json({ ok: true, objects: 0, room: true }),
    );
    const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, {});
    await users["soren@straye.dev"].as.mutation(api.files.remove, { fileIds: [fileId] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await t.run((ctx) => ctx.db.query("purges").collect()))[0]).toMatchObject({ status: "done", attempts: 2 });
  });
});

describe("turning a link off", () => {
  it("closes the file's anonymous visitors right away", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const calls = gateway(() => Response.json({ ok: true, closed: 1 }));
    const soren = users["soren@straye.dev"].as;
    const fileId = await soren.mutation(api.files.create, {});
    await soren.mutation(api.sharing.setAccess, { fileId, access: "link" });
    await soren.mutation(api.sharing.setAccess, { fileId, access: "team" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(calls.map((call) => call.path)).toEqual(["/api/internal/files/close-visitors"]);
  });
});
