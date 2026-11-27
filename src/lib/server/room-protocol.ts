import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as sync from "y-protocols/sync";
import * as Y from "yjs";
import { type AwarenessEntry, MESSAGE_SYNC, sanitizePresence } from "../sync/presence-wire";
import { refusedMessage, wouldChange } from "../sync/refusal";

// The sync protocol every room speaks (sync-room.ts): y-protocols sync and awareness over one WebSocket, framed as
// y-websocket frames them. Pure, so it runs under test without Cloudflare: the rooms only add sockets and storage.

/** A whole socket message carrying one doc update. */
export function updateMessage(update: Uint8Array): Uint8Array {
  const message = encoding.createEncoder();
  encoding.writeVarUint(message, MESSAGE_SYNC);
  sync.writeUpdate(message, update);
  return encoding.toUint8Array(message);
}

/** The room's opening message: its state vector, so the client sends back whatever the room lacks. */
export function syncStep1Message(doc: Y.Doc): Uint8Array {
  const hello = encoding.createEncoder();
  encoding.writeVarUint(hello, MESSAGE_SYNC);
  sync.writeSyncStep1(hello, doc);
  return encoding.toUint8Array(hello);
}

/**
 * The answer to a client that has nothing yet, straight from storage: every stored update merged into one sync step
 * 2 (an empty update when there is none). One message, because a browser counts itself synced on step 2: sent as
 * the snapshot then the log, it showed the file without its latest edits until the rest arrived. Merging costs
 * memory in proportion to the stored bytes; never Y.encodeStateAsUpdate over a whole doc, which a very big file
 * can't afford next to the doc itself.
 */
export function storedSyncMessages(stored: Uint8Array[]): Uint8Array[] {
  const state = stored.length > 1 ? Y.mergeUpdates(stored) : (stored[0] ?? new Uint8Array([0, 0]));
  const head = encoding.createEncoder();
  encoding.writeVarUint(head, MESSAGE_SYNC);
  encoding.writeVarUint(head, sync.messageYjsSyncStep2);
  encoding.writeVarUint8Array(head, state);
  return [encoding.toUint8Array(head)];
}

/** What a room does with one sync message from a socket. */
export type SyncAnswer =
  /** Send the stored updates (storedSyncMessages): the client has nothing and the room has a snapshot. */
  | { kind: "stored" }
  /** Send `message` back, if there is one. Edits from an editor were applied to the doc in `origin`. */
  | { kind: "reply"; message: Uint8Array | null }
  /** A viewer's real change was dropped: tell them (refusedMessage) so their browser reloads the room's copy. */
  | { kind: "refused"; message: Uint8Array };

/**
 * Reads one sync message (the type byte already read) and answers it. Editors' steps 2 and updates apply to the doc
 * in `origin` (the socket, so the room can broadcast to everyone else); viewers' are dropped. `doc` is called only
 * when the doc is needed, so a client with nothing yet is answered from storage without loading it.
 */
export function answerSync(
  decoder: decoding.Decoder,
  options: { doc: () => Y.Doc; canEdit: boolean; hasStored: () => boolean; origin: unknown },
): SyncAnswer {
  const reply = encoding.createEncoder();
  encoding.writeVarUint(reply, MESSAGE_SYNC);
  const step = decoding.readVarUint(decoder);
  if (step === sync.messageYjsSyncStep1) {
    const vector = decoding.readVarUint8Array(decoder);
    if (Y.decodeStateVector(vector).size === 0 && options.hasStored()) return { kind: "stored" };
    sync.writeSyncStep2(reply, options.doc(), vector);
  } else if (options.canEdit && step === sync.messageYjsSyncStep2)
    sync.readSyncStep2(decoder, options.doc(), options.origin);
  else if (options.canEdit && step === sync.messageYjsUpdate) sync.readUpdate(decoder, options.doc(), options.origin);
  else if (step === sync.messageYjsSyncStep2 || step === sync.messageYjsUpdate) {
    // Viewers only ever read: their step 2 and updates are dropped here, whatever their client does. When one
    // carries a real change, the browser is told, so it drops its copy and loads the room's again.
    if (wouldChange(options.doc(), decoding.readVarUint8Array(decoder)))
      return { kind: "refused", message: refusedMessage("You can only view this file, so that change wasn't saved.") };
  }
  return { kind: "reply", message: encoding.length(reply) > 1 ? encoding.toUint8Array(reply) : null };
}

/** Who a socket is, as far as presence goes: from its room pass, never from what its browser claims. */
export type PresenceSpeaker = {
  userId: string;
  name: string;
  /** Awareness client id to its last clock, for every client this socket has spoken for. */
  clients: Record<string, number>;
  /** Shell sockets: the page the browser said it has open, which its presence is tagged with. */
  page?: string;
};

/**
 * The entries a room passes on from one socket's awareness update, and the socket's clients afterwards. A socket
 * speaks for its own clients only (at most four: one per tab and doc), each state is sanitized, and with `page`
 * set a state that names no page is tagged with it, so a file's presence can live in its shell for every page.
 */
export function relayAwareness(
  entries: AwarenessEntry[],
  who: PresenceSpeaker,
): { out: AwarenessEntry[]; clients: Record<string, number> } {
  const out: AwarenessEntry[] = [];
  const clients = { ...who.clients };
  for (const entry of entries.slice(0, 4)) {
    const key = String(entry.clientId);
    const state = sanitizePresence(entry.state, { id: who.userId, name: who.name, kind: "person" });
    if (!(key in clients) && Object.keys(clients).length >= 4) continue;
    if (state && who.page && !state.page) state.page = who.page;
    if (state) clients[key] = entry.clock;
    else delete clients[key];
    out.push({ clientId: entry.clientId, clock: entry.clock, state });
  }
  return { out, clients };
}

/** The "they left" entries for every client a closing socket spoke for. */
export function goneEntries(clients: Record<string, number>): AwarenessEntry[] {
  return Object.entries(clients).map(([clientId, clock]) => ({
    clientId: Number(clientId),
    clock: clock + 1,
    state: null,
  }));
}
