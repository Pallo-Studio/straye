// When a page's room tells its shell about itself (page-room.ts publish), and when it lets go of its doc. Pure, so
// the timing is tested without Cloudflare.

/** A page publishes once its edits have been quiet this long... */
export const PUBLISH_QUIET_MS = 1_000;
/** ...but no later than this after the first edit it covers, so a page edited nonstop still shows up elsewhere. */
export const PUBLISH_MAX_WAIT_MS = 5_000;

/** When the next publish is due, debounced: each edit pushes it back, up to PUBLISH_MAX_WAIT_MS after the first. */
export function publishDueAt({ now, pendingSince }: { now: number; pendingSince: number | null }): number {
  return Math.min(now + PUBLISH_QUIET_MS, (pendingSince ?? now) + PUBLISH_MAX_WAIT_MS);
}

/** Adds one edit by `userId` ("" for an edit nobody signed) to the counts a version credits. */
export function countEdit(counts: Record<string, number>, userId: string | null): Record<string, number> {
  const key = userId ?? "";
  return { ...counts, [key]: (counts[key] ?? 0) + 1 };
}

/** Two sets of edit counts together. */
export function mergeEdits(a: Record<string, number>, b: Record<string, number>): Record<string, number> {
  const out = { ...a };
  for (const [key, count] of Object.entries(b)) out[key] = (out[key] ?? 0) + count;
  return out;
}

/**
 * A page's room drops its doc this long after the last socket left. Rooms of one class can share an isolate and its
 * 128 MB, so a page nobody is on must not keep its doc in memory.
 */
export const IDLE_UNLOAD_MS = 60_000;

export type IdleState = {
  /** Whether the doc is in memory. */
  loaded: boolean;
  /** Open sockets. */
  sockets: number;
  /** RPCs still running. */
  busy: number;
  /** When the last socket left, or null when none has (the doc was loaded for an RPC alone). */
  lastLeftAt: number | null;
  now: number;
};

/**
 * What a page's room does with its doc now: keep it (someone is on the page, or an RPC is running), unload it (it
 * was loaded only for an RPC, or the last socket left IDLE_UNLOAD_MS ago), or look again at `at`.
 */
export function idleAction(state: IdleState): { kind: "keep" } | { kind: "unload" } | { kind: "later"; at: number } {
  if (!state.loaded || state.sockets > 0 || state.busy > 0) return { kind: "keep" };
  if (state.lastLeftAt === null) return { kind: "unload" };
  const at = state.lastLeftAt + IDLE_UNLOAD_MS;
  return state.now >= at ? { kind: "unload" } : { kind: "later", at };
}
