import { Select as BaseSelect } from "@base-ui/react/select";
import { cn, focusRing } from "./cn";
import { menuPopupClass } from "./menu";

/**
 * A dropdown select shaped like an input: 40 px, the field ring, the focus ring while open. Items sit in the menu
 * card with a 20 px check slot, so labels line up whether or not they are chosen.
 */
export function Select<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
  disabled,
}: {
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: string; short?: string }>;
  label: string;
  className?: string;
  disabled?: boolean;
}) {
  const current = options.find((o) => o.value === value);
  return (
    <BaseSelect.Root value={value} onValueChange={(next) => next !== null && onChange(next as T)} disabled={disabled}>
      <BaseSelect.Trigger
        aria-label={label}
        className={cn(
          "flex h-10 cursor-pointer items-center justify-between gap-2 rounded-control bg-card pr-2.5 pl-3 text-left text-sm leading-[18px] tracking-ui text-text shadow-field transition-shadow duration-150 data-[disabled]:cursor-default data-[disabled]:bg-inset data-[disabled]:text-text-2 data-[popup-open]:shadow-focus",
          focusRing,
          className,
        )}
      >
        <span className="truncate">{current?.short ?? current?.label}</span>
        <BaseSelect.Icon className="shrink-0 text-text-2 transition-transform duration-150 data-[popup-open]:rotate-180">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden>
            <path d="m6 9 6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner sideOffset={6} alignItemWithTrigger={false} align="start" className="z-50 outline-none">
          <BaseSelect.Popup className={cn(menuPopupClass, "min-w-[var(--anchor-width)]")}>
            {options.map((o) => (
              <BaseSelect.Item
                key={o.value}
                value={o.value}
                className="flex h-8 cursor-default items-center rounded-[8px] px-2 text-[13.5px] leading-[18px] tracking-ui text-text outline-none select-none data-[highlighted]:bg-tray data-[selected]:bg-tray"
              >
                <span className="flex w-5 shrink-0">
                  <BaseSelect.ItemIndicator>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden className="text-accent">
                      <path
                        d="m5 12 5 5 9-10"
                        stroke="currentColor"
                        strokeWidth="2.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </BaseSelect.ItemIndicator>
                </span>
                <BaseSelect.ItemText>{o.label}</BaseSelect.ItemText>
              </BaseSelect.Item>
            ))}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}
