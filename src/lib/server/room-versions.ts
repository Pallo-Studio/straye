import * as Y from "yjs";

// When an autosave has nothing new to keep (file-shell.ts saveVersion).

/**
 * A short key for exactly the edits a doc holds: the same for two docs holding the same edits, different after any
 * edit. Made from the state vector and the delete set together (a Yjs snapshot): deleting something adds to the
 * delete set without moving the state vector, so the vector alone would call a doc with layers deleted unchanged.
 */
export async function docVersionKey(doc: Y.Doc): Promise<string> {
  const encoded = Y.encodeSnapshot(Y.snapshot(doc));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(encoded)));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary);
}
