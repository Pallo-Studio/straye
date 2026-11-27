import type { ReactNode } from "react";

/** Empty states: a hatched field, one line of what goes here, one action. No mascots. */
export function EmptyState({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 px-6 py-14 text-center">
      <div className="hatch h-16 w-24 rounded-[12px] shadow-[0_0_0_1px_var(--color-border)]" />
      <div className="flex flex-col gap-1">
        <p className="text-[15px] leading-5 font-semibold">{title}</p>
        <p className="max-w-sm text-sm leading-[1.45] tracking-normal text-text-2">{body}</p>
      </div>
      {action}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={`block animate-pulse rounded-md bg-tray motion-reduce:animate-none ${className ?? ""}`}
    />
  );
}
