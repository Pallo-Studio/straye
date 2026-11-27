import type { IconSetId } from "@straye/doc";
import type { IconHit } from "../../lib/icons/search";
import type { IconRequest, IconResponse } from "./worker";

// Talks to the icon search worker: one worker per tab, started the first time the Icons panel opens. The worker is
// spawned from a module loaded only in the browser (spawn.ts). The server build drops the dead import, so it never
// bundles the worker and the two icon sets the worker loads, which would otherwise ride along in the Worker upload
// next to the server's own copy.

type Pending = { resolve: (value: { hits: IconHit[]; total: number }) => void; reject: (error: Error) => void };

let starting: Promise<Worker> | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function ensureWorker(): Promise<Worker> {
  if (import.meta.env.SSR) return Promise.reject(new Error("Icon search runs in the browser."));
  starting ??= import("./spawn").then(({ spawnIconWorker }) => {
    const worker = spawnIconWorker();
    worker.onmessage = (event: MessageEvent<IconResponse>) => {
      const response = event.data;
      const waiting = pending.get(response.id);
      if (!waiting) return;
      pending.delete(response.id);
      if ("error" in response) waiting.reject(new Error(response.error));
      else waiting.resolve({ hits: response.hits, total: response.total });
    };
    worker.onerror = (event) => {
      for (const waiting of pending.values()) waiting.reject(new Error(event.message || "Icon search stopped."));
      pending.clear();
      worker.terminate();
      starting = null;
    };
    return worker;
  });
  return starting;
}

type Omitted<T> = T extends unknown ? Omit<T, "id"> : never;

function ask(request: Omitted<IconRequest>): Promise<{ hits: IconHit[]; total: number }> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ensureWorker()
      .then((worker) => worker.postMessage({ ...request, id } as IconRequest))
      .catch((error: unknown) => {
        pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
  });
}

export const searchIconSet = (set: IconSetId, query: string, limit = 160, offset = 0) =>
  ask({ kind: "search", set, query, limit, offset });

export const iconsNamed = (set: IconSetId, names: string[]) => ask({ kind: "names", set, names });
