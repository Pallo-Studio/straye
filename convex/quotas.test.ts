import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./lib/crypto";
import { envForTests, setup, signUp, type T, team } from "./test.setup";

// What each plan allows (lib/plans.ts, lib/limits.ts), and the abuse limits on auth and MCP.

const billingOn = () => {
  vi.stubEnv("CREEM_API_KEY", "creem_test_key");
  vi.stubEnv("CREEM_WEBHOOK_SECRET", "whsec_test");
};

beforeEach(() => {
  for (const [name, value] of Object.entries({ ...envForTests, INTERNAL_API_SECRET: "internal" }))
    vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function keyHash(as: {
  action: (fn: typeof api.accessKeys.create, args: { name: string }) => Promise<{ secret: string }>;
}) {
  const { secret } = await as.action(api.accessKeys.create, { name: "Laptop" });
  return sha256Hex(secret);
}

const setPlan = (t: T, teamId: Id<"teams">, plan: "free" | "pro", seats = 1) =>
  t.run(async (ctx) => {
    await ctx.db.patch(teamId, {
      plan,
      ...(plan === "pro"
        ? {
            billing: {
              customerId: "cust",
              subscriptionId: "sub",
              status: "active",
              interval: "month" as const,
              seats,
              updatedAt: 0,
            },
          }
        : {}),
    });
  });

describe("the weekly MCP quota", () => {
  it("gives a Free workspace 250 calls a week, then refuses with a way forward", async () => {
    billingOn();
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    await setPlan(t, teamId, "free");
    const hash = await keyHash(users["tamsin@straye.dev"].as);
    // Spent straight from the bucket, as 250 calls over a week would (the burst limit is per minute, so skip it).
    await t.run(async (ctx) => {
      const { rateLimiter } = await import("./lib/limits");
      await rateLimiter.limit(ctx, "mcpWeek", {
        key: teamId,
        count: 249,
        config: { kind: "token bucket", rate: 250, period: 7 * 24 * 3_600_000, capacity: 250 },
      });
    });
    await t.mutation(internal.mcp.begin, { hash, tool: "get_basic_info" });
    await expect(t.mutation(internal.mcp.begin, { hash, tool: "get_basic_info" })).rejects.toThrow(
      /used its 250 agent calls for the week.*upgrade to Pro for no weekly cap/,
    );
    // The refused call wasn't counted.
    const usage = await t.run((ctx) => ctx.db.query("mcpUsage").collect());
    expect(usage.reduce((sum, row) => sum + row.count, 0)).toBe(1);
  });

  it("scales a paid workspace's allowance with its seats", async () => {
    billingOn();
    const { weeklyMcpCalls } = await import("./lib/limits");
    expect(weeklyMcpCalls({ plan: "free" })).toBe(250);
    // Paid plans have no weekly cap; this is the fair-use guard, per editor.
    expect(weeklyMcpCalls({ plan: "pro", billing: { seats: 3 } as never })).toBe(60_000);
    expect(weeklyMcpCalls({ plan: "agency", billing: { seats: 2 } as never })).toBe(40_000);
  });

  it("doesn't limit anything where billing is off", async () => {
    const t = setup();
    const { users } = await team(t, { "tamsin@straye.dev": "admin" });
    const hash = await keyHash(users["tamsin@straye.dev"].as);
    const { weeklyMcpCalls } = await import("./lib/limits");
    expect(weeklyMcpCalls({ plan: "free" })).toBe(Number.POSITIVE_INFINITY);
    for (let i = 0; i < 5; i++) await t.mutation(internal.mcp.begin, { hash, tool: "get_basic_info" });
  });

  it("stops a runaway agent at 60 calls in a burst, on any plan", async () => {
    const t = setup();
    const { users } = await team(t, { "tamsin@straye.dev": "admin" });
    const hash = await keyHash(users["tamsin@straye.dev"].as);
    for (let i = 0; i < 60; i++) await t.mutation(internal.mcp.begin, { hash, tool: "get_basic_info" });
    await expect(t.mutation(internal.mcp.begin, { hash, tool: "get_basic_info" })).rejects.toThrow(/Too many tries/);
  });
});

describe("auth rate limits", () => {
  const password = "correct horse battery";

  it("answers 429 after 5 sign-ups from one address in an hour", async () => {
    const t = setup();
    const from = (email: string) =>
      t.fetch("/api/auth/sign-up/email", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://app.straye.test",
          "x-forwarded-for": "203.0.113.9",
        },
        body: JSON.stringify({ email, password, name: "X" }),
      });
    for (let i = 0; i < 5; i++) expect((await from(`n${i}@example.com`)).status).toBe(200);
    expect((await from("n5@example.com")).status).toBe(429);
    // Someone else, elsewhere, still gets in.
    expect((await signUp(t, { email: "other@example.com", password, name: "Other" })).status).toBe(200);
  });

  it("answers 429 after 10 password tries for one address", async () => {
    const t = setup();
    const signIn = () =>
      t.fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://app.straye.test" },
        body: JSON.stringify({ email: "Target@Example.com", password: "wrong-password" }),
      });
    for (let i = 0; i < 10; i++) expect((await signIn()).status).toBe(401);
    expect((await signIn()).status).toBe(429);
  });
});

describe("plan features", () => {
  it("keeps Free's version history to 7 days, and shows all of it on Pro", async () => {
    billingOn();
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    const fileId = await users["tamsin@straye.dev"].as.mutation(api.files.create, { name: "Brand" });
    const day = 86_400_000;
    const now = Date.now();
    for (const age of [1, 6, 8, 30]) {
      await t.mutation(internal.versions.record, {
        fileId,
        key: `snapshots/${fileId}/${now - age * day}-0123456789abcdef.json`,
        createdAt: now - age * day,
        editors: [],
        name: null,
        namedBy: null,
      });
    }
    const listed = async () => (await users["tamsin@straye.dev"].as.query(api.versions.list, { fileId })).length;
    await setPlan(t, teamId, "free");
    expect(await listed()).toBe(2);
    const old = `snapshots/${fileId}/${now - 30 * day}-0123456789abcdef.json`;
    expect(await t.query(internal.versions.inWindow, { fileId, key: old })).toBe(false);
    await setPlan(t, teamId, "pro");
    expect(await listed()).toBe(4);
    expect(await t.query(internal.versions.inWindow, { fileId, key: old })).toBe(true);
  });

  it("gives a client workspace its agency's plan: history, quota and read only", async () => {
    billingOn();
    const t = setup();
    const agency = await team(t, { "owner@example.com": "admin" });
    const client = await team(t, { "client@example.com": "admin" }, { kind: "client", name: "Nyto" });
    await t.run((ctx) => ctx.db.patch(client.teamId, { managedBy: agency.teamId }));
    await t.run((ctx) =>
      ctx.db.patch(agency.teamId, {
        plan: "agency",
        billing: {
          customerId: "cust",
          subscriptionId: "sub",
          status: "active",
          interval: "year" as const,
          seats: 3,
          updatedAt: 0,
        },
      }),
    );
    const person = client.users["client@example.com"].as;
    const fileId = await person.mutation(api.files.create, { name: "Brand" });
    const old = Date.now() - 30 * 86_400_000;
    const key = `snapshots/${fileId}/${old}-0123456789abcdef.json`;
    await t.mutation(internal.versions.record, { fileId, key, createdAt: old, editors: [], name: null, namedBy: null });
    // All of the history, as on the agency's plan, not Free's 7 days.
    expect(await person.query(api.versions.list, { fileId })).toHaveLength(1);
    expect(await t.query(internal.versions.inWindow, { fileId, key })).toBe(true);
    const status = await person.query(api.billing.status, {});
    expect(status.plan).toBe("agency");
    expect(status.canManage).toBe(false);
    // Agent calls in the client draw on the agency's pool, with no weekly cap.
    const hash = await keyHash(person);
    for (let call = 0; call < 3; call++) await t.mutation(internal.mcp.begin, { hash, tool: "get_basic_info" });
    // The agency's bill going unpaid past its grace period locks its clients too.
    await t.run(async (ctx) => {
      const row = await ctx.db.get(agency.teamId);
      await ctx.db.patch(agency.teamId, {
        billing: { ...(row?.billing as NonNullable<typeof row>["billing"] & object), readOnlySince: Date.now() },
      });
    });
    await expect(person.mutation(api.files.create, { name: "More" })).rejects.toThrow(/read only/);
    expect((await t.mutation(internal.mcp.begin, { hash, tool: "create_file" })).role).toBe("viewer");
  });

  it("offers client workspaces on Agency only", async () => {
    billingOn();
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    const tamsin = users["tamsin@straye.dev"].as;
    await setPlan(t, teamId, "pro");
    expect((await tamsin.query(api.auth.me, {}))?.team?.can.clientWorkspaces).toBe(false);
    await expect(tamsin.action(api.organisations.create, { name: "Nyto" })).rejects.toThrow(/Agency plan/);
    await t.run((ctx) => ctx.db.patch(teamId, { plan: "agency" }));
    expect((await tamsin.query(api.auth.me, {}))?.team?.can.clientWorkspaces).toBe(true);
    await tamsin.action(api.organisations.create, { name: "Nyto" });
  });
});
