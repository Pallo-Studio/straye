import { Button, cn, Input, Segmented, useToast } from "@straye/ui";
import { createFileRoute } from "@tanstack/react-router";
import { useAction } from "convex/react";
import { useEffect, useState } from "react";
import { errorMessage, shortDate } from "~/lib/format";
import { useQuery } from "~/lib/live";
import { prefetchLive } from "~/lib/prefetch";
import { api } from "../../../convex/_generated/api";

type Search = { checkout?: string };

export const Route = createFileRoute("/_app/team/billing")({
  // Creem's checkout sends the browser back here with ?checkout=done once it is paid.
  validateSearch: (search: Record<string, unknown>): Search => ({
    checkout: typeof search.checkout === "string" ? search.checkout : undefined,
  }),
  head: () => ({ meta: [{ title: "Billing | Straye" }] }),
  loader: ({ context }) => prefetchLive(context.queryClient, api.billing.status, {}),
  component: Billing,
});

type Interval = "month" | "year";
type PaidPlan = "pro" | "agency";

/** Per editor seat, a month: the yearly price is billed once a year. */
const PRICES: Record<PaidPlan, Record<Interval, number>> = {
  pro: { month: 15, year: 12 },
  agency: { month: 25, year: 20 },
};

const PLAN_NAMES = { free: "Free", pro: "Pro", agency: "Agency", unlimited: "Unlimited" } as const;

const PLAN_POINTS: Record<PaidPlan, string[]> = {
  pro: ["10,000 MCP calls a week per editor", "50 GB per editor", "All version history", "Video export"],
  agency: ["25,000 MCP calls a week per editor", "200 GB per editor", "Client workspaces", "All version history"],
};

const INTERVALS = [
  { value: "year", label: "Yearly" },
  { value: "month", label: "Monthly" },
] as const;

function Billing() {
  const status = useQuery(api.billing.status, {});
  const { checkout } = Route.useSearch();
  const notify = useToast();

  useEffect(() => {
    if (checkout === "done") notify("Payment received. Your plan switches over in a moment.");
  }, [checkout, notify]);

  if (!status) return null;
  if (!status.enabled) {
    return (
      <p className="pt-6 text-sm leading-[18px] text-text-2">
        Billing is off on this Straye. Every workspace here has everything, with no limits.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-8 pt-6">
      <Current status={status} />
      {status.canManage && status.plan === "free" && <ChoosePlan seatsUsed={status.seatsUsed} />}
      {status.canManage && status.plan !== "free" && (
        <ChangeSeats current={status.seats ?? 1} used={status.seatsUsed} />
      )}
      {!status.canManage && (
        <p className="text-[13px] leading-4 text-text-2">Only admins of this workspace can change its plan.</p>
      )}
    </div>
  );
}

type Status = NonNullable<ReturnType<typeof useQuery<typeof api.billing.status>>>;

function Current({ status }: { status: Status }) {
  const openPortal = useAction(api.billing.portal);
  const notify = useToast();
  const [busy, setBusy] = useState(false);
  const paid = status.plan === "pro" || status.plan === "agency";
  const line = status.readOnly
    ? "Read only: the last payment failed more than 14 days ago. Update the card to bring it back."
    : status.pastDueSince
      ? `The last payment failed on ${shortDate(status.pastDueSince)}. Update the card within 14 days to keep editing.`
      : status.cancelAt
        ? `Ends on ${shortDate(status.cancelAt)}, then moves to Free.`
        : paid && status.periodEnd
          ? `Renews on ${shortDate(status.periodEnd)}, billed ${status.interval === "year" ? "yearly" : "monthly"}.`
          : "2 editors, 250 MCP calls a week, 1 GB and 7 days of history.";

  async function manage() {
    setBusy(true);
    try {
      window.location.assign(await openPortal({}));
    } catch (failure) {
      notify(errorMessage(failure), { tone: "error" });
      setBusy(false);
    }
  }

  return (
    <section
      className={cn(
        "flex flex-wrap items-center justify-between gap-4 rounded-[14px] bg-card p-5 shadow-[0_0_0_1px_var(--color-border)]",
        (status.readOnly || status.pastDueSince !== null) && "shadow-[0_0_0_1px_var(--color-danger-text)]",
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-[13px] leading-4 text-text-2">Current plan</p>
        <p className="text-xl leading-6 font-semibold">{PLAN_NAMES[status.plan]}</p>
        <p
          className={cn(
            "text-[13px] leading-[18px]",
            status.readOnly || status.pastDueSince !== null ? "text-danger-text" : "text-text-2",
          )}
        >
          {line}
        </p>
      </div>
      <div className="flex flex-col items-end gap-2 max-sm:items-start">
        <p className="text-sm leading-[18px] tabular-nums">
          {status.seatsUsed} of {status.seats ?? "unlimited"} seats used
        </p>
        {status.canManage && paid && (
          <Button variant="secondary" onClick={() => void manage()} disabled={busy}>
            {busy ? "Opening" : "Manage billing"}
          </Button>
        )}
      </div>
    </section>
  );
}

function ChoosePlan({ seatsUsed }: { seatsUsed: number }) {
  const startCheckout = useAction(api.billing.startCheckout);
  const notify = useToast();
  const [interval, setInterval] = useState<Interval>("year");
  const [seats, setSeats] = useState(String(Math.max(seatsUsed, 1)));
  const [busy, setBusy] = useState<PaidPlan | null>(null);
  const count = Math.max(1, Math.floor(Number(seats) || 0));

  async function buy(plan: PaidPlan) {
    setBusy(plan);
    try {
      window.location.assign(await startCheckout({ plan, interval, seats: count }));
    } catch (failure) {
      notify(errorMessage(failure), { tone: "error" });
      setBusy(null);
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-base leading-5 font-semibold">Upgrade</h2>
          <p className="text-[13px] leading-4 text-text-2">Pay per editor. Viewers and guests are always free.</p>
        </div>
        <div className="flex items-center gap-3">
          <label htmlFor="checkout-seats" className="flex items-center gap-2 text-[13px] leading-4 text-text-2">
            Editors
            <Input
              id="checkout-seats"
              aria-label="Editor seats"
              type="number"
              min={Math.max(seatsUsed, 1)}
              max={500}
              value={seats}
              onChange={(event) => setSeats(event.target.value)}
              className="w-[72px]"
            />
          </label>
          <Segmented label="Billing interval" options={INTERVALS} value={interval} onChange={setInterval} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 max-sm:grid-cols-1">
        {(["pro", "agency"] as const).map((plan) => (
          <div
            key={plan}
            className="flex flex-col gap-4 rounded-[14px] bg-card p-5 shadow-[0_0_0_1px_var(--color-border)]"
          >
            <div className="flex flex-col gap-1">
              <p className="text-base leading-5 font-semibold">{PLAN_NAMES[plan]}</p>
              <p className="text-sm leading-[18px]">
                <span className="text-2xl leading-7 font-semibold tabular-nums">${PRICES[plan][interval]}</span>
                <span className="text-text-2"> per editor a month{interval === "year" ? ", billed yearly" : ""}</span>
              </p>
            </div>
            <ul className="flex flex-col gap-1.5 text-[13px] leading-[18px] text-text-2">
              {PLAN_POINTS[plan].map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
            <Button
              variant={plan === "pro" ? "primary" : "secondary"}
              className="mt-auto w-full"
              disabled={busy !== null}
              onClick={() => void buy(plan)}
            >
              {busy === plan
                ? "Opening checkout"
                : `Get ${PLAN_NAMES[plan]} for $${PRICES[plan][interval] * count * (interval === "year" ? 12 : 1)}${interval === "year" ? " a year" : " a month"}`}
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

function ChangeSeats({ current, used }: { current: number; used: number }) {
  const setSeatsAction = useAction(api.billing.setSeats);
  const notify = useToast();
  const [seats, setSeats] = useState(String(current));
  const [busy, setBusy] = useState(false);
  useEffect(() => setSeats(String(current)), [current]);
  const count = Math.floor(Number(seats) || 0);

  async function save() {
    setBusy(true);
    try {
      await setSeatsAction({ seats: count });
      notify("Seats changed. Your plan updates in a moment.");
    } catch (failure) {
      notify(errorMessage(failure), { tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-wrap items-center justify-between gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-base leading-5 font-semibold">Editor seats</h2>
        <p className="text-[13px] leading-4 text-text-2">
          {used} in use. Adding seats charges the difference now; removing them credits the next bill.
        </p>
      </div>
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Input
          aria-label="Editor seats"
          type="number"
          min={Math.max(used, 1)}
          max={500}
          value={seats}
          onChange={(event) => setSeats(event.target.value)}
          className="w-[72px]"
        />
        <Button type="submit" variant="secondary" disabled={busy || count === current || count < Math.max(used, 1)}>
          {busy ? "Saving" : "Save seats"}
        </Button>
      </form>
    </section>
  );
}
