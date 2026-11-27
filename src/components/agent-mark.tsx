import { cn } from "@straye/ui";

/**
 * The agent mark: a curved four-point spark with a small one beside it, white on a violet disc. Its arms swell to a
 * point, so at avatar sizes it reads as a spark, not the plus sign a straight-armed star turns into below 16 px.
 */
export function AgentSpark({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <path
        d="M10 3C10.5 8.2 12.8 10.5 18 11C12.8 11.5 10.5 13.8 10 19C9.5 13.8 7.2 11.5 2 11C7.2 10.5 9.5 8.2 10 3Z"
        fill="#FFFFFF"
      />
      <path
        d="M19 14C19.2 16.1 19.9 16.8 22 17C19.9 17.2 19.2 17.9 19 20C18.8 17.9 18.1 17.2 16 17C18.1 16.8 18.8 16.1 19 14Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

/** An agent as an avatar: the mark on its violet disc (or the agent's own presence colour), sized like a portrait. */
export function AgentMark({ size, color, className }: { size: number; color?: string; className?: string }) {
  return (
    <span
      className={cn("grid shrink-0 place-items-center rounded-full", !color && "bg-violet", className)}
      style={{ width: size, height: size, ...(color ? { background: color } : {}) }}
    >
      <AgentSpark size={Math.round(size * 0.72)} />
    </span>
  );
}
