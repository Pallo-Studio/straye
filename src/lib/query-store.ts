import type { PersistedClient } from "@tanstack/query-persist-client-core";
import { createStore, get, type UseStore } from "idb-keyval";

// Where lib/query-persist.ts keeps the dashboard's cached Convex results: an IndexedDB database of its own. Apart from
// it so src/boot.ts can start reading the copy before the rest of the app (and TanStack Query) has loaded.

export const PERSIST_KEY = "dashboard";

let idb: UseStore | null = null;
export const queryStore = () => {
  idb ??= createStore("straye-query-cache", "queries");
  return idb;
};

/** Reads the kept copy; never rejects (no IndexedDB, or nothing kept, is undefined). */
export function readPersisted(): Promise<PersistedClient | undefined> {
  try {
    return get<PersistedClient>(PERSIST_KEY, queryStore()).catch(() => undefined);
  } catch {
    return Promise.resolve(undefined);
  }
}
