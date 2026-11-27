import { type PageSnapshot, pageSnapshotKey, type ShellSnapshot, toManifest, type VersionManifest } from "@straye/doc";

// Versions of a paged file (format 2). The shell writes a manifest (its pages, tokens, libraries and mains, and each
// page's snapshot key) at snapshots/<fileId>/<ts>-<hex>.json, recorded in Convex like a whole-file snapshot. Each
// page's room writes its own snapshot at snapshots/<fileId>/pages/<pageId>/<sha256>.json, keyed by content, so a page
// that didn't change since the last version is stored once and every manifest since points at it.

/** A page's part of a version, as its room saved it. */
export type PageVersion = { key: string; bytes: number; written: boolean };

/**
 * Stores one page's snapshot unless it is already stored: the room remembers the last key it wrote (`lastKey`), and
 * anything else is looked up (`exists`) before writing, since the same content always gives the same key.
 */
export async function savePageVersion(
  fileId: string,
  page: PageSnapshot,
  deps: {
    lastKey: string | null;
    exists: (key: string) => Promise<boolean>;
    put: (key: string, body: Uint8Array) => Promise<void>;
  },
): Promise<PageVersion> {
  const key = await pageSnapshotKey(fileId, page);
  if (key === deps.lastKey || (await deps.exists(key))) return { key, bytes: 0, written: false };
  const body = new TextEncoder().encode(JSON.stringify(page));
  await deps.put(key, body);
  return { key, bytes: body.byteLength, written: true };
}

/**
 * The manifest for the shell as it is now, asking each page's room for its part one page at a time: rooms of one
 * class can share an isolate, so two page docs loaded at once could be more than it has. Bytes counts what this
 * version newly stored.
 */
export async function buildManifest(
  shell: ShellSnapshot,
  savePage: (pageId: string) => Promise<PageVersion>,
): Promise<{ manifest: VersionManifest; bytes: number; written: number }> {
  const pageKeys: Record<string, string> = {};
  let bytes = 0;
  let written = 0;
  for (const page of shell.pages) {
    const saved = await savePage(page.id);
    pageKeys[page.id] = saved.key;
    if (saved.written) {
      bytes += saved.bytes;
      written++;
    }
  }
  return { manifest: toManifest(shell, pageKeys), bytes, written };
}

/** A manifest's content hash (SHA-256, hex): two versions with the same hash hold exactly the same file. */
export async function manifestHash(body: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(body));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** R2 custom metadata on a manifest, so version routes can tell one from a whole-file snapshot without reading it. */
export const MANIFEST_FORMAT = "2";
