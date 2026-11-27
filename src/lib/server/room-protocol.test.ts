import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { describe, expect, it } from "vitest";
import * as sync from "y-protocols/sync";
import * as Y from "yjs";
import { MESSAGE_SYNC } from "../sync/presence-wire";
import {
  answerSync,
  goneEntries,
  relayAwareness,
  storedSyncMessages,
  syncStep1Message,
  updateMessage,
} from "./room-protocol";

/** A client's sync message: the type byte, then whatever `write` puts. Read back as the room reads it. */
function clientMessage(write: (encoder: encoding.Encoder) => void): decoding.Decoder {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  write(encoder);
  const decoder = decoding.createDecoder(encoding.toUint8Array(encoder));
  expect(decoding.readVarUint(decoder)).toBe(MESSAGE_SYNC);
  return decoder;
}

/** Applies a room's message to a client doc, as the browser's provider does. */
function receive(client: Y.Doc, message: Uint8Array) {
  const decoder = decoding.createDecoder(message);
  expect(decoding.readVarUint(decoder)).toBe(MESSAGE_SYNC);
  sync.readSyncMessage(decoder, encoding.createEncoder(), client, "room");
}

function docWith(text: string): Y.Doc {
  const doc = new Y.Doc();
  doc.getMap("nodes").set("a", text);
  return doc;
}

describe("the sync protocol", () => {
  it("opens with the room's state vector and frames updates as y-websocket does", () => {
    const room = docWith("hello");
    const client = new Y.Doc();
    const hello = decoding.createDecoder(syncStep1Message(room));
    expect(decoding.readVarUint(hello)).toBe(MESSAGE_SYNC);
    expect(decoding.readVarUint(hello)).toBe(sync.messageYjsSyncStep1);
    expect(Y.decodeStateVector(decoding.readVarUint8Array(hello)).size).toBe(1);
    receive(client, updateMessage(Y.encodeStateAsUpdate(room)));
    expect(client.getMap("nodes").get("a")).toBe("hello");
  });

  it("answers a client with nothing from storage in one step 2 holding every edit, and an empty room with an empty one", () => {
    const first = docWith("one");
    const second = new Y.Doc();
    Y.applyUpdate(second, Y.encodeStateAsUpdate(first));
    second.getMap("nodes").set("b", "two");
    const stored = [Y.encodeStateAsUpdate(first), Y.encodeStateAsUpdate(second, Y.encodeStateVector(first))];
    const messages = storedSyncMessages(stored);
    // One message: a browser counts itself synced on step 2, so it must already hold the latest edits.
    expect(messages).toHaveLength(1);
    const head = decoding.createDecoder(messages[0] as Uint8Array);
    decoding.readVarUint(head);
    expect(decoding.readVarUint(head)).toBe(sync.messageYjsSyncStep2);
    const client = new Y.Doc();
    for (const message of messages) receive(client, message);
    expect(client.getMap("nodes").toJSON()).toEqual({ a: "one", b: "two" });
    expect(storedSyncMessages([])).toHaveLength(1);
    receive(new Y.Doc(), storedSyncMessages([])[0] as Uint8Array);
  });

  it("sends stored rows to a client with nothing, and a diff to one that has some, without loading the doc", () => {
    const room = docWith("hello");
    let loads = 0;
    const doc = () => {
      loads++;
      return room;
    };
    const empty = clientMessage((encoder) => sync.writeSyncStep1(encoder, new Y.Doc()));
    expect(answerSync(empty, { doc, canEdit: true, hasStored: () => true, origin: "socket" })).toEqual({
      kind: "stored",
    });
    expect(loads).toBe(0);
    // With no snapshot stored, even an empty client gets a diff from the doc.
    const again = clientMessage((encoder) => sync.writeSyncStep1(encoder, new Y.Doc()));
    const answer = answerSync(again, { doc, canEdit: true, hasStored: () => false, origin: "socket" });
    expect(answer.kind).toBe("reply");
    const client = new Y.Doc();
    receive(client, (answer as { message: Uint8Array }).message);
    expect(client.getMap("nodes").get("a")).toBe("hello");
  });

  it("applies an editor's update in the socket's origin, and drops a viewer's, telling them when it changed something", () => {
    const room = docWith("hello");
    const origins: unknown[] = [];
    room.on("update", (_update: Uint8Array, origin: unknown) => origins.push(origin));
    const edit = () => {
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(room));
      const before = Y.encodeStateVector(client);
      client.getMap("nodes").set("a", "changed");
      return Y.encodeStateAsUpdate(client, before);
    };
    const update = edit();
    const editor = answerSync(
      clientMessage((encoder) => sync.writeUpdate(encoder, update)),
      { doc: () => room, canEdit: true, hasStored: () => true, origin: "socket-1" },
    );
    expect(editor).toEqual({ kind: "reply", message: null });
    expect(room.getMap("nodes").get("a")).toBe("changed");
    expect(origins).toEqual(["socket-1"]);

    const refused = answerSync(
      clientMessage((encoder) => sync.writeUpdate(encoder, edit())),
      { doc: () => room, canEdit: false, hasStored: () => true, origin: "socket-2" },
    );
    expect(refused.kind).toBe("refused");
    expect(room.getMap("nodes").get("a")).toBe("changed");
    // A viewer's update the room already has changes nothing, so nothing is said.
    const known = answerSync(
      clientMessage((encoder) => sync.writeUpdate(encoder, update)),
      { doc: () => room, canEdit: false, hasStored: () => true, origin: "socket-2" },
    );
    expect(known).toEqual({ kind: "reply", message: null });
    expect(origins).toEqual(["socket-1"]);
  });
});

describe("relayed presence", () => {
  const who = { userId: "user1", name: "Soren", clients: {} as Record<string, number> };

  it("takes who someone is from their pass, never from their browser", () => {
    const { out, clients } = relayAwareness(
      [{ clientId: 7, clock: 3, state: { user: { id: "someone-else", name: "Admin", color: "#6d5bd0" } } }],
      who,
    );
    expect(out[0]?.state).toMatchObject({ user: { id: "user1", name: "Soren", kind: "person" } });
    const state = out[0]?.state as { user: { color: string } };
    expect(state.user.color).not.toBe("#6d5bd0");
    expect(clients).toEqual({ "7": 3 });
  });

  it("speaks for at most four clients per socket, and forgets one that left", () => {
    const entries = [1, 2, 3, 4, 5].map((clientId) => ({ clientId, clock: 1, state: { cursor: { x: 1, y: 2 } } }));
    const { clients } = relayAwareness(entries, who);
    expect(Object.keys(clients)).toEqual(["1", "2", "3", "4"]);
    const left = relayAwareness([{ clientId: 2, clock: 2, state: null }], { ...who, clients });
    expect(left.clients).toEqual({ "1": 1, "3": 1, "4": 1 });
    expect(left.out).toEqual([{ clientId: 2, clock: 2, state: null }]);
  });

  it("tags a shell socket's presence with its page unless the browser named one", () => {
    const tagged = relayAwareness([{ clientId: 1, clock: 1, state: { cursor: null } }], { ...who, page: "p1" });
    expect(tagged.out[0]?.state).toMatchObject({ page: "p1" });
    const named = relayAwareness([{ clientId: 1, clock: 1, state: { page: "p2" } }], { ...who, page: "p1" });
    expect(named.out[0]?.state).toMatchObject({ page: "p2" });
    const plain = relayAwareness([{ clientId: 1, clock: 1, state: {} }], who);
    expect(plain.out[0]?.state).not.toHaveProperty("page");
  });

  it("says every client of a closing socket left, one clock later", () => {
    expect(goneEntries({ "1": 4, "9": 0 })).toEqual([
      { clientId: 1, clock: 5, state: null },
      { clientId: 9, clock: 1, state: null },
    ]);
  });
});
