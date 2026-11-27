import { Popover } from "@base-ui/react/popover";
import type { TokenType } from "@straye/doc";
import { cn } from "@straye/ui";
import { type ReactNode, useState } from "react";
import { tokenName } from "../color";
import { CloseIcon, TokensIcon } from "../icons";
import { useTokens } from "../store";
import { useResolve } from "./color-picker";
import { NumberField } from "./controls";

// A number field that can hold a token: the four-circle button
// lists this file's tokens of the field's type, picking one binds the property to var(--token), and a bound field
// shows the token's name with a detach button (Backspace detaches too), leaving its value as a plain number.

export function TokenNumberField({
  raw,
  value,
  types,
  onChange,
  onToken,
  label,
  suffix,
  min,
  max,
  step,
  disabled,
  className,
  title,
  placeholder,
  toNumber,
}: {
  /** The style value as stored, to tell a token from a number (null when the selection is mixed). */
  raw: string | null;
  /** What the number field shows for a plain value. */
  value: number | null | undefined;
  types: TokenType[];
  onChange: (value: number) => void;
  /** A token picked (var(--name)), or a detached token's value as a plain CSS value. */
  onToken: (value: string) => void;
  label?: ReactNode;
  suffix?: ReactNode;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  className?: string;
  title?: string;
  placeholder?: string;
  /** How a detached token's value turns into the field's number (defaults to the leading number). */
  toNumber?: (css: string) => number | null;
}) {
  const tokens = useTokens().filter((token) => types.includes(token.type));
  const resolve = useResolve();
  const [open, setOpen] = useState(false);
  const bound = raw ? tokenName(raw) : null;

  const detach = () => {
    const css = resolve(raw ?? "");
    const number = toNumber ? toNumber(css) : Number.parseFloat(css);
    if (number !== null && Number.isFinite(number)) onChange(number);
    else onToken(css);
  };

  const list = (
    <Popover.Portal>
      <Popover.Positioner side="bottom" align="end" sideOffset={6} collisionPadding={12} className="z-50">
        <Popover.Popup className="flex max-h-[280px] w-[220px] flex-col gap-px overflow-y-auto rounded-[12px] bg-card p-[5px] shadow-popup outline-none">
          <p className="px-2 pt-1 pb-1.5 text-xs leading-4 text-text-fade">This file's theme</p>
          {tokens.map((token) => (
            <button
              key={token.name}
              type="button"
              onClick={() => {
                onToken(`var(--${token.name})`);
                setOpen(false);
              }}
              className={cn(
                "flex h-7 shrink-0 items-center gap-2 rounded-[7px] px-2 text-left text-[12.5px] leading-4 hover:bg-tray",
                bound === token.name ? "font-semibold text-accent-text" : "text-text",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{token.name}</span>
              <span className="shrink-0 font-mono text-xs text-text-fade">{resolve(`var(--${token.name})`)}</span>
            </button>
          ))}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );

  if (bound) {
    // Bound: the token's name is the whole field (a click lists the other tokens), with a detach button.
    return (
      <div
        role="group"
        className={cn(
          "flex h-7 min-w-0 items-center gap-1 rounded-[8px] bg-accent-tint pr-1 pl-2 shadow-[inset_0_0_0_1px_var(--color-accent-line)]",
          className,
        )}
        title={title}
      >
        {label !== undefined && (
          <span className="flex min-w-2.5 shrink-0 items-center justify-center text-xs leading-4 text-accent-text">
            {label}
          </span>
        )}
        <Popover.Root open={open && !disabled} onOpenChange={setOpen}>
          <Popover.Trigger
            disabled={disabled}
            className="min-w-0 flex-1 truncate text-left text-xs leading-4 font-semibold text-accent-text outline-none"
            title={`${bound}: ${resolve(raw ?? "")}. Backspace detaches it.`}
            onKeyDown={(event) => {
              if (event.key === "Backspace" || event.key === "Delete") {
                event.preventDefault();
                event.stopPropagation();
                detach();
              }
            }}
          >
            {bound}
          </Popover.Trigger>
          {list}
        </Popover.Root>
        {!disabled && (
          <button
            type="button"
            aria-label="Detach token"
            title="Detach token"
            onClick={detach}
            className="flex size-5 shrink-0 items-center justify-center rounded-[5px] text-accent-text hover:bg-hover"
          >
            <CloseIcon size={10} />
          </button>
        )}
      </div>
    );
  }

  const picker = tokens.length > 0 && !disabled && (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label="Use a token"
        title="Use a token"
        className="flex size-5 shrink-0 items-center justify-center rounded-[5px] text-text-3 hover:bg-hover hover:text-text-2"
      >
        <TokensIcon size={12} />
      </Popover.Trigger>
      {list}
    </Popover.Root>
  );
  return (
    <div className={cn("flex min-w-0 items-center", className)}>
      <NumberField
        className="min-w-0 flex-1 pr-1!"
        label={label}
        value={value}
        onChange={onChange}
        suffix={
          <span className="flex items-center gap-0.5">
            {suffix}
            {picker}
          </span>
        }
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        title={title}
        placeholder={placeholder}
      />
    </div>
  );
}
