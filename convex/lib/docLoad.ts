import * as Y from "yjs";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { unpackSnapshot } from "./pack";
import { joinParts, splitUpdate, type WireUpdate } from "./syncWire";

// Loading a doc in an action, and saving what the action changed. A loaded doc collects the updates made to it after
// loading, so `changes` is exactly what the action did, appended as one update; anyone editing meanwhile merges with
// it as with any other collaborator. (A diff against the loaded state vector would not do: Yjs always sends the whole
// delete set with one, so a doc with any deletion would look changed on every save.)

export type LoadedDoc = {
  fileId: Id<"files">;
  doc: string;
  ydoc: Y.Doc;
  /** The state the doc was loaded at. */
  base: Uint8Array;
  /** Updates made to the doc since it was loaded or last saved. */
  made: Uint8Array[];
  /** The snapshot generation it was loaded from, and the newest update in it. */
  gen: number;
  upTo: number;
  newest: number;
  /** Updates read after the snapshot, and their bytes (compaction folds these). */
  updates: number;
  updateBytes: number;
  /** Those updates, by id and time. */
  folded: { id: string; t: number }[];
  /** Whether its snapshot is stored gzipped (lib/pack.ts), or it has none. */
  packed: boolean;
};

/**
 * Reads a doc: the head, every chunk of its generation, then its updates after the snapshot (up to `until` when
 * given, so a compaction folds only updates old enough to be settled). Parted updates are joined; a group still
 * missing parts is left out, and `newest` stops before it so a compaction never folds past it.
 */
export async function loadDoc(
  ctx: ActionCtx,
  fileId: Id<"files">,
  doc: string,
  options: { until?: number } = {},
): Promise<LoadedDoc> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const head = await ctx.runQuery(internal.docStore.readHead, { fileId, doc });
    const ydoc = new Y.Doc({ gc: true });
    let complete = true;
    if (head) {
      const chunks: Uint8Array[] = [];
      for (let seq = 0; seq < head.chunks; seq += 1) {
        const data = await ctx.runQuery(internal.docStore.readChunk, { fileId, doc, gen: head.gen, seq });
        if (!data) {
          complete = false;
          break;
        }
        chunks.push(new Uint8Array(data));
      }
      // A compaction replaced the generation while it was being read: read the new one.
      if (!complete) continue;
      // A head booked for a first compaction has no chunks yet.
      if (chunks.length) Y.applyUpdate(ydoc, unpackSnapshot(chunks, head.packed));
    }
    const upTo = head?.upTo ?? 0;
    const rows: WireUpdate[] = [];
    let after = upTo;
    let moved = false;
    for (;;) {
      const page = await ctx.runQuery(internal.docStore.readUpdates, { fileId, doc, after, until: options.until });
      // A compaction committed after the chunks were read: updates it folded may already be gone. Read again.
      if (page.gen !== (head?.gen ?? 0)) {
        moved = true;
        break;
      }
      rows.push(...page.updates);
      if (!page.more || !page.updates.length) break;
      after = page.updates[page.updates.length - 1]?.t ?? after;
    }
    if (moved) continue;
    const { complete: updates, waitingSince } = joinRows(rows);
    if (updates.length) Y.applyUpdate(ydoc, Y.mergeUpdates(updates));
    const settled = waitingSince === null ? rows : rows.filter((row) => row.t < waitingSince);
    const made: Uint8Array[] = [];
    ydoc.on("update", (update: Uint8Array) => made.push(update));
    return {
      fileId,
      doc,
      ydoc,
      base: Y.encodeStateVector(ydoc),
      made,
      gen: head?.gen ?? 0,
      upTo,
      newest: settled.length ? Math.max(...settled.map((row) => row.t)) : upTo,
      updates: settled.length,
      updateBytes: settled.reduce((sum, row) => sum + row.data.byteLength, 0),
      folded: settled.map((row) => ({ id: row.id, t: row.t })),
      packed: !head?.chunks || !!head.packed,
    };
  }
  throw new Error(`The doc ${doc} kept changing while it was read.`);
}

function joinRows(rows: WireUpdate[]): { complete: Uint8Array[]; waitingSince: number | null } {
  const { complete } = joinParts(rows);
  // Distinct part indexes: a part sent twice (a retried save) mustn't make an incomplete group look whole.
  const counts = new Map<string, { count: number; seen: Set<number>; first: number }>();
  for (const row of rows) {
    if (!row.part) continue;
    const group = counts.get(row.part.group) ?? { count: row.part.count, seen: new Set<number>(), first: row.t };
    group.seen.add(row.part.index);
    group.first = Math.min(group.first, row.t);
    counts.set(row.part.group, group);
  }
  let waitingSince: number | null = null;
  for (const group of counts.values())
    if (group.seen.size < group.count) waitingSince = Math.min(waitingSince ?? group.first, group.first);
  return { complete, waitingSince };
}

export function joinBytes(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** What the action changed since loading, or null when nothing. */
export function changes(loaded: LoadedDoc): Uint8Array | null {
  if (!loaded.made.length) return null;
  return loaded.made.length === 1 ? (loaded.made[0] as Uint8Array) : Y.mergeUpdates(loaded.made);
}

/** A mutation's arguments are limited (8 MiB): appends are sent in calls of at most this many bytes. */
const APPEND_CALL_BYTES = 4_000_000;

/**
 * Appends updates the server made. Each update is split into row-sized parts first, so no single call carries more
 * than APPEND_CALL_BYTES: a big doc (a clone, a restore) goes over several calls, and readers apply its parts once
 * they are all there.
 */
export async function appendUpdates(
  ctx: ActionCtx,
  fileId: Id<"files">,
  updates: { doc: string; data: Uint8Array }[],
  options: { by: string; quiet?: boolean },
): Promise<void> {
  type Piece = { doc: string; data: ArrayBuffer; part?: { group: string; index: number; count: number } };
  const pieces: Piece[] = [];
  for (const { doc, data } of updates) {
    const parts = splitUpdate(data);
    const group = parts.length > 1 ? crypto.randomUUID() : null;
    for (const [index, part] of parts.entries())
      pieces.push({
        doc,
        data: part.slice().buffer as ArrayBuffer,
        ...(group ? { part: { group, index, count: parts.length } } : {}),
      });
  }
  let batch: Piece[] = [];
  let bytes = 0;
  const send = async () => {
    if (!batch.length) return;
    await ctx.runMutation(internal.docStore.append, {
      fileId,
      updates: batch,
      by: options.by,
      quiet: !!options.quiet,
    });
    batch = [];
    bytes = 0;
  };
  for (const piece of pieces) {
    if (bytes + piece.data.byteLength > APPEND_CALL_BYTES) await send();
    batch.push(piece);
    bytes += piece.data.byteLength;
  }
  await send();
}

/** Saves what the actions changed in each doc; small changes to several docs land in one call. */
export async function saveDocs(
  ctx: ActionCtx,
  fileId: Id<"files">,
  docs: LoadedDoc[],
  options: { by: string; quiet?: boolean },
): Promise<number> {
  const updates = docs.flatMap((loaded) => {
    const update = changes(loaded);
    return update ? [{ doc: loaded.doc, data: update }] : [];
  });
  if (!updates.length) return 0;
  await appendUpdates(ctx, fileId, updates, options);
  for (const loaded of docs) {
    loaded.base = Y.encodeStateVector(loaded.ydoc);
    loaded.made.length = 0;
  }
  return updates.length;
}
