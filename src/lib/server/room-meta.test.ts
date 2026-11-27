import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alarmNeeded, FLUSH_MS, MetaCache } from "./room-meta";

/** A meta table in memory that counts what reaches it, as SQLite would see it. */
function table(initial: Record<string, string> = {}) {
  const rows = new Map(Object.entries(initial));
  const writes: [string, string | null][] = [];
  let reads = 0;
  const cache = new MetaCache({
    read: (key) => {
      reads++;
      return rows.get(key) ?? null;
    },
    write: (key, value) => {
      writes.push([key, value]);
      if (value === null) rows.delete(key);
      else rows.set(key, value);
    },
    list: (prefix) => [...rows].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
  });
  return { cache, rows, writes, reads: () => reads };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a room's meta in memory", () => {
  it("reads each key from storage once", () => {
    const { cache, reads } = table({ fileId: "f1" });
    for (let i = 0; i < 50; i++) expect(cache.get("fileId")).toBe("f1");
    expect(reads()).toBe(1);
  });

  it("writes a value that appears at once, then merges the changes after it into one write a second later", () => {
    const { cache, rows, writes } = table();
    cache.setSoon("dirty", JSON.stringify({ u1: 1 }));
    // Nothing was stored, so the row exists on disk at once: an eviction can't lose that the file changed.
    expect(rows.get("dirty")).toBe('{"u1":1}');
    // A drag: a hundred counts, none written yet, each read back as it is.
    for (let n = 2; n <= 100; n++) cache.setSoon("dirty", JSON.stringify({ u1: n }));
    expect(writes).toHaveLength(1);
    expect(cache.get("dirty")).toBe('{"u1":100}');
    expect(cache.dirty).toBe(true);
    vi.advanceTimersByTime(FLUSH_MS);
    expect(writes).toHaveLength(2);
    expect(rows.get("dirty")).toBe('{"u1":100}');
    expect(cache.dirty).toBe(false);
  });

  it("writes removals at once, and a removal or set cancels the soon write", () => {
    const { cache, rows, writes } = table({ pendingEdit: "a" });
    cache.setSoon("pendingEdit", "b");
    cache.set("pendingEdit", null);
    expect(rows.has("pendingEdit")).toBe(false);
    vi.advanceTimersByTime(FLUSH_MS);
    // The stale "b" never lands after the removal.
    expect(rows.has("pendingEdit")).toBe(false);
    expect(writes).toEqual([["pendingEdit", null]]);
  });

  it("skips writing a value already stored as it is", () => {
    const { cache, writes } = table({ origin: "https://a" });
    cache.set("origin", "https://a");
    cache.set("origin", "https://a");
    expect(writes).toEqual([]);
    cache.set("origin", "https://b");
    expect(writes).toEqual([["origin", "https://b"]]);
  });

  it("writes everything pending on flush, before a freeze or an alarm reads storage", () => {
    const { cache, rows } = table({ edits: "1", lastEdit: "x" });
    cache.setSoon("edits", "2");
    cache.setSoon("lastEdit", "y");
    cache.flush();
    expect(Object.fromEntries(rows)).toEqual({ edits: "2", lastEdit: "y" });
  });

  it("keeps due tasks in memory, so scheduling an autosave on every edit reads nothing", () => {
    const { cache, reads } = table({ "due:snapshot": "500", "due:report": "200", other: "1" });
    expect(cache.nextDue()).toBe(200);
    cache.set("due:report", null);
    expect(cache.nextDue()).toBe(500);
    cache.setSoon("due:snapshot", "900");
    cache.set("due:thumbnail", "700");
    expect([...cache.due()].sort()).toEqual([
      ["snapshot", 900],
      ["thumbnail", 700],
    ]);
    expect(cache.nextDue()).toBe(700);
    // One listing of the due rows; no reads beyond the new key's.
    expect(reads()).toBe(1);
  });

  it("forgets everything, pending writes included, when the table is emptied under it", () => {
    const { cache, rows, writes } = table({ dirty: "1", "due:snapshot": "5" });
    cache.setSoon("dirty", "2");
    rows.clear();
    cache.forget();
    vi.advanceTimersByTime(FLUSH_MS);
    expect(writes).toEqual([]);
    expect(cache.get("dirty")).toBeNull();
    expect(cache.nextDue()).toBeNull();
  });
});

describe("setting the alarm", () => {
  it("only when none is set, or the one set fires after the next task", () => {
    expect(alarmNeeded(null, null)).toBe(false);
    expect(alarmNeeded(null, 100)).toBe(true);
    expect(alarmNeeded(200, 100)).toBe(true);
    expect(alarmNeeded(100, 100)).toBe(false);
    // Set sooner than needed: it wakes the room, finds nothing due, and sets the next.
    expect(alarmNeeded(50, 100)).toBe(false);
  });
});
