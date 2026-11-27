import * as encoding from "lib0/encoding";
import * as Y from "yjs";

// When a socket that may not edit sends the room a change, the room drops it and says so (MESSAGE_REFUSED), and the
// browser throws its copy away and loads the room's, so it never keeps edits the file never got. The room only
// says so for a real change: a viewer's browser sends its state on every connect, which is harmless when there is
// nothing in it the room doesn't already have.

/** A write the room would not take, and why. */
export const MESSAGE_REFUSED = 4;

export function refusedMessage(reason: string): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_REFUSED);
  encoding.writeVarString(encoder, reason);
  return encoding.toUint8Array(encoder);
}

/** True when `update` holds anything `doc` doesn't: new items, deletions of live items, or parts it can't place. */
export function wouldChange(doc: Y.Doc, update: Uint8Array): boolean {
  const scratch = new Y.Doc();
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(doc));
    let changed = false;
    scratch.on("afterTransaction", (transaction: Y.Transaction) => {
      if (transaction.deleteSet.clients.size > 0) changed = true;
      for (const [client, clock] of transaction.afterState) {
        if ((transaction.beforeState.get(client) ?? 0) !== clock) changed = true;
      }
    });
    Y.applyUpdate(scratch, update);
    const store = scratch.store as unknown as { pendingStructs: unknown; pendingDs: unknown };
    return changed || store.pendingStructs !== null || store.pendingDs !== null;
  } finally {
    scratch.destroy();
  }
}
