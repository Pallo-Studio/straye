import { cn } from "@straye/ui";
import type { ReactNode } from "react";

/** A small pill after a name: "Straye" on controller staff in a client workspace, "Paused" on a workspace. */
export function Tag({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: "neutral" | "accent" | "danger";
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] shrink-0 items-center rounded-full px-1.5 text-[11px] leading-4 font-semibold tracking-normal",
        tone === "neutral" && "bg-tray text-text-2 shadow-[0_0_0_1px_var(--color-line)]",
        tone === "accent" && "bg-accent-tint text-accent-text",
        tone === "danger" && "bg-danger-bg text-danger-text",
        className,
      )}
    >
      {children}
    </span>
  );
}
