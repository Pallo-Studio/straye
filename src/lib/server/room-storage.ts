// How a room's doc is laid out in its SQLite storage (sync-room.ts): a snapshot split into chunks, updates too big for one row split into parts, and the log of small updates.

/** Split update rows grouped by update, in order. */
export function groupParts(parts: { id: number; data: ArrayBuffer }[]): Uint8Array[][] {
  const groups: Uint8Array[][] = [];
  let current: number | null = null;
  for (const part of parts) {
    if (part.id !== current) {
      groups.push([]);
      current = part.id;
    }
    groups[groups.length - 1]?.push(new Uint8Array(part.data));
  }
  return groups;
}

export function joinChunks(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
