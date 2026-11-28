import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError } from "convex/values";
import { components } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { PLAN_LIMITS, planOf, seatsOf } from "./plans";

// Rate limits (abuse) and the weekly MCP quota (plans). Token buckets in the rate limiter component: one small read
// and write per check, however many calls came before.

const WEEK = 7 * 24 * HOUR;

export const rateLimiter = new RateLimiter(components.rateLimiter, {
  /** New accounts from one client address (or, without one, from everyone together). */
  signUp: { kind: "token bucket", rate: 5, period: HOUR, capacity: 5 },
  signUpEveryone: { kind: "token bucket", rate: 300, period: HOUR, capacity: 60 },
  /** Password sign-ins for one address. */
  signIn: { kind: "token bucket", rate: 10, period: 10 * MINUTE, capacity: 10 },
  /** Reset and confirm emails to one address. */
  emailLink: { kind: "token bucket", rate: 5, period: HOUR, capacity: 3 },
  /** MCP calls by one key or connection, whatever the plan: a runaway agent loop stops here. */
  mcpBurst: { kind: "token bucket", rate: 120, period: MINUTE, capacity: 60 },
});

export type AuthLimit = "signUp" | "signIn" | "emailLink";

/** Throws a 429-style error when the limit is used up. */
export async function limitOrThrow(ctx: MutationCtx, name: AuthLimit | "mcpBurst" | "signUpEveryone", key: string) {
  const status = await rateLimiter.limit(ctx, name, { key });
  if (!status.ok) {
    throw new ConvexError({
      code: "rate_limited",
      message: `Too many tries. Wait ${waitText(status.retryAfter)}, then try again.`,
      retryAfter: status.retryAfter,
    });
  }
}

/** MCP calls a week the workspace's plan and seats allow, or Infinity where billing is off. */
export function weeklyMcpCalls(team: Pick<Doc<"teams">, "plan" | "billing">): number {
  const plan = planOf(team);
  return PLAN_LIMITS[plan].mcpCallsPerWeekPerSeat * seatsOf(team);
}

/**
 * Spends one MCP call from the workspace's weekly allowance. The allowance refills steadily over the week rather
 * than all at once on a set day, so a workspace that hits it gets calls back within hours, not days.
 */
export async function spendMcpCall(ctx: MutationCtx, team: Doc<"teams">) {
  const weekly = weeklyMcpCalls(team);
  if (!Number.isFinite(weekly)) return;
  const status = await rateLimiter.limit(ctx, "mcpWeek", {
    key: team._id,
    config: { kind: "token bucket", rate: weekly, period: WEEK, capacity: weekly },
  });
  if (!status.ok) {
    const plan = planOf(team);
    throw new ConvexError({
      code: "quota",
      message:
        plan === "free"
          ? `This workspace has used its ${weekly.toLocaleString("en-US")} agent calls for the week. More come back in ${waitText(status.retryAfter)}, or upgrade to Pro for no weekly cap.`
          : `Your agents passed the fair-use limit of ${weekly.toLocaleString("en-US")} calls this week, which usually means one is stuck in a loop. More come back in ${waitText(status.retryAfter)}. Write to us if your team needs more.`,
      retryAfter: status.retryAfter,
    });
  }
}

function waitText(ms: number | undefined): string {
  const minutes = Math.max(1, Math.ceil((ms ?? 0) / MINUTE));
  if (minutes < 60) return minutes === 1 ? "a minute" : `${minutes} minutes`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? "an hour" : `${hours} hours`;
}
