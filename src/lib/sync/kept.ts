import { createStore, del, get, type UseStore, update } from "idb-keyval";
import type { KeptCopy } from "./convex-connect";

// What this browser remembers of each doc's IndexedDB copy (y-indexeddb), beside it: the cursor the copy is good up to,
// and which tabs have edits in it that Convex may not have yet. Opening a doc again with a cursor and nothing unsent
// asks Convex only for what came after (convex-connect.ts). Losing it only means reading the whole doc again.

type Record = {
  cursor?: number;
  /** Tabs with edits on their way, by their id. One that crashed leaves its mark, so its edits are looked for. */
  unsent?: { [tab: string]: true };
};

const tab = Math.random().toString(36).slice(2);
let shared: UseStore | null = null;
const store = () => {
  shared ??= createStore("straye-kept", "docs");
  return shared;
};

// Async, so that a browser without storage (some private windows throw at the first touch) only means nothing is kept.
const change = async (name: string, next: (record: Record) => Record) => {
  try {
    await update<Record>(name, (record) => next(record ?? {}), store());
  } catch {
    // Not remembered: the doc is read whole next time.
  }
};

/** `name` is the doc's IndexedDB name (paged-room.ts shellStore, pageStore). */
export function keptCopy(name: string): KeptCopy {
  return {
    cursor: async () => {
      const record = await get<Record>(name, store());
      return record?.cursor !== undefined && !Object.keys(record.unsent ?? {}).length ? record.cursor : null;
    },
    settled: (cursor) => void change(name, (record) => ({ ...record, cursor })),
    unsent: () => void change(name, (record) => ({ ...record, unsent: { ...record.unsent, [tab]: true } })),
    sent: () =>
      void change(name, (record) => {
        const { [tab]: _, ...unsent } = record.unsent ?? {};
        return { ...record, unsent };
      }),
    reconciled: () => void change(name, (record) => ({ ...record, unsent: {} })),
  };
}

/** Whether a doc's copy here could show it without reading it from Convex. */
export async function isKept(name: string): Promise<boolean> {
  try {
    return (await get<Record>(name, store()))?.cursor !== undefined;
  } catch {
    return false;
  }
}

/** The doc's copy is being deleted. */
export async function forgetKept(name: string): Promise<void> {
  try {
    await del(name, store());
  } catch {
    // Nothing was kept.
  }
}
