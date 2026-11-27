import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactElement } from "react";

/**
 * A dark label with an optional shortcut, for icon-only controls. `children` must be a single focusable element.
 * Labels are usually one line; a longer one, such as an error reason, wraps rather than running off the chip.
 */
export function Tooltip({
  label,
  shortcut,
  side = "bottom",
  children,
}: {
  label: string;
  shortcut?: string;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactElement;
}) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={6} className="z-[70]">
          <BaseTooltip.Popup className="flex min-h-[26px] max-w-[320px] items-center gap-2 rounded-[7px] bg-toast px-2 py-1 text-xs leading-4 font-semibold tracking-normal text-white shadow-[0_6px_16px_-6px_rgb(14_18_27/0.4)] transition-opacity duration-100 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0">
            {label}
            {shortcut && (
              <kbd className="font-sans text-[11.5px] leading-[14px] font-normal text-white/60">{shortcut}</kbd>
            )}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
