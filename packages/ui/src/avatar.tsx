import { cn } from "./cn";

export function initials(name: string): string {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");
  return letters || "?";
}

/**
 * A person: their portrait when there is one, otherwise initials on a neutral circle. People get no colour of
 * their own, because colour marks exceptions only.
 */
export function Avatar({
  name,
  src,
  size = 34,
  ring = false,
  className,
}: {
  name: string;
  src?: string | null;
  size?: number;
  /** A 2 px page-coloured ring, for avatars that sit on or overlap other surfaces. */
  ring?: boolean;
  className?: string;
}) {
  const box = { width: size, height: size };
  const ringClass = ring && "shadow-[0_0_0_2px_var(--color-page)]";
  if (src) {
    return (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        // Sized inline too: in a stretching flex row the attributes alone let the portrait squash into an oval.
        style={box}
        className={cn("block shrink-0 rounded-pill object-cover", ringClass, className)}
      />
    );
  }
  return (
    <span
      aria-hidden
      style={{ ...box, fontSize: Math.max(10, Math.round(size * 0.38)) }}
      className={cn(
        "grid shrink-0 place-items-center rounded-pill bg-tray leading-none font-semibold tracking-normal text-text-2 shadow-[inset_0_0_0_1px_var(--color-line-soft)]",
        ringClass,
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}
