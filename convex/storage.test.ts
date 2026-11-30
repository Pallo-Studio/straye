import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { envForTests, setup, type T, team } from "./test.setup";

// Storage against the plan (lib/storage.ts): uploads and team fonts count for the workspace that pays.

const MB = 1024 ** 2;
const GB = 1024 ** 3;

const billingOn = () => {
  vi.stubEnv("CREEM_API_KEY", "creem_test_key");
  vi.stubEnv("CREEM_WEBHOOK_SECRET", "whsec_test");
};

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const store = (t: T, key: string, size: number) =>
  t.mutation(internal.blobs.record, { key, size, contentType: "image/png", meta: {} });
const used = (t: T, teamId: Id<"teams">) =>
  t.run(
    async (ctx) =>
      (
        await ctx.db
          .query("storageUsage")
          .withIndex("by_team", (q) => q.eq("teamId", teamId))
          .unique()
      )?.bytes ?? 0,
  );

describe("storage", () => {
  it("counts uploads and team fonts, not versions or thumbnails, and gives the bytes back on delete", async () => {
    billingOn();
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    const fileId = await users["tamsin@straye.dev"].as.mutation(api.files.create, { name: "Brand" });
    await store(t, `assets/${fileId}/aaaaaaaaaaaaaaaaaaaaaaaa.png`, 3 * MB);
    await store(t, `fonts/${teamId}/bbbbbbbbbbbbbbbbbbbbbbbb.woff2`, 1 * MB);
    await store(t, `thumbnails/${fileId}/cccccccccccccccccccccccc.webp`, 5 * MB);
    await store(t, `snapshots/${fileId}/1-0123456789abcdef.json`, 7 * MB);
    expect(await used(t, teamId)).toBe(4 * MB);
    const status = await users["tamsin@straye.dev"].as.query(api.billing.status, {});
    expect(status.storageUsed).toBe(4 * MB);
    // Free: half a GB per editor seat, two seats.
    expect(status.storageLimit).toBe(GB);
    await t.mutation(internal.blobs.remove, { key: `assets/${fileId}/aaaaaaaaaaaaaaaaaaaaaaaa.png` });
    expect(await used(t, teamId)).toBe(1 * MB);
  });

  it("refuses an upload that doesn't fit, with the way forward", async () => {
    billingOn();
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    await t.run((ctx) => ctx.db.patch(teamId, { plan: "free" }));
    const fileId = await users["tamsin@straye.dev"].as.mutation(api.files.create, { name: "Brand" });
    await store(t, `assets/${fileId}/aaaaaaaaaaaaaaaaaaaaaaaa.png`, GB - 2 * MB);
    const key = `assets/${fileId}/dddddddddddddddddddddddd.png`;
    await t.query(internal.blobs.requireRoom, { key, bytes: MB });
    await expect(t.query(internal.blobs.requireRoom, { key, bytes: 3 * MB })).rejects.toThrow(
      /used its 1 GB of storage.*upgrade to Pro for 50 GB per editor/,
    );
    // Versions and thumbnails are never refused.
    await t.query(internal.blobs.requireRoom, { key: `thumbnails/${fileId}/x.webp`, bytes: 3 * MB });
  });

  it("pools a client workspace's uploads with its agency's", async () => {
    billingOn();
    const t = setup();
    const agency = await team(t, { "owner@example.com": "admin" });
    const client = await team(t, { "client@example.com": "admin" }, { kind: "client", name: "Nyto" });
    await t.run(async (ctx) => {
      await ctx.db.patch(client.teamId, { managedBy: agency.teamId });
      await ctx.db.patch(agency.teamId, { plan: "agency" });
    });
    const fileId = await client.users["client@example.com"].as.mutation(api.files.create, { name: "Brand" });
    await store(t, `assets/${fileId}/aaaaaaaaaaaaaaaaaaaaaaaa.png`, 2 * MB);
    expect(await used(t, agency.teamId)).toBe(2 * MB);
    expect(await used(t, client.teamId)).toBe(0);
    const status = await client.users["client@example.com"].as.query(api.billing.status, {});
    expect(status.storageUsed).toBe(2 * MB);
    expect(status.storageLimit).toBe(200 * GB);
  });

  it("settles room when an upload is recorded, so uploads at once can't all fit", async () => {
    billingOn();
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    await t.run((ctx) => ctx.db.patch(teamId, { plan: "free" }));
    const fileId = await users["tamsin@straye.dev"].as.mutation(api.files.create, { name: "Brand" });
    await store(t, `assets/${fileId}/aaaaaaaaaaaaaaaaaaaaaaaa.png`, GB - 5 * MB);
    // Eight 1 MB uploads that each passed the early check: only the ones that fit are kept.
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, index) => store(t, `assets/${fileId}/${String(index).repeat(24)}.png`, MB)),
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(5);
    expect(await used(t, teamId)).toBe(GB);
    const refused = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(String(refused.reason)).toMatch(/used its 1 GB of storage/);
  });

  it("refuses duplicating a file whose images don't fit, before making the copy", async () => {
    billingOn();
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    await t.run((ctx) => ctx.db.patch(teamId, { plan: "free" }));
    const tamsin = users["tamsin@straye.dev"].as;
    const fileId = await tamsin.mutation(api.files.create, { name: "Brand" });
    await store(t, `assets/${fileId}/aaaaaaaaaaaaaaaaaaaaaaaa.png`, 300 * MB);
    // Room for one copy's images, not two.
    await tamsin.mutation(api.files.duplicate, { fileIds: [fileId] });
    await store(t, `assets/${fileId}/bbbbbbbbbbbbbbbbbbbbbbbb.png`, 300 * MB);
    await expect(tamsin.mutation(api.files.duplicate, { fileIds: [fileId] })).rejects.toThrow(
      /used its 1 GB of storage/,
    );
    const files = await t.run((ctx) => ctx.db.query("files").collect());
    expect(files.filter((file) => file.name === "Brand copy")).toHaveLength(1);
  });

  it("holds a copy's room as it's made, so copies asked for together can't overshoot", async () => {
    billingOn();
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    await t.run((ctx) => ctx.db.patch(teamId, { plan: "free" }));
    const tamsin = users["tamsin@straye.dev"].as;
    const fileId = await tamsin.mutation(api.files.create, { name: "Brand" });
    const image = `assets/${fileId}/aaaaaaaaaaaaaaaaaaaaaaaa.png`;
    await store(t, image, 400 * MB);
    // The first copy holds 400 MB before any image is copied, so the second (another 400 MB) doesn't fit.
    const [copy] = await tamsin.mutation(api.files.duplicate, { fileIds: [fileId] });
    await expect(tamsin.mutation(api.files.duplicate, { fileIds: [fileId] })).rejects.toThrow(/used its 1 GB/);
    expect((await tamsin.query(api.billing.status, {})).storageUsed).toBe(800 * MB);
    // The copy's image is recorded against its hold, not counted twice; the rest of the hold goes back when done.
    const copyId = copy?.id as Id<"files">;
    await t.mutation(internal.blobs.record, {
      key: `assets/${copyId}/aaaaaaaaaaaaaaaaaaaaaaaa.png`,
      size: 300 * MB,
      meta: {},
      hold: copyId,
    });
    expect((await tamsin.query(api.billing.status, {})).storageUsed).toBe(800 * MB);
    await t.mutation(internal.blobs.releaseHold, { fileId: copyId });
    expect((await tamsin.query(api.billing.status, {})).storageUsed).toBe(700 * MB);
  });

  it("checks a copy's images past what was held, if the original grew after the copy was made", async () => {
    billingOn();
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    await t.run((ctx) => ctx.db.patch(teamId, { plan: "free" }));
    const tamsin = users["tamsin@straye.dev"].as;
    const fileId = await tamsin.mutation(api.files.create, { name: "Brand" });
    await store(t, `assets/${fileId}/aaaaaaaaaaaaaaaaaaaaaaaa.png`, 400 * MB);
    const [copy] = await tamsin.mutation(api.files.duplicate, { fileIds: [fileId] });
    const copyId = copy?.id as Id<"files">;
    await store(t, `assets/${fileId}/bbbbbbbbbbbbbbbbbbbbbbbb.png`, 150 * MB);
    const record = (name: string, size: number) =>
      t.mutation(internal.blobs.record, { key: `assets/${copyId}/${name}.png`, size, meta: {}, hold: copyId });
    // The held image goes in; the one the hold doesn't cover would pass 1 GB, so it's refused.
    await record("a".repeat(24), 400 * MB);
    await expect(record("b".repeat(24), 150 * MB)).rejects.toThrow(/used its 1 GB/);
    expect((await tamsin.query(api.billing.status, {})).storageUsed).toBe(950 * MB);
  });

  it("names a client's real plan when its agency is back on Free", async () => {
    billingOn();
    const t = setup();
    const agency = await team(t, { "owner@example.com": "admin" }, { name: "Field Studio" });
    const client = await team(t, { "client@example.com": "admin" }, { kind: "client", name: "Nyto" });
    await t.run(async (ctx) => {
      await ctx.db.patch(client.teamId, { managedBy: agency.teamId });
      await ctx.db.patch(agency.teamId, { plan: "free" });
    });
    const status = await client.users["client@example.com"].as.query(api.billing.status, {});
    expect(status.plan).toBe("free");
    expect(status.paidBy).toBe("Field Studio");
  });

  it("shows a client workspace who pays for it, not a bill of its own", async () => {
    billingOn();
    const t = setup();
    const agency = await team(t, { "owner@example.com": "admin" }, { name: "Field Studio" });
    const client = await team(t, { "client@example.com": "admin" }, { kind: "client", name: "Nyto" });
    await t.run(async (ctx) => {
      await ctx.db.patch(client.teamId, { managedBy: agency.teamId });
      await ctx.db.patch(agency.teamId, { plan: "agency" });
    });
    const status = await client.users["client@example.com"].as.query(api.billing.status, {});
    expect(status.paidBy).toBe("Field Studio");
    expect(status.canManage).toBe(false);
    const own = await agency.users["owner@example.com"].as.query(api.billing.status, {});
    expect(own.paidBy).toBeNull();
  });

  it("has no limit where billing is off", async () => {
    const t = setup();
    const { users } = await team(t, { "tamsin@straye.dev": "admin" });
    const fileId = await users["tamsin@straye.dev"].as.mutation(api.files.create, { name: "Brand" });
    await store(t, `assets/${fileId}/aaaaaaaaaaaaaaaaaaaaaaaa.png`, 5 * GB);
    await t.query(internal.blobs.requireRoom, { key: `assets/${fileId}/x.png`, bytes: 5 * GB });
    expect((await users["tamsin@straye.dev"].as.query(api.billing.status, {})).storageLimit).toBeNull();
  });

  it("charges blobs stored before counting began, once", async () => {
    billingOn();
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    const fileId = await users["tamsin@straye.dev"].as.mutation(api.files.create, { name: "Brand" });
    await t.run(async (ctx) => {
      await ctx.db.insert("blobs", { key: `assets/${fileId}/aaaaaaaaaaaaaaaaaaaaaaaa.png`, size: 3 * MB, meta: {} });
      await ctx.db.insert("blobs", { key: `fonts/${teamId}/bbbbbbbbbbbbbbbbbbbbbbbb.woff2`, size: MB, meta: {} });
    });
    const run = async () => {
      let cursor: string | null = null;
      let charged = 0;
      for (;;) {
        const page: { cursor: string; done: boolean; charged: number } = await t.mutation(
          internal.blobs.backfillStorage,
          { cursor },
        );
        charged += page.charged;
        if (page.done) return charged;
        cursor = page.cursor;
      }
    };
    expect(await run()).toBe(2);
    expect(await run()).toBe(0);
    expect(await used(t, teamId)).toBe(4 * MB);
  });
});
