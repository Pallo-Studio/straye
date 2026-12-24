import { ShellDoc } from "@straye/doc";
import * as Y from "yjs";
import { applyState, type DocState, fetchDocState, type SyncClient } from "~/lib/sync/convex-connect";
import { isKept } from "~/lib/sync/kept";
import { shellStore, type WarmState } from "./paged-room";
import { type Pass, passGeneration, peekPrimedPass } from "./room-pass";

// A file's shell and first page, fetched while the pointer rests on its card (the file route's loader starts this
// on hover, room-pass.ts scheduleWarm), so opening it shows the design from memory: useFileRoom hands the states to
// PagedRoom (options.warm), and IndexedDB and the sockets bring anything newer. Reads go over the socket's queries
// with the file's primed room pass, as a page warmed inside the editor does (convex-connect.ts fetchDocState).

/** Files kept warm, the newest kept. */
const KEPT = 4;
/** A warmed copy older than this is fetched again rather than shown. */
const FRESH_MS = 60_000;
/** Files warmed at once; more wait their turn, the latest hovered first. */
const CONCURRENCY = 2;

/** `generation`: who was signed in (room-pass.ts), so a copy read as someone else is never shown. */
type Entry = { at: number; generation: number; state: WarmState | null; done: Promise<void> };

const warmed = new Map<string, Entry>();
const queue: Array<() => Promise<void>> = [];
let running = 0;

function pump() {
  while (running < CONCURRENCY && queue.length > 0) {
    const next = queue.pop() as () => Promise<void>;
    running++;
    void next().finally(() => {
      running--;
      pump();
    });
  }
}

/** Fetches a file's shell and first page into memory, once a minute at most per file. */
export function warmFile(fileId: string, client: SyncClient, mint: () => Promise<Pass>): Promise<void> {
  const known = warmed.get(fileId);
  if (known && known.generation === passGeneration() && Date.now() - known.at < FRESH_MS) return known.done;
  let finish = () => {};
  const entry: Entry = {
    at: Date.now(),
    generation: passGeneration(),
    state: null,
    done: new Promise<void>((resolve) => {
      finish = resolve;
    }),
  };
  warmed.set(fileId, entry);
  for (const id of warmed.keys()) {
    if (warmed.size <= KEPT) break;
    warmed.delete(id);
  }
  const pass = async () => (await peekPrimedPass(fileId)) ?? (await mint());
  queue.push(async () => {
    try {
      // Opened here before: it shows from IndexedDB, and only what changed since is read (convex-connect.ts).
      if (await isKept(shellStore(fileId))) return;
      const shell = await fetchDocState(client, pass, "shell");
      if (!shell || warmed.get(fileId) !== entry) return;
      const doc = new Y.Doc();
      applyState(doc, shell);
      const first = new ShellDoc(doc).pages()[0]?.id;
      doc.destroy();
      const pages = new Map<string, DocState>();
      const page = first ? await fetchDocState(client, pass, first) : null;
      if (first && page) pages.set(first, page);
      if (warmed.get(fileId) === entry) entry.state = { shell, pages };
    } finally {
      finish();
    }
  });
  pump();
  return entry.done;
}

/** The warmed copy of a file, if one is here and fresh. Taken once: the room keeps it from then on. */
export function takeWarmFile(fileId: string): WarmState | null {
  const entry = warmed.get(fileId);
  if (!entry?.state || entry.generation !== passGeneration() || Date.now() - entry.at > FRESH_MS) return null;
  warmed.delete(fileId);
  return entry.state;
}
