import { v } from "convex/values";
import {
  type CreemConfig,
  createCheckout,
  creemConfig,
  customerPortal,
  type Invoice,
  listInvoices,
  setSubscriptionSeats,
} from "../ee/billing/creem";
import { type CreemEvent, readEvent } from "../ee/billing/events";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { memberQuery, publicFunction, refuse, requireRole, teamKind } from "./lib/access";
import { siteUrl } from "./lib/env";
import { seatsTaken } from "./lib/features";
import { utcDay } from "./lib/keys";
import { weeklyMcpCalls } from "./lib/limits";
import { billedTeam, billingOn, PLAN_LIMITS, planOf, readOnly, seatsOf } from "./lib/plans";
import { storageOf } from "./lib/storage";
import { plan as planValidator } from "./schema";

// Hosted Straye's billing, through Creem (ee/billing). Off unless CREEM_API_KEY and CREEM_WEBHOOK_SECRET are set:
// then every workspace is unlimited (lib/plans.ts) and these functions say billing is off.
//
// A workspace starts on Free. Checkout buys Pro or Agency for some number of editor seats; Creem's webhooks
// (POST /creem/webhook, http.ts) are the only thing that changes a workspace's plan, so the workspace follows what
// Creem has, whatever the browser did. A failed payment starts a 14 day grace period, after which the workspace is
// read only until it pays (dunning, below).

/** Subscription statuses that are over: the workspace is back on Free and may subscribe again. */
const ENDED = new Set(["canceled", "expired"]);

/** Days of failed payments before a workspace goes read only. */
export const GRACE_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

const interval = v.union(v.literal("month"), v.literal("year"));
const paidPlan = v.union(v.literal("pro"), v.literal("agency"));

function config(): CreemConfig {
  const found = creemConfig();
  if (!found) refuse("Billing isn't set up on this Straye.");
  return found;
}

/** The workspace's plan as the settings page shows it. */
export const status = memberQuery({
  args: {},
  returns: v.object({
    enabled: v.boolean(),
    plan: v.union(planValidator, v.literal("unlimited")),
    /** Seats it may fill, and how many are filled (members plus pending invites). */
    seats: v.union(v.null(), v.number()),
    seatsUsed: v.number(),
    interval: v.union(v.null(), interval),
    status: v.union(v.null(), v.string()),
    periodEnd: v.union(v.null(), v.number()),
    cancelAt: v.union(v.null(), v.number()),
    pastDueSince: v.union(v.null(), v.number()),
    readOnly: v.boolean(),
    /** Who may change it: admins of a workspace that isn't a client workspace (those are billed to their controller). */
    canManage: v.boolean(),
    /** MCP calls in the last 7 days, and the plan's weekly cap (null: no weekly cap). */
    mcpCalls: v.number(),
    mcpWeekly: v.union(v.null(), v.number()),
    /** Days of version history the plan keeps (null: all of it). */
    historyDays: v.union(v.null(), v.number()),
    /** Bytes of uploads and team fonts kept, pooled with the paying workspace's clients, and the plan's storage. */
    storageUsed: v.number(),
    storageLimit: v.union(v.null(), v.number()),
    /** The agency that pays, for a client workspace: it has no bill of its own to show. */
    paidBy: v.union(v.null(), v.string()),
  }),
  handler: async (ctx) => {
    // A client workspace shows its agency's plan and bill: the agency pays for it (lib/plans.ts billedTeam).
    const own = ctx.access.team;
    const team = await billedTeam(ctx, own);
    // Seats stay the workspace's own: a client workspace has the seats its agency gave it.
    const seats = teamKind(own) === "client" ? (own.seatLimit ?? Number.POSITIVE_INFINITY) : seatsOf(team);
    const weekly = weeklyMcpCalls(team);
    const history = PLAN_LIMITS[planOf(team)].historyDays;
    const storage = await storageOf(ctx, team._id);
    // The last 7 UTC days of the usage rows the MCP server writes (mcp.ts begin): one per key or connection a day.
    let mcpCalls = 0;
    for (let back = 0; back < 7; back++) {
      const day = utcDay(Date.now() - back * DAY);
      const rows = await ctx.db
        .query("mcpUsage")
        .withIndex("by_team_day", (q) => q.eq("teamId", own._id).eq("day", day))
        .collect();
      for (const row of rows) mcpCalls += row.count;
    }
    return {
      enabled: billingOn(),
      plan: planOf(team),
      seats: Number.isFinite(seats) ? seats : null,
      seatsUsed: await seatsTaken(ctx, own),
      interval: team.billing?.interval ?? null,
      status: team.billing?.status ?? null,
      periodEnd: team.billing?.periodEnd ?? null,
      cancelAt: team.billing?.cancelAt ?? null,
      pastDueSince: team.billing?.pastDueSince ?? null,
      readOnly: readOnly(team),
      canManage: ctx.access.member.role === "admin" && teamKind(own) !== "client" && billingOn(),
      mcpCalls,
      // Only an advertised cap (Free); a paid plan's fair-use guard isn't a limit to show.
      mcpWeekly: Number.isFinite(weekly) && PLAN_LIMITS[planOf(team)].mcpCapShown ? weekly : null,
      historyDays: Number.isFinite(history) ? history : null,
      storageUsed: storage.used,
      storageLimit: Number.isFinite(storage.limit) ? storage.limit : null,
      paidBy: team._id === own._id ? null : team.name,
    };
  },
});

/** The admin's workspace, for the billing actions: refuses anyone who can't manage its billing. */
export const manager = internalQuery({
  args: {},
  returns: v.object({
    teamId: v.id("teams"),
    email: v.string(),
    customerId: v.union(v.null(), v.string()),
    subscriptionId: v.union(v.null(), v.string()),
    seatsUsed: v.number(),
  }),
  handler: async (ctx) => {
    const access = await requireRole(ctx, "admin");
    if (teamKind(access.team) === "client") refuse("The team that manages this workspace pays for it.");
    return {
      teamId: access.team._id,
      email: access.member.email,
      customerId: access.team.billing?.customerId ?? null,
      // An ended subscription is kept for its history (stale events), but doesn't stop a new checkout.
      subscriptionId:
        access.team.billing && !ENDED.has(access.team.billing.status) ? access.team.billing.subscriptionId : null,
      seatsUsed: await seatsTaken(ctx, access.team),
    };
  },
});

/** Starts Creem's hosted checkout for a plan; the browser goes to the URL this answers. */
export const startCheckout = publicFunction(
  action({
    args: { plan: paidPlan, interval, seats: v.number() },
    returns: v.string(),
    handler: async (ctx, args): Promise<string> => {
      const creem = config();
      const me = await ctx.runQuery(internal.billing.manager, {});
      if (me.subscriptionId) refuse("This workspace already has a plan. Change it from Manage billing.");
      const productId = creem.products[args.plan][args.interval];
      if (!productId) refuse("That plan isn't on sale here yet.");
      const seats = Math.floor(args.seats);
      if (!(seats >= 1 && seats <= 500)) refuse("Choose between 1 and 500 seats.");
      if (seats < me.seatsUsed) refuse(`This workspace has ${me.seatsUsed} people. Choose at least that many seats.`);
      const checkout = await createCheckout(creem, {
        productId,
        units: seats,
        email: me.email,
        successUrl: `${siteUrl()}/team/billing?checkout=done`,
        requestId: `${me.teamId}:${Date.now()}`,
        metadata: { teamId: me.teamId },
      });
      return checkout.checkout_url;
    },
  }),
);

/** A link to Creem's customer portal for the workspace's card, invoices and cancelling. */
export const portal = publicFunction(
  action({
    args: {},
    returns: v.string(),
    handler: async (ctx): Promise<string> => {
      const creem = config();
      const me = await ctx.runQuery(internal.billing.manager, {});
      if (!me.customerId) refuse("This workspace hasn't paid for a plan yet.");
      return customerPortal(creem, me.customerId);
    },
  }),
);

/** The workspace's latest charges from Creem, for admins; empty before its first checkout. */
export const invoices = publicFunction(
  action({
    args: {},
    returns: v.array(
      v.object({
        id: v.string(),
        at: v.number(),
        description: v.string(),
        amount: v.number(),
        currency: v.string(),
        status: v.string(),
      }),
    ),
    handler: async (ctx): Promise<Invoice[]> => {
      const creem = config();
      const me = await ctx.runQuery(internal.billing.manager, {});
      if (!me.customerId) return [];
      return listInvoices(creem, me.customerId);
    },
  }),
);

/** Changes how many seats the plan pays for. The webhook that follows updates the workspace. */
export const setSeats = publicFunction(
  action({
    args: { seats: v.number() },
    returns: v.null(),
    handler: async (ctx, args): Promise<null> => {
      const creem = config();
      const me = await ctx.runQuery(internal.billing.manager, {});
      if (!me.subscriptionId) refuse("Choose a plan first.");
      const seats = Math.floor(args.seats);
      if (!(seats >= 1 && seats <= 500)) refuse("Choose between 1 and 500 seats.");
      if (seats < me.seatsUsed)
        refuse(`${me.seatsUsed} people are using seats. Remove someone first, or keep at least ${me.seatsUsed}.`);
      await setSubscriptionSeats(creem, me.subscriptionId, seats);
      return null;
    },
  }),
);

/** The workspace a webhook is about: our id from checkout metadata, else its subscription, else its customer. */
async function teamFor(
  ctx: MutationCtx,
  ref: { teamId?: string; subscriptionId?: string; customerId?: string },
): Promise<Doc<"teams"> | null> {
  const id = ref.teamId ? ctx.db.normalizeId("teams", ref.teamId) : null;
  if (id) {
    const team = await ctx.db.get(id);
    if (team) return team;
  }
  if (ref.subscriptionId) {
    const team = await ctx.db
      .query("teams")
      .withIndex("by_subscription", (q) => q.eq("billing.subscriptionId", ref.subscriptionId))
      .first();
    if (team) return team;
  }
  if (ref.customerId) {
    return await ctx.db
      .query("teams")
      .withIndex("by_customer", (q) => q.eq("billing.customerId", ref.customerId))
      .first();
  }
  return null;
}

/**
 * Applies one verified webhook event, once: a repeated delivery (same event id) is skipped, and an event about an
 * older state of the subscription than the one recorded (Creem's updated_at) changes nothing. Answers what it did,
 * for the log.
 */
export const applyEvent = internalMutation({
  args: { event: v.any() },
  returns: v.string(),
  handler: async (ctx, { event: raw }) => {
    const event = raw as CreemEvent;
    if (!event?.id || !event.eventType) return "ignored: not an event";
    const seen = await ctx.db
      .query("billingEvents")
      .withIndex("by_event", (q) => q.eq("eventId", event.id))
      .unique();
    if (seen) return "duplicate";
    const creem = creemConfig();
    if (!creem) return "ignored: billing is off";
    const { ref, change } = readEvent(creem, event);
    const team = await teamFor(ctx, ref);
    await ctx.db.insert("billingEvents", {
      eventId: event.id,
      type: event.eventType,
      ...(team ? { teamId: team._id } : {}),
      receivedAt: Date.now(),
    });
    if (change.kind === "none") return `recorded: ${change.reason}`;
    if (!team) return "ignored: no workspace for it";
    const current = team.billing;
    if (current && current.subscriptionId === change.subscriptionId && change.updatedAt < current.updatedAt)
      return "ignored: older than what is recorded";
    // Another subscription than the recorded one takes over only with a newer state: a late event about one that was
    // replaced (it ended, the workspace subscribed again) is older than its successor and changes nothing.
    if (current && current.subscriptionId !== change.subscriptionId && change.updatedAt <= current.updatedAt)
      return "ignored: about a subscription that was replaced";
    if (change.kind === "ended") {
      if (current && current.subscriptionId !== change.subscriptionId) return "ignored: not its current subscription";
      await ctx.db.patch(team._id, {
        plan: "free",
        seatLimit: PLAN_LIMITS.free.seats,
        ...(current
          ? {
              // Over and done: nothing is late any more, so neither the grace period nor read only carries on.
              billing: {
                ...current,
                status: change.status,
                updatedAt: change.updatedAt,
                pastDueSince: undefined,
                readOnlySince: undefined,
              },
            }
          : {}),
      });
      return `ended: back to free`;
    }
    const now = Date.now();
    const pastDueSince =
      change.pastDue === "set"
        ? (current?.pastDueSince ?? now)
        : change.pastDue === "clear"
          ? undefined
          : current?.pastDueSince;
    await ctx.db.patch(team._id, {
      plan: change.plan,
      seatLimit: Math.max(change.seats, PLAN_LIMITS[change.plan].seats),
      billing: {
        customerId: change.customerId,
        subscriptionId: change.subscriptionId,
        status: change.status,
        interval: change.interval,
        seats: change.seats,
        ...(change.periodEnd !== undefined ? { periodEnd: change.periodEnd } : {}),
        ...(change.cancelAt !== undefined ? { cancelAt: change.cancelAt } : {}),
        ...(pastDueSince !== undefined ? { pastDueSince } : {}),
        // Paying again lifts read only at once; otherwise it stays as the dunning job left it.
        ...(pastDueSince !== undefined && current?.readOnlySince !== undefined
          ? { readOnlySince: current.readOnlySince }
          : {}),
        updatedAt: change.updatedAt,
      },
    });
    return `${change.plan} with ${change.seats} seats, ${change.status}`;
  },
});

/**
 * Daily: a workspace whose payment has failed for GRACE_DAYS goes read only (lib/plans.ts readOnly) until a payment
 * goes through. Billing-on deployments only.
 */
export const dunning = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    if (!billingOn()) return 0;
    const cutoff = Date.now() - GRACE_DAYS * DAY;
    let changed = 0;
    const due = ctx.db
      .query("teams")
      .withIndex("by_past_due", (q) => q.gt("billing.pastDueSince", 0).lte("billing.pastDueSince", cutoff));
    for await (const team of due) {
      const billing = team.billing;
      if (!billing || billing.readOnlySince !== undefined || ENDED.has(billing.status)) continue;
      await ctx.db.patch(team._id, { billing: { ...billing, readOnlySince: Date.now() } });
      changed += 1;
    }
    return changed;
  },
});
