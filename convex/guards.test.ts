import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./lib/crypto";
import { envForTests, setup, signUp, type T, team } from "./test.setup";

// Who can reach what now that anyone can sign up (every account runs a workspace of its own, a controller) and
// workspaces are billed: unconfirmed accounts reach nothing, a controller reaches only its own clients, a read-only
// workspace is read only for agents too, and billing counts editors.

beforeEach(() => {
  for (const [key, value] of Object.entries(envForTests)) vi.stubEnv(key, value);
  vi.stubEnv("CREEM_API_KEY", "creem_test_x");
  vi.stubEnv("CREEM_WEBHOOK_SECRET", "secret");
  vi.stubEnv("CREEM_PRODUCT_PRO_MONTHLY", "prod_pro");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const password = "correct horse battery";
const paid = {
  customerId: "cust",
  subscriptionId: "sub",
  status: "active",
  interval: "month" as const,
  seats: 2,
  updatedAt: 1000,
};
const subscriptionEvent = (eventType: string, status: string, teamId: string, updated = 2000) => ({
  id: `evt-${eventType}`,
  eventType,
  created_at: updated,
  object: {
    id: "sub",
    status,
    customer: { id: "cust" },
    product: { id: "prod_pro" },
    items: [{ units: 2 }],
    metadata: { teamId },
    updated_at: updated,
  },
});

/** Signs up without an invite and returns a client acting as that (unconfirmed) account. */
async function unconfirmed(t: T, email: string) {
  expect((await signUp(t, { email, password, name: "New" })).status).toBe(200);
  const { userId, sessionId } = await t.run(async (ctx) => {
    const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    })) as { _id: string; emailVerified: boolean };
    expect(user.emailVerified).toBe(false);
    const session = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "session",
      where: [{ field: "userId", value: user._id }],
    })) as { _id: string };
    return { userId: user._id, sessionId: session._id };
  });
  return { as: t.withIdentity({ subject: userId, sessionId, email }), userId };
}

/** Creem answers a checkout with its URL, without the network. */
const stubCheckout = () =>
  vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ id: "ch_1", checkout_url: "https://creem.test/checkout/ch_1" }));

describe("controllers reach only their own clients", () => {
  it("doesn't list or let anyone else's controller enter a client workspace", async () => {
    const t = setup();
    const studio = await team(t, { "owner@example.com": "admin" });
    const client = await team(t, { "client@example.com": "admin" }, { kind: "client", name: "Private client" });
    await t.run((ctx) => ctx.db.patch(client.teamId, { managedBy: studio.teamId }));
    // Another account's own workspace makes it a controller too, of nothing but its own clients.
    const other = await team(t, { "other@example.com": "admin" }, { kind: "controller", name: "Other studio" });
    const intruder = other.users["other@example.com"].as;
    expect((await intruder.query(api.organisations.list, {})).map((org) => org.name)).not.toContain("Private client");
    await expect(intruder.mutation(api.organisations.enter, { teamId: client.teamId })).rejects.toThrow(
      /no longer exists/,
    );
    const members = await t.run((ctx) => ctx.db.query("members").collect());
    expect(members.filter((row) => row.teamId === client.teamId).map((row) => row.email)).toEqual([
      "client@example.com",
    ]);
    // Its own controller still can.
    const owner = studio.users["owner@example.com"].as;
    expect((await owner.query(api.organisations.list, {})).map((org) => org.name)).toContain("Private client");
    await owner.mutation(api.organisations.enter, { teamId: client.teamId });
  });
});

describe("unconfirmed accounts reach nothing", () => {
  it("lists no organisations and gets no room pass, even for its own Scratchpad", async () => {
    const t = setup();
    const studio = await team(t, { "owner@example.com": "admin" });
    const client = await team(t, { "client@example.com": "admin" }, { kind: "client", name: "Private client" });
    await t.run((ctx) => ctx.db.patch(client.teamId, { managedBy: studio.teamId }));
    const { as, userId } = await unconfirmed(t, "intruder@example.com");
    expect((await as.query(api.auth.me, {}))?.team).toBeNull();
    await expect(as.query(api.organisations.list, {})).rejects.toThrow();
    const scratchpad = await t.run(async (ctx) =>
      (await ctx.db.query("files").collect()).find((file) => file.ownerId === userId),
    );
    await expect(as.query(internal.rooms.claims, { fileId: scratchpad?._id as Id<"files"> })).rejects.toThrow();
  });
});

describe("read only reaches agents", () => {
  it("refuses MCP writes in a workspace that went read only, and hands agents a viewer's role", async () => {
    const t = setup();
    const { teamId, users } = await team(t, { "owner@example.com": "admin" });
    const owner = users["owner@example.com"].as;
    const { secret } = await owner.action(api.accessKeys.create, { name: "MCP" });
    const hash = await sha256Hex(secret);
    await t.run((ctx) =>
      ctx.db.patch(teamId, {
        plan: "pro",
        billing: { ...paid, pastDueSince: Date.now() - 15 * 86_400_000, readOnlySince: Date.now() },
      }),
    );
    await expect(owner.mutation(api.files.create, { name: "Browser" })).rejects.toThrow(/read only/);
    expect((await t.mutation(internal.mcp.begin, { hash, tool: "create_file" })).role).toBe("viewer");
    await expect(t.mutation(internal.mcp.createFile, { hash, name: "Agent" })).rejects.toThrow(/read only/);
  });
});

describe("a subscription that ends", () => {
  it("lets the workspace, back on Free, subscribe again", async () => {
    const t = setup();
    const { teamId, users } = await team(t, { "owner@example.com": "admin" });
    await t.run((ctx) => ctx.db.patch(teamId, { plan: "pro", billing: paid }));
    await t.mutation(internal.billing.applyEvent, {
      event: subscriptionEvent("subscription.expired", "expired", teamId),
    });
    expect((await t.run((ctx) => ctx.db.get(teamId)))?.plan).toBe("free");
    stubCheckout();
    expect(
      await users["owner@example.com"].as.action(api.billing.startCheckout, {
        plan: "pro",
        interval: "month",
        seats: 1,
      }),
    ).toBe("https://creem.test/checkout/ch_1");
  });

  it("isn't made read only again by the dunning job", async () => {
    const t = setup();
    const { teamId } = await team(t, { "owner@example.com": "admin" });
    await t.run((ctx) =>
      ctx.db.patch(teamId, {
        plan: "pro",
        billing: { ...paid, pastDueSince: Date.now() - 15 * 86_400_000, readOnlySince: Date.now() },
      }),
    );
    await t.mutation(internal.billing.applyEvent, {
      event: subscriptionEvent("subscription.expired", "expired", teamId),
    });
    const billing = (await t.run((ctx) => ctx.db.get(teamId)))?.billing;
    expect(billing).not.toHaveProperty("readOnlySince");
    expect(billing).not.toHaveProperty("pastDueSince");
    expect(await t.mutation(internal.billing.dunning, {})).toBe(0);
  });
});

describe("subscribing again", () => {
  it("never lets a late event about the old subscription replace the new one", async () => {
    vi.stubEnv("CREEM_PRODUCT_AGENCY_MONTHLY", "prod_agency");
    const t = setup();
    const { teamId } = await team(t, { "owner@example.com": "admin" });
    const event = (id: string, sub: string, type: string, status: string, updated: number, product: string) => ({
      id,
      eventType: type,
      created_at: updated,
      object: {
        id: sub,
        status,
        customer: { id: "cust" },
        product: { id: product },
        items: [{ units: 2 }],
        metadata: { teamId },
        updated_at: updated,
      },
    });
    const apply = (value: object) => t.mutation(internal.billing.applyEvent, { event: value });
    await apply(event("old-active", "old", "subscription.active", "active", 1000, "prod_pro"));
    await apply(event("old-ended", "old", "subscription.expired", "expired", 2000, "prod_pro"));
    await apply(event("new-active", "new", "subscription.active", "active", 3000, "prod_agency"));
    expect(await apply(event("old-delayed", "old", "subscription.update", "active", 1500, "prod_pro"))).toBe(
      "ignored: about a subscription that was replaced",
    );
    expect(await t.run((ctx) => ctx.db.get(teamId))).toMatchObject({
      plan: "agency",
      billing: { subscriptionId: "new" },
    });
  });
});

describe("billing counts editors", () => {
  it("doesn't charge for viewers, and takes a seat when a viewer becomes an editor", async () => {
    const t = setup();
    const { teamId, users } = await team(t, { "owner@example.com": "admin", "viewer@example.com": "viewer" });
    const owner = users["owner@example.com"].as;
    expect((await owner.query(api.billing.status, {})).seatsUsed).toBe(1);
    stubCheckout();
    await owner.action(api.billing.startCheckout, { plan: "pro", interval: "month", seats: 1 });
    // One paid editor seat, already used by the admin: the viewer can't become an editor without another.
    await t.run((ctx) => ctx.db.patch(teamId, { plan: "pro", seatLimit: 1, billing: { ...paid, seats: 1 } }));
    const viewer = users["viewer@example.com"].memberId;
    await expect(owner.mutation(api.members.changeRole, { memberId: viewer, role: "editor" })).rejects.toThrow(/seats/);
  });
});
