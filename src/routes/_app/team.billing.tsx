import { cn, useToast } from "@straye/ui";
import { createFileRoute } from "@tanstack/react-router";
import { useAction } from "convex/react";
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useState } from "react";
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

// Team settings, Billing: the design on the "App · Billing" page of the Straye · Landing file, with the pricing
// page's own plan cards so the app and straye.dev read as one product. Top to bottom: what you pay, what you use,
// what you'd get.

type Interval = "month" | "year";
type PaidPlan = "pro" | "agency";
type Status = NonNullable<ReturnType<typeof useQuery<typeof api.billing.status>>>;

/** Per editor seat, a month; the yearly price is billed once a year. */
const PRICES: Record<PaidPlan, Record<Interval, number>> = {
  pro: { month: 15, year: 12 },
  agency: { month: 25, year: 20 },
};

const PLAN_NAMES = { free: "Free", pro: "Pro", agency: "Agency", unlimited: "Unlimited" } as const;

/** The pricing page's plan cards (straye.dev/pricing), word for word. */
const PLANS: { id: "free" | PaidPlan; blurb: string; points: string[] }[] = [
  {
    id: "free",
    blurb: "For trying it out with a friend.",
    points: [
      "Two editors, unlimited viewers",
      "Unlimited files",
      "250 agent calls a week",
      "7 days of version history",
      "1 GB storage",
    ],
  },
  {
    id: "pro",
    blurb: "For teams shipping with agents every day.",
    points: [
      "Unlimited files and viewers",
      "Agents over MCP, no weekly cap",
      "Team libraries and fonts",
      "Video export and full history",
      "50 GB storage per editor",
    ],
  },
  {
    id: "agency",
    blurb: "For studios with client workspaces.",
    points: [
      "Everything in Pro",
      "Client workspaces you manage",
      "Seats and features per client",
      "Move and copy files between clients",
      "Activity log for every workspace",
    ],
  },
];

const MAX_SEATS = 500;
const DAY = 24 * 60 * 60 * 1000;
const HATCH = "repeating-linear-gradient(135deg, var(--color-line-strong) 0 1px, transparent 1px 4px)";

const editors = (count: number) => `${count} ${count === 1 ? "editor" : "editors"}`;
const dollars = (amount: number) => `$${amount.toLocaleString("en-US")}`;

/** A pill button, like the pricing page's. */
function Pill({
  tone,
  className,
  ...rest
}: { tone: "accent" | "ink" | "quiet" } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-10 shrink-0 items-center justify-center rounded-full px-[18px] text-sm leading-[18px] font-medium transition-[background-color,box-shadow,opacity] duration-150 ease-out outline-none focus-visible:shadow-focus disabled:cursor-default",
        tone === "accent" && "bg-accent text-white shadow-primary hover:bg-accent-hover disabled:opacity-50",
        tone === "ink" &&
          "bg-[#1D1D1D] text-white hover:bg-black disabled:opacity-50 dark:bg-white dark:text-[#1D1D1D]",
        tone === "quiet" &&
          "bg-card text-text shadow-secondary hover:bg-hover disabled:text-text-3 disabled:hover:bg-card",
        className,
      )}
      {...rest}
    />
  );
}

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
    <div className="flex flex-col gap-8 pt-8 pb-4">
      <PaymentBanner status={status} />
      <Summary status={status} />
      {status.canManage && !paid && <ChoosePlan seatsUsed={status.seatsUsed} />}
      {status.canManage && paid && (
        <>
          <ChangeSeats
            plan={status.plan as PaidPlan}
            interval={status.interval ?? "month"}
            current={status.seats ?? 1}
            used={status.seatsUsed}
          />
          <Invoices />
        </>
      )}
      {!status.canManage && (
        <p className="text-[13px] leading-[18px] text-text-2">Only admins of this workspace can change its plan.</p>
      )}
    </div>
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

const DANGER_RING = "0 0 0 1px color-mix(in srgb, var(--color-danger) 22%, transparent)";

/** Only while a payment has failed: how long editing lasts, and the one thing to do about it. */
function PaymentBanner({ status }: { status: Status }) {
  const portal = usePortal();
  if (!status.readOnly && status.pastDueSince === null) return null;
  const until = status.pastDueSince !== null ? status.pastDueSince + 14 * DAY : null;
  return (
    <div
      role="alert"
      style={{ boxShadow: DANGER_RING }}
      className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 rounded-[14px] bg-danger-bg py-4 pr-[18px] pl-5"
    >
      <div className="flex min-w-0 items-center gap-3.5">
        <span
          style={{ boxShadow: DANGER_RING }}
          className="grid size-8 shrink-0 place-items-center rounded-full bg-card text-danger"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden
          >
            <path d="M12 8v5" />
            <path d="M12 16.5v.01" />
            <circle cx="12" cy="12" r="9" />
          </svg>
        </span>
        <div className="flex min-w-0 flex-col gap-[3px] text-danger-text">
          <p className="text-sm leading-[18px] font-semibold">
            {status.readOnly || status.pastDueSince === null
              ? "This workspace is read only"
              : `Your card was declined on ${shortDate(status.pastDueSince)}`}
          </p>
          <p className="text-[13px] leading-[18px]">
            {status.readOnly || until === null
              ? "Files open, but nothing changes until the card is updated."
              : `Editing stays on until ${shortDate(until)}. After that the workspace turns read only.`}
          </p>
        </div>
      </div>
      {status.canManage && (
        <Pill tone="ink" onClick={() => void portal.open()} disabled={portal.busy}>
          {portal.busy ? "Opening" : "Update card"}
        </Pill>
      )}
    </div>
  );
}

/** What you pay, then what you use: one tray, the plan on top and the usage strip under it. */
function Summary({ status }: { status: Status }) {
  const paid = status.plan === "pro" || status.plan === "agency";
  const interval = status.interval ?? "month";
  const seats = status.seats ?? 0;
  const perSeat = paid ? PRICES[status.plan as PaidPlan][interval] : 0;
  const total = perSeat * seats * (paid && interval === "year" ? 12 : 1);
  const when = status.cancelAt
    ? `Ends ${shortDate(status.cancelAt)}.`
    : status.pastDueSince !== null
      ? `Renewal was due ${shortDate(status.pastDueSince)}.`
      : status.periodEnd
        ? `Renews ${shortDate(status.periodEnd)}.`
        : "";
  const line = status.paidBy
    ? paid
      ? `${status.paidBy} pays for this workspace, on its ${status.plan === "agency" ? "Agency" : "Pro"} plan.`
      : `${status.paidBy} manages this workspace, on its Free plan.`
    : paid
      ? `${editors(seats)} × ${dollars(perSeat)} a month, billed ${interval === "year" ? "yearly" : "monthly"}. ${when}`
      : "Two editors and unlimited viewers. Upgrade when your team grows.";
  const failing = status.readOnly || status.pastDueSince !== null;
  const meta = status.paidBy
    ? "Managed"
    : !paid
      ? "No card on file"
      : status.readOnly
        ? "Read only"
        : status.pastDueSince !== null
          ? "Payment failed"
          : status.cancelAt
            ? "Cancelling"
            : "Active";
  return (
    <section className="flex flex-col gap-1 rounded-[20px] bg-inset p-1 shadow-ring">
      <header className="flex items-center justify-between px-3.5 pt-2.5 pb-2 text-[13px] leading-4 text-text-2">
        <span>Current plan</span>
        <span className={cn(failing && "font-medium text-danger-text")}>{meta}</span>
      </header>
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 rounded-[16px] bg-card p-7 shadow-plate max-sm:p-5">
        <div className="flex min-w-0 flex-col gap-2.5">
          <h2 className="text-[40px] leading-10 font-semibold tracking-[-0.035em] max-sm:text-[32px] max-sm:leading-8">
            {PLAN_NAMES[status.plan]}
          </h2>
          <p className="text-sm leading-5 text-text-2">{line}</p>
        </div>
        {/* A client workspace has no bill of its own: its agency's covers it. */}
        {!status.paidBy && (
          <p className="text-[40px] leading-10 font-semibold tracking-[-0.035em] tabular-nums max-sm:text-[32px] max-sm:leading-8">
            {dollars(total)}
            <span className="ml-1 text-sm font-normal tracking-normal text-text-2">
              {paid ? (interval === "year" ? "a year" : "a month") : "forever"}
            </span>
          </p>
        )}
      </div>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-[16px] bg-line-soft shadow-plate max-sm:grid-cols-1">
        <Cell label="Editor seats" foot="Viewers and guests are free.">
          <Figure value={status.seatsUsed} max={status.seats} />
          <SeatPills used={status.seatsUsed} total={status.seats} />
        </Cell>
        <Cell
          label="Agent calls this week"
          foot={status.mcpWeekly === null ? "No weekly cap. Fair use applies." : "Calls come back through the week."}
        >
          <Figure value={status.mcpCalls} max={status.mcpWeekly} />
          <Meter value={status.mcpCalls} max={status.mcpWeekly} />
        </Cell>
        <Cell
          label="Version history"
          foot={
            status.historyDays === null
              ? "Every saved version, for as long as the file exists."
              : "Older versions return on Pro."
          }
        >
          <p className="text-[28px] leading-7 font-semibold tracking-[-0.035em] tabular-nums">
            {status.historyDays === null ? "All" : status.historyDays}
            <span className="ml-1 text-sm font-normal tracking-normal text-text-2">
              {status.historyDays === null ? "versions" : "days"}
            </span>
          </p>
          <HistoryStrip days={status.historyDays} />
        </Cell>
        <Cell
          label="Storage"
          foot={
            status.storageLimit === null
              ? "Uploads and fonts, with no limit."
              : status.storageUsed >= status.storageLimit
                ? "Full. New uploads wait for room or more seats."
                : "Uploads and fonts, shared by the workspace."
          }
        >
          <p className="text-[28px] leading-7 font-semibold tracking-[-0.035em] tabular-nums">
            {bytes(status.storageUsed)}
            {status.storageLimit !== null && (
              <span className="font-normal text-text-fade"> / {bytes(status.storageLimit)}</span>
            )}
          </p>
          <Meter value={status.storageUsed} max={status.storageLimit} />
        </Cell>
      </div>
    </section>
  );
}

function Cell({ label, foot, children }: { label: string; foot: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3.5 bg-card px-6 pt-5 pb-[22px] max-sm:px-5">
      <p className="text-[13px] leading-4 text-text-2">{label}</p>
      {children}
      <p className="mt-auto text-[13px] leading-[18px] text-text-2">{foot}</p>
    </div>
  );
}

/** 0 MB, 340 MB, 1.2 GB, 50 GB. */
function bytes(value: number): string {
  const GB = 1024 ** 3;
  if (value >= GB) return `${Number((value / GB).toFixed(1))} GB`;
  return `${Math.round(value / 1024 ** 2)} MB`;
}

/** "184 / 250": the count, the limit in the faintest grey. */
function Figure({ value, max }: { value: number; max: number | null }) {
  return (
    <p className="text-[28px] leading-7 font-semibold tracking-[-0.035em] tabular-nums">
      {value.toLocaleString("en-US")}
      {max !== null && <span className="font-normal text-text-fade"> / {max.toLocaleString("en-US")}</span>}
    </p>
  );
}

/** One pill per seat: used ones in the accent, free ones hatched. Past 16 seats it becomes a meter. */
function SeatPills({ used, total }: { used: number; total: number | null }) {
  if (total === null || total > 16) return <Meter value={used} max={total} />;
  return (
    <div className="flex gap-1" aria-hidden>
      {Array.from({ length: total }, (_, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the seats are positions, not items.
          key={index}
          className={cn("h-2 flex-1 rounded-full", index < used ? "bg-accent" : "shadow-ring")}
          style={index < used ? undefined : { backgroundImage: HATCH }}
        />
      ))}
    </div>
  );
}

/** The accent over a pale track; amber from 80%, red when used up. No cap: an empty track. */
function Meter({ value, max }: { value: number; max: number | null }) {
  const share = max ? Math.min(1, value / max) : 0;
  const tone = share >= 1 ? "bg-danger" : share >= 0.8 ? "bg-warn-text" : "bg-accent";
  return (
    <div className="h-2 overflow-hidden rounded-full bg-accent-tint" aria-hidden>
      {max !== null && (
        <div
          className={cn("h-full rounded-full", tone)}
          style={{ width: `${Math.max(share * 100, value > 0 ? 2 : 0)}%` }}
        />
      )}
    </div>
  );
}

/** Two weeks: the days the plan keeps solid, the ones it doesn't hatched. All of history: one bar. */
function HistoryStrip({ days }: { days: number | null }) {
  if (days === null) return <div className="h-2 rounded-full bg-text-3" aria-hidden />;
  const shown = 14;
  const kept = Math.min(days, shown);
  return (
    <div className="flex gap-[3px]" aria-hidden>
      {Array.from({ length: shown }, (_, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: the days are positions, not items.
          key={index}
          className={cn("h-2 flex-1 rounded-[2px]", index >= shown - kept ? "bg-text-2" : "shadow-ring")}
          style={index >= shown - kept ? undefined : { backgroundImage: HATCH }}
        />
      ))}
    </div>
  );
}

/** − 2 + */
function Stepper({ value, min, onChange }: { value: number; min: number; onChange: (next: number) => void }) {
  const set = (next: number) => onChange(Math.min(MAX_SEATS, Math.max(min, next)));
  const step = "grid size-10 place-items-center text-text-2 transition-colors hover:text-text disabled:text-text-3";
  return (
    <div className="inline-flex h-10 items-center rounded-[10px] bg-card shadow-field">
      <button
        type="button"
        aria-label="One editor fewer"
        disabled={value <= min}
        onClick={() => set(value - 1)}
        className={step}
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
        className="h-10 w-7 bg-transparent text-center text-[15px] font-semibold tabular-nums outline-none"
      />
      <button
        type="button"
        aria-label="One editor more"
        disabled={value >= MAX_SEATS}
        onClick={() => set(value + 1)}
        className={step}
      >
        <PlusIcon />
      </button>
    </div>
  );
}

/** Monthly | Yearly (Save 20%), as on the pricing page. */
function IntervalToggle({ value, onChange }: { value: Interval; onChange: (next: Interval) => void }) {
  const option = (interval: Interval, label: ReactNode) => (
    <button
      type="button"
      aria-pressed={value === interval}
      onClick={() => onChange(interval)}
      className={cn(
        "inline-flex h-9 items-center gap-2 rounded-full px-4 text-sm leading-[18px] transition-[background-color,box-shadow] duration-150 ease-out",
        value === interval ? "bg-card font-medium text-text shadow-secondary" : "text-text-2 hover:text-text",
      )}
    >
      {label}
    </button>
  );
  return (
    <fieldset
      aria-label="Billing interval"
      className="m-0 inline-flex min-w-0 items-center gap-0.5 rounded-full border-0 bg-inset p-1 shadow-ring"
    >
      {option("month", "Monthly")}
      {option(
        "year",
        <>
          Yearly
          <span className="rounded-full bg-accent-tint px-1.5 py-0.5 text-[11px] leading-[14px] font-medium text-accent-text">
            Save 20%
          </span>
        </>,
      )}
    </fieldset>
  );
}

function ChoosePlan({ seatsUsed }: { seatsUsed: number }) {
  const startCheckout = useAction(api.billing.startCheckout);
  const notify = useToast();
  const [interval, setInterval] = useState<Interval>("year");
  const [seats, setSeats] = useState(Math.max(seatsUsed, 2));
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

  const proTotal = PRICES.pro[interval] * seats * (interval === "year" ? 12 : 1);
  return (
    <section className="flex flex-col gap-[18px] pt-4">
      <div className="flex flex-col gap-1.5">
        <h2 className="text-[22px] leading-[26px] font-semibold tracking-[-0.02em]">
          Pay for editors. Viewers are free.
        </h2>
        <p className="text-sm leading-5 text-text-2">
          Pick a plan and how many people will edit. You can change seats any time.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Stepper value={seats} min={Math.max(seatsUsed, 1)} onChange={setSeats} />
        <span className="text-sm text-text-2">{seats === 1 ? "editor" : "editors"}</span>
        <IntervalToggle value={interval} onChange={setInterval} />
      </div>
      <div className="grid grid-cols-3 items-start gap-3 max-lg:grid-cols-1">
        {PLANS.map((plan) => {
          const card = (
            <PlanCard plan={plan} price={plan.id === "free" ? 0 : PRICES[plan.id][interval]} busy={busy} onBuy={buy} />
          );
          if (plan.id !== "pro") return <div key={plan.id}>{card}</div>;
          return (
            <div
              key={plan.id}
              className="flex flex-col rounded-[26px] bg-accent-tint p-1 shadow-[0_0_0_1px_var(--color-accent-line)]"
            >
              {card}
              <p className="px-4 pt-3 pb-2.5 text-center text-[13px] leading-4 text-accent-text tabular-nums">
                {editors(seats)}, {dollars(proTotal)} {interval === "year" ? "billed yearly" : "a month"}
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function PlanCard({
  plan,
  price,
  busy,
  onBuy,
}: {
  plan: (typeof PLANS)[number];
  price: number;
  busy: PaidPlan | null;
  onBuy: (plan: PaidPlan) => void;
}) {
  const id = plan.id;
  return (
    <div className="flex flex-col gap-[18px] rounded-[22px] bg-card p-[22px] shadow-plate">
      <div className="flex flex-col gap-1.5 lg:min-h-[68px]">
        <p className="text-lg leading-[22px] font-medium">{PLAN_NAMES[id]}</p>
        <p className="text-[13px] leading-[18px] text-text-2">{plan.blurb}</p>
      </div>
      <p className="flex items-end gap-1.5">
        <span className="text-[40px] leading-10 font-medium tracking-[-0.035em] tabular-nums">{dollars(price)}</span>
        <span className="pb-1 text-[13px] leading-4 text-text-2">
          {id === "free" ? "for up to two editors" : "per editor a month"}
        </span>
      </p>
      {id === "free" ? (
        <Pill tone="quiet" disabled className="h-[42px] w-full">
          Your plan
        </Pill>
      ) : (
        <Pill
          tone={id === "pro" ? "accent" : "ink"}
          className="h-[42px] w-full"
          disabled={busy !== null}
          onClick={() => onBuy(id)}
        >
          {busy === id ? "Opening checkout" : `Upgrade to ${PLAN_NAMES[id]}`}
        </Pill>
      )}
      <ul className="flex flex-col gap-2.5 border-t border-line pt-[18px] text-sm leading-5">
        {plan.points.map((point) => (
          <li key={point} className="flex items-start gap-2.5">
            <span className="mt-0.5 text-accent">
              <CheckIcon />
            </span>
            {point}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** − 5 + with what the change adds to or takes off the bill, before saving. */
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
  const diff = seats - current;
  const change = Math.abs(diff) * PRICES[plan][interval] * (interval === "year" ? 12 : 1);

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
    <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-[16px] bg-card px-6 py-[22px] shadow-plate max-sm:px-5">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-base leading-[22px] font-semibold">
          Editor seats
          {diff !== 0 && (
            <span className="ml-1.5 font-medium text-accent-text tabular-nums">
              {diff > 0 ? "+" : "−"}
              {Math.abs(diff)} {Math.abs(diff) === 1 ? "seat" : "seats"}, {diff > 0 ? "" : "−"}
              {dollars(change)} {interval === "year" ? "a year" : "a month"}
            </span>
          )}
        </p>
        <p className="text-[13px] leading-[18px] text-text-2">
          {used} in use. Adding charges the difference now, removing credits your next bill.
        </p>
      </div>
      <div className="flex items-center gap-2.5">
        <Stepper value={seats} min={Math.max(used, 1)} onChange={setSeats} />
        <Pill tone="accent" onClick={() => void save()} disabled={busy || seats === current}>
          {busy ? "Saving" : "Save seats"}
        </Pill>
      </div>
    </section>
  );
}

type Invoice = { id: string; at: number; description: string; amount: number; currency: string; status: string };

/** The latest charges from Creem; the portal has the rest, and the receipts. */
function Invoices() {
  const listInvoices = useAction(api.billing.invoices);
  const portal = usePortal();
  const [rows, setRows] = useState<Invoice[] | null>(null);
  useEffect(() => {
    let live = true;
    listInvoices({}).then(
      (found) => {
        if (live) setRows(found);
      },
      () => {
        if (live) setRows([]);
      },
    );
    return () => {
      live = false;
    };
  }, [listInvoices]);

  return (
    <section className="flex flex-col gap-1 rounded-[20px] bg-inset p-1 shadow-ring">
      <header className="flex items-center justify-between px-3.5 pt-2.5 pb-2 text-[13px] leading-4 text-text-2">
        <span>Invoices</span>
        <button
          type="button"
          onClick={() => void portal.open()}
          disabled={portal.busy}
          className="text-accent-text hover:underline disabled:opacity-60"
        >
          {portal.busy ? "Opening" : "Manage billing"}
        </button>
      </header>
      <div className="flex flex-col rounded-[16px] bg-card shadow-plate">
        {rows === null && <p className="px-5 py-[19px] text-sm text-text-2">Loading invoices</p>}
        {rows?.length === 0 && (
          <p className="px-5 py-[19px] text-sm text-text-2">Your invoices show up here after the first payment.</p>
        )}
        {rows?.map((row, index) => (
          <div
            key={row.id}
            className={cn(
              "flex min-h-14 items-center gap-4 px-5 max-sm:flex-wrap max-sm:gap-x-3 max-sm:gap-y-1 max-sm:py-3",
              index < rows.length - 1 && "shadow-[inset_0_-1px_0_var(--color-line)]",
            )}
          >
            <p className="w-[140px] shrink-0 text-sm max-sm:w-auto">{shortDate(row.at)}</p>
            <p className="min-w-0 flex-1 truncate text-sm text-text-2">{row.description}</p>
            <p className="w-24 shrink-0 text-right text-sm font-medium tabular-nums max-sm:w-auto">
              {(row.amount / 100).toLocaleString("en-US", { style: "currency", currency: row.currency || "USD" })}
            </p>
            <span className="flex w-[88px] shrink-0 justify-end max-sm:w-auto">
              <InvoiceStatus status={row.status} />
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

function InvoiceStatus({ status }: { status: string }) {
  const paid = status === "paid";
  const failed = /fail|declin|unpaid|past/.test(status);
  return (
    <span
      className={cn(
        "rounded-full px-2.5 py-[3px] text-[12px] leading-4 font-medium",
        paid && "bg-[color-mix(in_srgb,#15803D_12%,transparent)] text-[#15803D] dark:text-[#4ADE80]",
        failed && "bg-danger-bg text-danger-text",
        !paid && !failed && "bg-hover text-text-2",
      )}
    >
      {paid ? "Paid" : failed ? "Failed" : status.replace(/_/g, " ").replace(/^./, (first) => first.toUpperCase())}
    </span>
  );
}
