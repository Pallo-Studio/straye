import { createStore, del, get, set, type UseStore } from "idb-keyval";
import type { KeptCopy, KeptState } from "./convex-connect";

// What this browser remembers of each doc's IndexedDB copy (y-indexeddb), beside it: the cursor it was good up to when
// everything had settled, and a fingerprint of what it held then. Opened again exactly as it was, the doc only needs
// what came after (convex-connect.ts). Losing the record only means reading the whole doc again.

let shared: UseStore | null = null;
const store = () => {
  shared ??= createStore("straye-kept", "docs");
  return shared;
};

// Every read and write in a try: a browser without storage (some private windows) throws at the first touch.
async function read(name: string): Promise<KeptState | null> {
  try {
    return (await get<KeptState>(name, store())) ?? null;
  } catch {
    return null;
  }
}

/** `name` is the doc's IndexedDB name (paged-room.ts shellStore, pageStore). */
export function keptCopy(name: string): KeptCopy {
  return {
    read: () => read(name),
    write: async (state) => {
      try {
        await set(name, state, store());
      } catch {
        // Not remembered: the doc is read whole next time.
      }
    },
  };
}

/** Whether a doc's copy here could show it without reading it from Convex. */
export async function isKept(name: string): Promise<boolean> {
  return (await read(name)) !== null;
}

/** The doc's copy is being deleted. */
export async function forgetKept(name: string): Promise<void> {
  try {
    await del(name, store());
  } catch {
    // Nothing was kept.
  }
}
