import type { InputHTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "./cn";

const inputBase =
  "w-full rounded-control bg-card px-3 text-sm leading-[18px] tracking-ui text-text shadow-field outline-none transition-shadow duration-150 placeholder:text-text-fade focus:shadow-focus disabled:bg-inset disabled:text-text-2 read-only:bg-inset read-only:text-text-2 read-only:focus:shadow-field aria-[invalid=true]:shadow-error";

export function Input({
  className,
  ref,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input ref={ref} className={cn(inputBase, "h-10", className)} {...rest} />;
}

/** Label above, an optional note on the right of the label, and one line of help or error below. */
export function Field({
  label,
  htmlFor,
  note,
  hint,
  error,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  note?: ReactNode;
  hint?: string;
  error?: string | null;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5 text-left", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={htmlFor} className="text-[13px] leading-4 font-semibold tracking-ui text-text">
          {label}
        </label>
        {note && <span className="text-[13px] leading-4 tracking-ui">{note}</span>}
      </div>
      {children}
      {error ? (
        <p role="alert" className="text-[13px] leading-[18px] tracking-ui text-danger-text">
          {error}
        </p>
      ) : (
        hint && <p className="text-[12.5px] leading-4 text-text-2">{hint}</p>
      )}
    </div>
  );
}

export function SearchIcon({ size = 15, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden
      className={cn("shrink-0", className)}
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

export function SearchField({
  value,
  onChange,
  placeholder,
  className,
  shortcut,
  ref,
  onKeyDown,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  className?: string;
  shortcut?: string;
  ref?: Ref<HTMLInputElement>;
  onKeyDown?: InputHTMLAttributes<HTMLInputElement>["onKeyDown"];
}) {
  return (
    <label
      className={cn(
        // min-w-0: a search input's intrinsic width (about 20 characters) otherwise stops the field shrinking
        // beside a button, which pushed "Invite members" off a 390px screen.
        "flex h-9 min-w-0 items-center gap-2 rounded-control bg-card px-3 text-text-fade shadow-field transition-shadow duration-150 focus-within:shadow-focus",
        className,
      )}
    >
      <SearchIcon size={14} />
      <input
        ref={ref}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={placeholder}
        className="min-w-0 flex-1 bg-transparent text-sm leading-[18px] tracking-ui text-text outline-none placeholder:text-text-fade [&::-webkit-search-cancel-button]:hidden"
      />
      {shortcut && !value && (
        <kbd className="font-mono text-[11px] leading-[14px] text-text-3 max-md:hidden">{shortcut}</kbd>
      )}
    </label>
  );
}
