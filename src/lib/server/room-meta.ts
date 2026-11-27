// A room's `meta` table, kept in memory in front of SQLite (sync-room.ts). Every update a browser sends used to
// read and rewrite several meta rows (who edited, when the autosave is due, the edit report, the thumbnail) and ask
// for the alarm, and Cloudflare holds a room's outgoing messages until its writes commit, so each broadcast waited
// on all of them. Reads now come from memory; writes come in two kinds:
//
// - set: written now. For anything that must survive the room being evicted: a value appearing or going, a task
//   becoming due sooner.
// - setSoon: kept in memory and written within FLUSH_MS, merged with every other change in between. For values that
//   only move along (edit counts, the latest edit, a debounced task pushed later). A value with nothing stored yet
//   is written now even so, so the row always exists on disk and a room evicted before the flush loses at most the
//   last second of movement, never the fact that there was something to do.
//
// The room is the only writer of its storage, and runs one event at a time, so memory and disk can't disagree
// except by the pending writes, which flush() writes out (before an alarm runs tasks, before a freeze).
//
// Plain, with its storage passed in, so it runs under test without Cloudflare.

/** Values set soon are written at most this long after. */
export const FLUSH_MS = 1_000;

/** What the cache needs of the table. */
export interface MetaRows {
  read(key: string): string | null;
  write(key: string, value: string | null): void;
  /** Every key starting with `prefix`, with its value. */
  list(prefix: string): { key: string; value: string }[];
}

export type Timers = {
  set: (run: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
};

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class MetaCache {
  private readonly values = new Map<string, string | null>();
  private readonly pending = new Set<string>();
  /** Every `due:` key and its time, read from storage once. */
  private dues: Map<string, number> | null = null;
  private timer: unknown = null;

  constructor(
    private readonly rows: MetaRows,
    private readonly timers: Timers = realTimers,
    private readonly flushMs = FLUSH_MS,
  ) {}

  get(key: string): string | null {
    if (this.values.has(key)) return this.values.get(key) ?? null;
    const value = this.rows.read(key);
    this.values.set(key, value);
    return value;
  }

  /** Writes now. A value already stored as it is costs a read the first time, and no write. */
  set(key: string, value: string | null): void {
    if (!this.pending.has(key) && this.get(key) === value) return;
    this.values.set(key, value);
    this.pending.delete(key);
    this.noteDue(key, value);
    this.rows.write(key, value);
  }

  /** Writes within FLUSH_MS. A removal, or a value with nothing stored yet, is written now (see the top). */
  setSoon(key: string, value: string | null): void {
    if (value === null || this.get(key) === null) {
      this.set(key, value);
      return;
    }
    if (this.get(key) === value) return;
    this.values.set(key, value);
    this.noteDue(key, value);
    this.pending.add(key);
    this.timer ??= this.timers.set(() => {
      this.timer = null;
      this.flush();
    }, this.flushMs);
  }

  /** Writes every pending value now. */
  flush(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    for (const key of this.pending) this.rows.write(key, this.values.get(key) ?? null);
    this.pending.clear();
  }

  /** Whether any value waits to be written. */
  get dirty(): boolean {
    return this.pending.size > 0;
  }

  /** The tasks that are due, with their times (`due:<task>` rows). */
  due(): Map<string, number> {
    if (!this.dues) {
      this.dues = new Map();
      for (const row of this.rows.list("due:")) {
        if (!this.values.has(row.key)) this.values.set(row.key, row.value);
        const at = Number(row.value);
        if (Number.isFinite(at)) this.dues.set(row.key.slice(4), at);
      }
    }
    return this.dues;
  }

  /** When the next task is due, or null. */
  nextDue(): number | null {
    let next: number | null = null;
    for (const at of this.due().values()) if (next === null || at < next) next = at;
    return next;
  }

  /** Forgets everything in memory, pending writes included: the table was emptied (or deleted) under it. */
  forget(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    this.values.clear();
    this.pending.clear();
    this.dues = null;
  }

  private noteDue(key: string, value: string | null) {
    if (!key.startsWith("due:")) return;
    const dues = this.due();
    const task = key.slice(4);
    const at = value === null ? Number.NaN : Number(value);
    if (Number.isFinite(at)) dues.set(task, at);
    else dues.delete(task);
  }
}

/**
 * Whether the alarm must be set again for a task now due at `next`: when no alarm is set, or the one set fires
 * later. An alarm set earlier than needed is left; it wakes the room, finds nothing due yet, and sets the next.
 */
export function alarmNeeded(armed: number | null, next: number | null): boolean {
  if (next === null) return false;
  return armed === null || armed > next;
}
