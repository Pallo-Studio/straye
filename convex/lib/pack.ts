import { gunzipSync } from "fflate";
import { SNAPSHOT_CHUNK_BYTES } from "./syncWire";

// Snapshots are stored gzipped (docHeads.packed): a big page's Yjs state is mostly repeated style names and values, and
// comes to about a tenth of its size. fflate rather than node:zlib, so queries and the default runtime read them too;
// compaction, which writes them, runs in Node (docWork.ts).

/** A snapshot from its stored rows. */
export function unpackSnapshot(rows: Uint8Array[], packed: boolean | undefined): Uint8Array {
  const size = rows.reduce((sum, row) => sum + row.byteLength, 0);
  const whole = new Uint8Array(size);
  let offset = 0;
  for (const row of rows) {
    whole.set(row, offset);
    offset += row.byteLength;
  }
  return packed ? gunzipSync(whole) : whole;
}

/** How many chunks a snapshot has as browsers from before packing read it: slices of the unpacked state. */
export const plainChunks = (head: { packed?: boolean; bytes: number; chunks: number }) =>
  head.packed ? Math.ceil(head.bytes / SNAPSHOT_CHUNK_BYTES) : head.chunks;
