import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { envForTests, setup, type T, team } from "./test.setup";

const SECRET = "whsec_test_secret";
const PRO_MONTHLY = "prod_pro_month";
const PRO_YEARLY = "prod_pro_year";
const AGENCY_MONTHLY = "prod_agency_month";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  vi.stubEnv("CREEM_API_KEY", "creem_test_key");
  vi.stubEnv("CREEM_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("CREEM_PRODUCT_PRO_MONTHLY", PRO_MONTHLY);
  vi.stubEnv("CREEM_PRODUCT_PRO_YEARLY", PRO_YEARLY);
  vi.stubEnv("CREEM_PRODUCT_AGENCY_MONTHLY", AGENCY_MONTHLY);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function sign(body: string, secret = SECRET): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function deliver(t: T, event: object, signature?: string) {
  const body = JSON.stringify(event);
  const response = await t.fetch("/creem/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "creem-signature": signature ?? (await sign(body)) },
    body,
  });
  return {
    status: response.status,
    json: response.status === 200 ? ((await response.json()) as { outcome: string }) : null,
  };
}

let counter = 0;
const iso = (ms: number) => new Date(ms).toISOString();

function checkoutCompleted(teamId: Id<"teams">, { units = 3, updated = 1_000, product = PRO_MONTHLY } = {}) {
  counter += 1;
  return {
    id: `evt_${counter}`,
    eventType: "checkout.completed",
    created_at: updated,
    object: {
      id: "ch_1",
      object: "checkout",
      units,
      product: { id: product },
      customer: { id: "cust_1", email: "tamsin@straye.dev" },
      subscription: {
        id: "sub_1",
        status: "active",
        current_period_end_date: iso(30 * 86_400_000),
        updated_at: iso(updated),
        metadata: { teamId },
      },
      metadata: { teamId },
    },
  };
}

function subscriptionEvent(
  type: string,
  { status = "active", units = 3, updated = 2_000, product = PRO_MONTHLY } = {},
) {
  counter += 1;
  return {
    id: `evt_${counter}`,
    eventType: type,
    created_at: updated,
    object: {
      id: "sub_1",
      object: "subscription",
      status,
      product: { id: product },
      customer: { id: "cust_1" },
      items: [{ id: "sitem_1", units }],
      current_period_end_date: iso(60 * 86_400_000),
      updated_at: iso(updated),
      metadata: {},
    },
  };
}

const teamRow = (t: T, teamId: Id<"teams">) => t.run((ctx) => ctx.db.get(teamId));

describe("Creem webhooks", () => {
  it("refuses a delivery whose signature isn't Creem's", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    const event = checkoutCompleted(teamId);
    expect((await deliver(t, event, "00".repeat(32))).status).toBe(401);
    expect((await deliver(t, event, await sign(JSON.stringify(event), "someone-elses-secret"))).status).toBe(401);
    expect((await teamRow(t, teamId))?.plan).toBeUndefined();
  });

  it("puts a workspace on the plan and seats its checkout paid for", async () => {
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    expect((await deliver(t, checkoutCompleted(teamId, { units: 3 }))).json?.outcome).toBe("pro with 3 seats, active");
    expect(await teamRow(t, teamId)).toMatchObject({
      plan: "pro",
      seatLimit: 3,
      billing: { customerId: "cust_1", subscriptionId: "sub_1", interval: "month", seats: 3, status: "active" },
    });
    expect(await users["tamsin@straye.dev"].as.query(api.billing.status, {})).toMatchObject({
      enabled: true,
      plan: "pro",
      seats: 3,
      seatsUsed: 1,
      canManage: true,
      // Pro has no weekly cap on agent calls to show (only a fair-use guard behind it).
      mcpWeekly: null,
    });
  });

  it("applies each event once, and never lets an older one undo a newer one", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    await deliver(t, checkoutCompleted(teamId, { units: 3, updated: 1_000 }));
    const fiveSeats = subscriptionEvent("subscription.update", { units: 5, updated: 3_000 });
    expect((await deliver(t, fiveSeats)).json?.outcome).toBe("pro with 5 seats, active");
    // Creem delivers the same event again.
    expect((await deliver(t, fiveSeats)).json?.outcome).toBe("duplicate");
    // An event about the subscription as it was before arrives late.
    const stale = subscriptionEvent("subscription.update", { units: 2, updated: 2_000 });
    expect((await deliver(t, stale)).json?.outcome).toBe("ignored: older than what is recorded");
    expect((await teamRow(t, teamId))?.billing?.seats).toBe(5);
    const events = await t.run((ctx) => ctx.db.query("billingEvents").collect());
    expect(events.map((row) => row.eventId).sort()).toHaveLength(3);
  });

  it("gives an unpaid workspace 14 days, then makes it read only until it pays", async () => {
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin", "maya@fieldnote.app": "editor" });
    const maya = users["maya@fieldnote.app"].as;
    await deliver(t, checkoutCompleted(teamId, { units: 2, updated: 1_000 }));
    await deliver(t, subscriptionEvent("subscription.past_due", { status: "past_due", units: 2, updated: 2_000 }));
    const since = (await teamRow(t, teamId))?.billing?.pastDueSince;
    expect(since).toBeGreaterThan(Date.now() - 60_000);
    // The payment failed some days ago (moving the clock instead would expire the test sessions).
    const failedDaysAgo = (days: number) =>
      t.run(async (ctx) => {
        const row = await ctx.db.get(teamId);
        if (row?.billing)
          await ctx.db.patch(teamId, { billing: { ...row.billing, pastDueSince: Date.now() - days * 86_400_000 } });
      });

    // Day 13: still working.
    await failedDaysAgo(13);
    expect(await t.mutation(internal.billing.dunning, {})).toBe(0);
    await maya.mutation(api.files.create, { name: "Still works" });

    // Day 15: read only. Opens, but nothing changes.
    await failedDaysAgo(15);
    expect(await t.mutation(internal.billing.dunning, {})).toBe(1);
    expect((await maya.query(api.billing.status, {})).readOnly).toBe(true);
    await expect(maya.mutation(api.files.create, { name: "Refused" })).rejects.toThrow(/read only/);
    const fileId = await t.run(
      async (ctx) => (await ctx.db.query("files").collect()).find((f) => !f.isScratchpad)?._id,
    );
    const claims = await maya.query(internal.rooms.claims, { fileId: fileId as Id<"files"> });
    expect(claims.role).toBe("viewer");

    // A payment goes through: writable again at once.
    await deliver(t, subscriptionEvent("subscription.paid", { units: 2, updated: 3_000 }));
    expect((await teamRow(t, teamId))?.billing).not.toHaveProperty("readOnlySince");
    expect((await teamRow(t, teamId))?.billing).not.toHaveProperty("pastDueSince");
    await maya.mutation(api.files.create, { name: "Works again" });
  });

  it("moves a workspace back to Free when its subscription ends", async () => {
    const t = setup();
    const { teamId } = await team(t, { "tamsin@straye.dev": "admin" });
    await deliver(t, checkoutCompleted(teamId, { units: 4, product: AGENCY_MONTHLY }));
    expect((await teamRow(t, teamId))?.plan).toBe("agency");
    await deliver(
      t,
      subscriptionEvent("subscription.expired", { status: "expired", updated: 5_000, product: AGENCY_MONTHLY }),
    );
    expect(await teamRow(t, teamId)).toMatchObject({ plan: "free", seatLimit: 2 });
  });

  it("records an event that changes nothing, and answers 200 so Creem stops sending it", async () => {
    const t = setup();
    await team(t, { "tamsin@straye.dev": "admin" });
    const refund = { id: "evt_refund", eventType: "refund.created", object: { id: "ref_1" } };
    expect(await deliver(t, refund)).toMatchObject({
      status: 200,
      json: { outcome: "recorded: refund.created changes nothing" },
    });
  });

  it("is off without Creem's keys: no webhook, no plans, nothing limited", async () => {
    vi.stubEnv("CREEM_API_KEY", "");
    const t = setup();
    const { teamId, users } = await team(t, { "tamsin@straye.dev": "admin" });
    expect((await deliver(t, checkoutCompleted(teamId))).status).toBe(404);
    expect(await users["tamsin@straye.dev"].as.query(api.billing.status, {})).toMatchObject({
      enabled: false,
      plan: "unlimited",
      seats: null,
      canManage: false,
    });
  });
});
