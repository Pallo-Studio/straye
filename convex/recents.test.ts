import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { envForTests, setup, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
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

const names = (files: { name: string; isScratchpad: boolean }[]) =>
  files.filter((file) => !file.isScratchpad).map((file) => file.name);

describe("Recents", () => {
  it("are per person: the files you made or opened, the latest first, after your Scratchpad", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t = setup();
    const { users } = await team(t, people);
    const soren = users["soren@straye.dev"].as;
    const maya = users["maya@fieldnote.app"].as;
    await soren.mutation(api.members.touch, {});
    const brief = await soren.mutation(api.files.create, { name: "Brief" });
    vi.advanceTimersByTime(1000);
    const landing = await soren.mutation(api.files.create, { name: "Landing" });

    expect(names(await soren.query(api.files.recents, {}))).toEqual(["Landing", "Brief"]);
    const mine = await soren.query(api.files.recents, {});
    expect(mine[0]?.isScratchpad).toBe(true);
    // Someone new sees nothing of the team's until they open it.
    expect(names(await maya.query(api.files.recents, {}))).toEqual([]);

    vi.advanceTimersByTime(1000);
    await maya.mutation(api.files.open, { fileId: brief });
    vi.advanceTimersByTime(1000);
    await soren.mutation(api.files.open, { fileId: brief });
    expect(names(await maya.query(api.files.recents, {}))).toEqual(["Brief"]);
    expect(names(await soren.query(api.files.recents, {}))).toEqual(["Brief", "Landing"]);

    // Archived files leave Recents; deleted ones leave no rows behind.
    await soren.mutation(api.files.archive, { fileIds: [landing] });
    expect(names(await soren.query(api.files.recents, {}))).toEqual(["Brief"]);
    await soren.mutation(api.files.remove, { fileIds: [brief] });
    expect(names(await maya.query(api.files.recents, {}))).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("opens").collect())).toHaveLength(1);
    vi.useRealTimers();
  });

  it("seed from who made and last edited each file, once", async () => {
    const t = setup();
    const { users } = await team(t, people);
    const soren = users["soren@straye.dev"].as;
    await soren.mutation(api.files.create, { name: "Old" });
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("opens").collect()) await ctx.db.delete(row._id);
    });
    expect(names(await soren.query(api.files.recents, {}))).toEqual([]);
    expect(await t.mutation(internal.files.backfillOpens, {})).toBe(1);
    expect(await t.mutation(internal.files.backfillOpens, {})).toBe(0);
    expect(names(await soren.query(api.files.recents, {}))).toEqual(["Old"]);
  });
});
