import { Button, cn, Segmented, useToast } from "@straye/ui";
import { createFileRoute } from "@tanstack/react-router";
import { useAction } from "convex/react";
import { type ReactNode, useEffect, useState } from "react";
import { CheckIcon, MinusIcon, PlusIcon } from "~/components/icons";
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
type Status = NonNullable<ReturnType<typeof useQuery<typeof api.billing.status>>>;

/** Per editor seat, a month; the yearly price is billed once a year. */
const PRICES: Record<PaidPlan, Record<Interval, number>> = {
  pro: { month: 15, year: 12 },
  agency: { month: 25, year: 20 },
};

const PLAN_NAMES = { free: "Free", pro: "Pro", agency: "Agency", unlimited: "Unlimited" } as const;

const PLANS: { id: "free" | PaidPlan; blurb: string; points: string[] }[] = [
  {
    id: "free",
    blurb: "For trying Straye with a friend.",
    points: ["2 editors", "250 agent calls a week", "1 GB of storage", "7 days of history"],
  },
  {
    id: "pro",
    blurb: "For designers and small teams.",
    points: ["Agents over MCP, no weekly cap", "50 GB per editor", "All version history", "Video export"],
  },
  {
    id: "agency",
    blurb: "For studios working for clients.",
    points: ["Everything in Pro", "Client workspaces", "200 GB per editor", "All version history"],
  },
];

const INTERVALS = [
  { value: "year", label: "Yearly" },
  { value: "month", label: "Monthly" },
] as const;

const MAX_SEATS = 500;
const HATCH = "repeating-linear-gradient(135deg, var(--color-line) 0 1px, transparent 1px 4px)";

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
  const paid = status.plan === "pro" || status.plan === "agency";
  return (
    <div className="flex flex-col gap-6 pt-6">
      <PaymentBanner status={status} />
      <CurrentPlan status={status} />
      <Usage status={status} />
      {status.canManage && !paid && <ChoosePlan seatsUsed={status.seatsUsed} />}
      {status.canManage && paid && (
        <ChangeSeats
          plan={status.plan as PaidPlan}
          interval={status.interval ?? "month"}
          current={status.seats ?? 1}
          used={status.seatsUsed}
        />
      )}
      {!status.canManage && (
        <p className="text-[13px] leading-[18px] text-text-2">Only admins of this workspace can change its plan.</p>
      )}
    </div>
  );
}

/** $12 with a small raised dollar sign, the way prices are set across the page. */
function Money({ amount, className }: { amount: number; className?: string }) {
  return (
    <span className={cn("font-semibold tabular-nums", className)}>
      <span className="mr-px align-[0.45em] text-[0.55em] font-normal text-text-2">$</span>
      {amount.toLocaleString("en-US")}
    </span>
  );
}

/** A label above a white card: the tray holds the label, the card the content. */
function Tray({
  label,
  aside,
  foot,
  children,
  className,
}: {
  label: ReactNode;
  aside?: ReactNode;
  /** A footnote tucked under the card, in the tray. */
  foot?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("flex flex-col rounded-[16px] bg-inset p-1 shadow-ring", className)}>
      <header className="flex min-h-9 items-center justify-between gap-3 px-3 pt-1 pb-1.5 text-[13px] leading-4 text-text-2">
        <span>{label}</span>
        {aside}
      </header>
      <div className="flex flex-1 flex-col rounded-[12px] bg-card p-5 shadow-plate max-sm:p-4">{children}</div>
      {foot && <p className="px-3 pt-2 pb-1.5 text-[12px] leading-4 text-text-2">{foot}</p>}
    </section>
  );
}

/** A tint pill: pale ground, same-hue text. */
function Pill({ tone, children }: { tone: "accent" | "warn" | "danger" | "neutral"; children: ReactNode }) {
  const tones = {
    accent: "bg-accent-tint text-accent-text",
    warn: "bg-warn-bg text-warn-text",
    danger: "bg-danger-bg text-danger-text",
    neutral: "bg-hover text-text-2",
  } as const;
  return (
    <span
      className={cn("inline-flex h-6 items-center rounded-full px-2.5 text-[12px] leading-4 font-medium", tones[tone])}
    >
      {children}
    </span>
  );
}

function usePortal() {
  const openPortal = useAction(api.billing.portal);
  const notify = useToast();
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      window.location.assign(await openPortal({}));
    } catch (failure) {
      notify(errorMessage(failure), { tone: "error" });
      setBusy(false);
    }
  };
  return { open, busy };
}

/** Only while something is wrong: a failed payment, or the workspace gone read only. */
function PaymentBanner({ status }: { status: Status }) {
  const portal = usePortal();
  if (!status.readOnly && status.pastDueSince === null) return null;
  const deadline = status.pastDueSince !== null ? status.pastDueSince + 14 * 24 * 60 * 60 * 1000 : null;
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-[12px] px-4 py-3",
        status.readOnly ? "bg-danger-bg text-danger-text" : "bg-warn-bg text-warn-text",
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-sm leading-[18px] font-semibold">
          {status.readOnly ? "This workspace is read only" : "Your last payment didn't go through"}
        </p>
        <p className="text-[13px] leading-[18px]">
          {status.readOnly
            ? "Files open, but nothing can change until the card is updated."
            : `Update the card by ${deadline ? shortDate(deadline) : "soon"} to keep editing. After that the workspace becomes read only.`}
        </p>
      </div>
      {status.canManage && (
        <Button variant="secondary" onClick={() => void portal.open()} disabled={portal.busy}>
          {portal.busy ? "Opening" : "Update card"}
        </Button>
      )}
    </div>
  );
}

function CurrentPlan({ status }: { status: Status }) {
  const portal = usePortal();
  const paid = status.plan === "pro" || status.plan === "agency";
  const interval = status.interval ?? "month";
  const perSeat = paid ? PRICES[status.plan as PaidPlan][interval] : 0;
  const seats = status.seats ?? 0;
  const pill = status.readOnly ? (
    <Pill tone="danger">Read only</Pill>
  ) : status.pastDueSince !== null ? (
    <Pill tone="warn">Payment failed</Pill>
  ) : status.cancelAt ? (
    <Pill tone="neutral">Ends {shortDate(status.cancelAt)}</Pill>
  ) : paid ? (
    <Pill tone="accent">Active</Pill>
  ) : null;
  const renewal = status.cancelAt
    ? `Moves to Free on ${shortDate(status.cancelAt)}.`
    : paid && status.periodEnd
      ? `Renews ${shortDate(status.periodEnd)}, billed ${interval === "year" ? "yearly" : "monthly"}.`
      : "Free for up to 2 editors. No card on file.";

  return (
    <Tray label="Current plan" aside={pill}>
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
        <div className="flex min-w-0 flex-col gap-2">
          <h2 className="text-[28px] leading-none font-semibold tracking-page">{PLAN_NAMES[status.plan]}</h2>
          <p className="text-[13px] leading-[18px] text-text-2">{renewal}</p>
        </div>
        <div className="flex items-end gap-6 max-sm:w-full max-sm:justify-between">
          <div className="flex flex-col items-end gap-1 max-sm:items-start">
            <p className="text-[28px] leading-none tracking-page">
              <Money amount={perSeat * seats * (interval === "year" && paid ? 12 : 1)} />
              <span className="ml-1 text-sm font-normal tracking-normal text-text-2">
                {paid ? (interval === "year" ? "a year" : "a month") : "forever"}
              </span>
            </p>
            {paid && (
              <p className="text-[13px] leading-4 text-text-2 tabular-nums">
                {seats} {seats === 1 ? "editor" : "editors"} × ${perSeat} a month
              </p>
            )}
          </div>
          {status.canManage && paid && (
            <Button variant="secondary" onClick={() => void portal.open()} disabled={portal.busy}>
              {portal.busy ? "Opening" : "Manage billing"}
            </Button>
          )}
        </div>
      </div>
    </Tray>
  );
}

function Usage({ status }: { status: Status }) {
  return (
    <div className="grid grid-cols-3 gap-3 max-md:grid-cols-1">
      <Tray label="Editor seats" foot="Viewers and guests don't take a seat.">
        <Figure value={status.seatsUsed} max={status.seats} />
        <SeatPills used={status.seatsUsed} total={status.seats} />
      </Tray>
      <Tray
        label="Agent calls this week"
        foot={
          status.mcpWeekly === null ? "No weekly cap. Fair use applies." : "Calls come back gradually through the week."
        }
      >
        <Figure value={status.mcpCalls} max={status.mcpWeekly} />
        <Meter value={status.mcpCalls} max={status.mcpWeekly} />
      </Tray>
      <Tray
        label="Version history"
        foot={
          status.historyDays === null
            ? "Every saved version, for as long as the file exists."
            : "Older versions are kept, and come back when you upgrade."
        }
      >
        <p className="text-[28px] leading-none font-semibold tracking-page tabular-nums">
          {status.historyDays === null ? (
            "Unlimited"
          ) : (
            <>
              {status.historyDays}
              <span className="ml-1 text-sm font-normal tracking-normal text-text-2">days</span>
            </>
          )}
        </p>
        <div className="mt-4 h-2" aria-hidden />
      </Tray>
    </div>
  );
}

/** "1 / 2": the count in text colour, the limit grey. */
function Figure({ value, max }: { value: number; max: number | null }) {
  return (
    <p className="text-[28px] leading-none font-semibold tracking-page tabular-nums">
      {value.toLocaleString("en-US")}
      <span className="font-normal text-text-fade"> / {max === null ? "∞" : max.toLocaleString("en-US")}</span>
    </p>
  );
}

/** One pill per seat: used ones in the accent, free ones hatched. Past 20 seats it becomes a meter. */
function SeatPills({ used, total }: { used: number; total: number | null }) {
  if (total === null || total > 20) return <Meter value={used} max={total} />;
  return (
    <div className="mt-4 flex gap-1" aria-hidden>
      {Array.from({ length: total }, (_, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the seats are positions, not items.
          key={index}
          className={cn("h-5 flex-1 rounded-[4px]", index < used ? "bg-accent" : "shadow-ring")}
          style={index < used ? undefined : { backgroundImage: HATCH }}
        />
      ))}
    </div>
  );
}

/** A capped bar in the accent over a pale track; amber from 80%, red when full. */
function Meter({ value, max }: { value: number; max: number | null }) {
  const share = max ? Math.min(1, value / max) : 0;
  const tone = share >= 1 ? "bg-danger" : share >= 0.8 ? "bg-alert" : "bg-accent";
  return (
    <div className="mt-4 h-2 overflow-hidden rounded-full bg-accent-tint" aria-hidden>
      {max !== null && (
        <div
          className={cn("h-full rounded-full", tone)}
          style={{ width: `${Math.max(share * 100, value > 0 ? 2 : 0)}%` }}
        />
      )}
    </div>
  );
}

/** − 3 + : how many editors to pay for. */
function Stepper({ value, min, onChange }: { value: number; min: number; onChange: (next: number) => void }) {
  const set = (next: number) => onChange(Math.min(MAX_SEATS, Math.max(min, next)));
  return (
    <div className="inline-flex h-9 items-center rounded-[10px] bg-card shadow-field">
      <button
        type="button"
        aria-label="One editor fewer"
        disabled={value <= min}
        onClick={() => set(value - 1)}
        className="grid size-9 place-items-center rounded-l-[10px] text-text-2 hover:bg-hover hover:text-text disabled:opacity-40 disabled:hover:bg-transparent"
      >
        <MinusIcon />
      </button>
      <input
        aria-label="Editors"
        inputMode="numeric"
        value={value}
        onChange={(event) => {
          const next = Number(event.target.value.replace(/\D/g, ""));
          if (Number.isFinite(next) && next > 0) set(next);
        }}
        className="h-9 w-12 bg-transparent text-center text-sm font-semibold tabular-nums outline-none"
      />
      <button
        type="button"
        aria-label="One editor more"
        disabled={value >= MAX_SEATS}
        onClick={() => set(value + 1)}
        className="grid size-9 place-items-center rounded-r-[10px] text-text-2 hover:bg-hover hover:text-text disabled:opacity-40"
      >
        <PlusIcon />
      </button>
    </div>
  );
}

function ChoosePlan({ seatsUsed }: { seatsUsed: number }) {
  const startCheckout = useAction(api.billing.startCheckout);
  const notify = useToast();
  const [interval, setInterval] = useState<Interval>("year");
  const [seats, setSeats] = useState(Math.max(seatsUsed, 1));
  const [busy, setBusy] = useState<PaidPlan | null>(null);

  async function buy(plan: PaidPlan) {
    setBusy(plan);
    try {
      window.location.assign(await startCheckout({ plan, interval, seats }));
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
          <p className="text-[13px] leading-4 text-text-2">You pay for editors. Viewers and guests are always free.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Stepper value={seats} min={Math.max(seatsUsed, 1)} onChange={setSeats} />
          <span className="text-[13px] leading-4 text-text-2">{seats === 1 ? "editor" : "editors"}</span>
          <Segmented label="Billing interval" options={INTERVALS} value={interval} onChange={setInterval} />
        </div>
      </div>
      <div className="grid grid-cols-3 gap-3 max-md:grid-cols-1">
        {PLANS.map((plan) => {
          const featured = plan.id === "pro";
          const price = plan.id === "free" ? 0 : PRICES[plan.id][interval];
          const total = price * seats * (interval === "year" ? 12 : 1);
          return (
            <div
              key={plan.id}
              className="flex flex-col gap-5 rounded-[16px] bg-card p-5 shadow-plate"
              style={
                featured ? { boxShadow: "0 0 0 1.5px var(--color-accent), 0 1px 2px var(--color-shade-1)" } : undefined
              }
            >
              <div className="flex flex-col gap-1.5">
                <div className="flex min-h-6 items-center justify-between gap-2">
                  <p className="text-base leading-5 font-semibold">{PLAN_NAMES[plan.id]}</p>
                  {plan.id === "free" ? (
                    <Pill tone="neutral">Current</Pill>
                  ) : featured ? (
                    <Pill tone="accent">Most teams</Pill>
                  ) : null}
                </div>
                <p className="text-[13px] leading-4 text-text-2">{plan.blurb}</p>
              </div>
              <div className="flex flex-col gap-1">
                <p className="text-[32px] leading-none tracking-page">
                  <Money amount={price} />
                  <span className="ml-1 text-[13px] font-normal tracking-normal text-text-2">per editor a month</span>
                </p>
                <p className="text-[13px] leading-4 text-text-2 tabular-nums">
                  {plan.id === "free"
                    ? "Up to 2 editors, no card"
                    : `$${total.toLocaleString("en-US")} ${interval === "year" ? "a year" : "a month"} for ${seats} ${seats === 1 ? "editor" : "editors"}`}
                </p>
              </div>
              <ul className="flex flex-col gap-2 text-[13px] leading-[18px]">
                {plan.points.map((point) => (
                  <li key={point} className="flex items-start gap-2">
                    <span className={cn("mt-px", featured ? "text-accent" : "text-text-2")}>
                      <CheckIcon />
                    </span>
                    {point}
                  </li>
                ))}
              </ul>
              {plan.id === "free" ? (
                <Button variant="secondary" className="mt-auto w-full" disabled>
                  Your plan
                </Button>
              ) : (
                <Button
                  variant={featured ? "primary" : "secondary"}
                  className="mt-auto w-full"
                  disabled={busy !== null}
                  onClick={() => void buy(plan.id as PaidPlan)}
                >
                  {busy === plan.id ? "Opening checkout" : `Get ${PLAN_NAMES[plan.id]}`}
                </Button>
              )}
            </div>
          );
        })}
      </div>
      {interval === "year" && (
        <p className="text-[13px] leading-4 text-text-2">Yearly saves 20% against paying monthly.</p>
      )}
    </section>
  );
}

function ChangeSeats({
  plan,
  interval,
  current,
  used,
}: {
  plan: PaidPlan;
  interval: Interval;
  current: number;
  used: number;
}) {
  const setSeatsAction = useAction(api.billing.setSeats);
  const notify = useToast();
  const [seats, setSeats] = useState(current);
  const [busy, setBusy] = useState(false);
  useEffect(() => setSeats(current), [current]);
  const perSeat = PRICES[plan][interval];
  const change = (seats - current) * perSeat * (interval === "year" ? 12 : 1);
  const per = interval === "year" ? "a year" : "a month";

  async function save() {
    setBusy(true);
    try {
      await setSeatsAction({ seats });
      notify("Seats changed. Your plan updates in a moment.");
    } catch (failure) {
      notify(errorMessage(failure), { tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Tray label="Change editor seats">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <p className="text-sm leading-[18px] font-semibold tabular-nums">
            {seats} {seats === 1 ? "editor" : "editors"}
            {change !== 0 && (
              <span className={cn("ml-2 font-medium", change > 0 ? "text-text-2" : "text-[var(--color-accent-text)]")}>
                {change > 0 ? "+" : "−"}${Math.abs(change).toLocaleString("en-US")} {per}
              </span>
            )}
          </p>
          <p className="text-[13px] leading-4 text-text-2">
            {used} in use. Adding charges the difference now; removing credits your next bill.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Stepper value={seats} min={Math.max(used, 1)} onChange={setSeats} />
          <Button variant="primary" onClick={() => void save()} disabled={busy || seats === current}>
            {busy ? "Saving" : "Save"}
          </Button>
        </div>
      </div>
    </Tray>
  );
}
