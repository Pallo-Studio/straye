// Shapes and limits shared by the sync functions (convex/sync.ts), the server's doc work (convex/docStore.ts) and
// the browser's transport (src/lib/sync/convex-connect.ts). No Convex imports, so the browser bundles it.

/** A snapshot is stored in rows of at most this many bytes (a Convex document holds at most 1 MiB). */
export const SNAPSHOT_CHUNK_BYTES = 900_000;
/** An update bigger than this is sent as parts of this size. */
export const UPDATE_PART_BYTES = 900_000;
/** Updates returned by one read; a doc with more than this since its snapshot is read page by page. */
export const UPDATES_PAGE = 500;
/**
 * How far behind its newest update a reader starts its next read. A transaction can commit after another that was
 * created later, so a row may appear just behind the newest one already seen; Yjs ignores updates it already has.
 */
export const OVERLAP_MS = 5_000;

/** How often a browser alone on a page saves, and how often while others are there too. */
export const SAVE_ALONE_MS = 1_000;
export const SAVE_TOGETHER_MS = 100;

export type WireUpdate = {
  id: string;
  /** The row's _creationTime: the read cursor. */
  t: number;
  data: ArrayBuffer;
  part?: { group: string; index: number; count: number };
};

/** Joins parted updates, dropping groups that aren't complete yet. Order follows the first part of each group. */
export function joinParts(updates: WireUpdate[]): { complete: Uint8Array[]; waiting: number } {
  const out: Uint8Array[] = [];
  const groups = new Map<string, { count: number; parts: Map<number, Uint8Array>; slot: number }>();
  for (const update of updates) {
    if (!update.part) {
      out.push(new Uint8Array(update.data));
      continue;
    }
    let group = groups.get(update.part.group);
    if (!group) {
      group = { count: update.part.count, parts: new Map(), slot: out.length };
      groups.set(update.part.group, group);
      out.push(new Uint8Array(0));
    }
    group.parts.set(update.part.index, new Uint8Array(update.data));
  }
  let waiting = 0;
  for (const group of groups.values()) {
    if (group.parts.size < group.count) {
      waiting += 1;
      continue;
    }
    const size = [...group.parts.values()].reduce((sum, part) => sum + part.byteLength, 0);
    const joined = new Uint8Array(size);
    let offset = 0;
    for (let index = 0; index < group.count; index += 1) {
      const part = group.parts.get(index) as Uint8Array;
      joined.set(part, offset);
      offset += part.byteLength;
    }
    out[group.slot] = joined;
  }
  return { complete: out.filter((update) => update.byteLength > 0), waiting };
}

/** Splits an update into parts small enough for a row each. */
export function splitUpdate(update: Uint8Array, size = UPDATE_PART_BYTES): Uint8Array[] {
  if (update.byteLength <= size) return [update];
  const parts: Uint8Array[] = [];
  for (let offset = 0; offset < update.byteLength; offset += size) parts.push(update.subarray(offset, offset + size));
  return parts;
}
