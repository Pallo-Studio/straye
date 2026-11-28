// What a Creem webhook event means for a workspace's billing, as a pure function of the event: convex/billing.ts
// finds the workspace and applies it. Licensed under ee/LICENSE.

import { type CreemConfig, type Interval, type PaidPlan, productPlan } from "./creem";

export type CreemEvent = { id: string; eventType: string; created_at?: number; object?: Record<string, unknown> };

/** Where the event points: our team id (checkout metadata), its subscription, or its customer. */
export type TeamRef = { teamId?: string; subscriptionId?: string; customerId?: string };

export type BillingChange =
  /** The workspace pays for `plan` with `seats` seats; `pastDue` from a failed payment, cleared by a paid one. */
  | {
      kind: "subscription";
      plan: PaidPlan;
      interval: Interval;
      customerId: string;
      subscriptionId: string;
      status: string;
      seats: number;
      periodEnd?: number;
      cancelAt?: number;
      pastDue: "set" | "clear" | "keep";
      updatedAt: number;
    }
  /** The subscription ended: back to Free. */
  | { kind: "ended"; subscriptionId: string; status: string; updatedAt: number }
  /** Nothing to change (a refund, a dispute, another product): recorded only. */
  | { kind: "none"; reason: string };

const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const idOf = (value: unknown) => str(value) ?? str((value as { id?: unknown } | null)?.id);
const time = (value: unknown) => {
  const at = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? at : undefined;
};

const PAST_DUE = new Set(["past_due", "unpaid"]);
const ENDED = new Set(["canceled", "expired"]);

/** The workspace an event is about, and what changes, or why nothing does. */
export function readEvent(config: CreemConfig, event: CreemEvent): { ref: TeamRef; change: BillingChange } {
  const object = event.object ?? {};
  const type = event.eventType;
  if (type === "checkout.completed") {
    const subscription = (object.subscription ?? {}) as Record<string, unknown>;
    const metadata = (object.metadata ?? subscription.metadata ?? {}) as Record<string, unknown>;
    const ref = { teamId: str(metadata.teamId), subscriptionId: idOf(subscription), customerId: idOf(object.customer) };
    const product = productPlan(config, idOf(object.product) ?? "");
    if (!product || !ref.subscriptionId || !ref.customerId)
      return { ref, change: { kind: "none", reason: "not a Straye subscription" } };
    return {
      ref,
      change: {
        kind: "subscription",
        ...product,
        customerId: ref.customerId,
        subscriptionId: ref.subscriptionId,
        status: str(subscription.status) ?? "active",
        seats: Math.max(1, Number(object.units) || 1),
        periodEnd: time(subscription.current_period_end_date),
        pastDue: "keep",
        updatedAt: time(subscription.updated_at) ?? event.created_at ?? 0,
      },
    };
  }
  if (type.startsWith("subscription.")) {
    const metadata = (object.metadata ?? {}) as Record<string, unknown>;
    const ref = { teamId: str(metadata.teamId), subscriptionId: idOf(object), customerId: idOf(object.customer) };
    const status = str(object.status) ?? type.slice("subscription.".length);
    const updatedAt = time(object.updated_at) ?? event.created_at ?? 0;
    if (!ref.subscriptionId) return { ref, change: { kind: "none", reason: "no subscription id" } };
    if (ENDED.has(status) || type === "subscription.expired" || type === "subscription.canceled")
      return { ref, change: { kind: "ended", subscriptionId: ref.subscriptionId, status, updatedAt } };
    const product = productPlan(config, idOf(object.product) ?? "");
    if (!product || !ref.customerId) return { ref, change: { kind: "none", reason: "not a Straye subscription" } };
    const items = (object.items ?? []) as { units?: unknown }[];
    const failed = PAST_DUE.has(status) || type === "subscription.past_due" || type === "subscription.unpaid";
    return {
      ref,
      change: {
        kind: "subscription",
        ...product,
        customerId: ref.customerId,
        subscriptionId: ref.subscriptionId,
        status: failed ? "past_due" : status,
        seats: Math.max(1, Number(items[0]?.units) || 1),
        periodEnd: time(object.current_period_end_date),
        cancelAt:
          status === "scheduled_cancel" || type === "subscription.scheduled_cancel"
            ? time(object.current_period_end_date)
            : undefined,
        // Only a collected payment proves the card works again; an update or activation leaves it as it was.
        pastDue: failed ? "set" : type === "subscription.paid" ? "clear" : "keep",
        updatedAt,
      },
    };
  }
  return { ref: {}, change: { kind: "none", reason: `${type} changes nothing` } };
}
