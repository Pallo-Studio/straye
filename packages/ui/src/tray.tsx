import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "./cn";

/**
 * Outer grey tray with a hairline ring, holding a white TrayCard plus optional label and footer rows. Radii nest:
 * the tray radius is the card radius plus the tray padding.
 */
export function Tray({
  className,
  children,
  ...rest
}: { className?: string; children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("flex flex-col bg-tray p-1 shadow-ring", className)} {...rest}>
      {children}
    </div>
  );
}

export function TrayCard({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("bg-card shadow-inner", className)}>{children}</div>;
}
