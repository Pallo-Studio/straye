import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

// What each plan allows. Billing (ee/billing, convex/billing.ts) decides which plan a workspace is on; core code
// only reads the limits here. Where billing is off (no Creem keys, as on a self-hosted Straye) every workspace is
// "unlimited" and none of this applies.

export type Plan = "free" | "pro" | "agency";

export type Limits = {
  /** Editor seats a workspace on the plan starts with; paid plans buy more per seat. */
  seats: number;
  /**
   * MCP calls a week, per editor seat, pooled across the workspace. On Free it is the advertised allowance; on paid
   * plans there is no weekly cap to speak of, and this is only a fair-use guard against a runaway agent (far above
   * what a person working with agents reaches), so the app shows it nowhere.
   */
  mcpCallsPerWeekPerSeat: number;
  /** Whether the weekly MCP allowance is a cap the plan advertises (Free) or a hidden fair-use guard (paid). */
  mcpCapShown: boolean;
  /** File and asset storage, per editor seat, pooled across the workspace. */
  storageBytesPerSeat: number;
  /** How far back version history goes. Infinity: all of it. */
  historyDays: number;
  /** Whether it may make client workspaces (Organisations). */
  clientWorkspaces: boolean;
};

const GB = 1024 ** 3;

/**
 * Paid plans' fair-use guard on agent calls, per editor a week: no weekly cap a person working with agents meets
 * (2,800 calls a day). Set so the worst case costs about what the seat earns (a cloud MCP call is about $0.00015 on
 * Convex, so 20,000 a week is about $13 a month against $12 to $25); raise it once the MCP cost work and the local
 * server (calls on the person's own machine cost nothing) bring that down.
 */
export const FAIR_USE_MCP_CALLS = 20_000;

export const PLAN_LIMITS: Record<Plan | "unlimited", Limits> = {
  free: {
    seats: 2,
    // Free's 250 calls a week are the workspace's, not per seat.
    mcpCallsPerWeekPerSeat: 125,
    mcpCapShown: true,
    storageBytesPerSeat: GB / 2,
    historyDays: 7,
    clientWorkspaces: false,
  },
  pro: {
    seats: 1,
    mcpCallsPerWeekPerSeat: FAIR_USE_MCP_CALLS,
    mcpCapShown: false,
    storageBytesPerSeat: 50 * GB,
    historyDays: Number.POSITIVE_INFINITY,
    clientWorkspaces: false,
  },
  agency: {
    seats: 1,
    mcpCallsPerWeekPerSeat: FAIR_USE_MCP_CALLS,
    mcpCapShown: false,
    storageBytesPerSeat: 200 * GB,
    historyDays: Number.POSITIVE_INFINITY,
    clientWorkspaces: true,
  },
  unlimited: {
    seats: Number.POSITIVE_INFINITY,
    mcpCallsPerWeekPerSeat: Number.POSITIVE_INFINITY,
    mcpCapShown: false,
    storageBytesPerSeat: Number.POSITIVE_INFINITY,
    historyDays: Number.POSITIVE_INFINITY,
    clientWorkspaces: true,
  },
};

/** Whether this deployment bills: Creem's API key and webhook secret are set (ee/billing/creem.ts). */
export function billingOn(): boolean {
  return Boolean(process.env.CREEM_API_KEY?.trim() && process.env.CREEM_WEBHOOK_SECRET?.trim());
}

/**
 * The workspace whose plan and bill apply to this one: a client workspace's controller, which pays for it (the
 * client has no plan or billing of its own), else the workspace itself. Every plan check (limits, history, read
 * only, quotas) takes this, so a client workspace gets its agency's plan and is pooled with it.
 */
export async function billedTeam(ctx: QueryCtx, team: Doc<"teams">): Promise<Doc<"teams">> {
  if (team.kind !== "client" || !team.managedBy) return team;
  return (await ctx.db.get(team.managedBy)) ?? team;
}

/** The plan whose limits apply to a workspace: its own, Free when it never paid, unlimited where billing is off. */
export function planOf(team: Pick<Doc<"teams">, "plan">): Plan | "unlimited" {
  if (!billingOn()) return "unlimited";
  return team.plan ?? "free";
}

/** Seats a workspace on its plan has: what it pays for, or the plan's own. */
export function seatsOf(team: Pick<Doc<"teams">, "plan" | "billing">): number {
  const plan = planOf(team);
  if (plan === "unlimited") return Number.POSITIVE_INFINITY;
  if (plan !== "free" && team.billing) return Math.max(team.billing.seats, PLAN_LIMITS[plan].seats);
  return PLAN_LIMITS[plan].seats;
}

/** Read only after 14 days of failed payments (convex/billing.ts dunning): it opens, but nothing in it changes. */
export function readOnly(team: Pick<Doc<"teams">, "billing">): boolean {
  return billingOn() && team.billing?.readOnlySince !== undefined;
}

export const READ_ONLY_MESSAGE =
  "This workspace is read only because its payment failed. An admin can update the card in Settings, Billing.";

/** The oldest version a workspace's plan shows and restores (Free: 7 days back). 0: all of them. */
export function historyStart(team: Pick<Doc<"teams">, "plan">, now = Date.now()): number {
  const days = PLAN_LIMITS[planOf(team)].historyDays;
  return Number.isFinite(days) ? now - days * 24 * 60 * 60 * 1000 : 0;
}

/** When a version was saved, from its key (snapshots/<fileId>/<ms>-<hex>.json, docWork.ts saveVersion). */
export function versionSavedAt(key: string): number | null {
  const match = /\/(\d+)-[a-f0-9]{16}\.json$/.exec(key);
  return match ? Number(match[1]) : null;
}

export const HISTORY_MESSAGE = "Free keeps 7 days of history. Upgrade to Pro to open older versions.";
