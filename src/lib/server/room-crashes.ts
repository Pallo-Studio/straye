// Alarm tasks the room's isolate died under (sync-room.ts noteCrashedTasks). Stored in meta as "count:lastAt".

/** Crashes in a row after which a task stops running for a while. */
export const CRASH_LIMIT = 2;
/** How long a task that keeps resetting the room waits before it is tried again. */
export const CRASH_COOLDOWN_MS = 6 * 60 * 60_000;

function parse(value: string | null): { count: number; at: number } {
  const [count, at] = (value ?? "").split(":").map(Number);
  return { count: Number.isFinite(count) ? (count as number) : 0, at: Number.isFinite(at) ? (at as number) : 0 };
}

/** The record after one more crash at `now`. Crashes older than the cooldown no longer count. */
export function recordCrash(value: string | null, now: number): string {
  const { count, at } = parse(value);
  const recent = now - at < CRASH_COOLDOWN_MS ? count : 0;
  return `${recent + 1}:${now}`;
}

/** Whether a task has crashed the room CRASH_LIMIT times in a row, the last within the cooldown. */
export function crashedOut(value: string | null, now: number): boolean {
  const { count, at } = parse(value);
  return count >= CRASH_LIMIT && now - at < CRASH_COOLDOWN_MS;
}
