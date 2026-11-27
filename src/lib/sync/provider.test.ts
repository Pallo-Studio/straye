// @vitest-environment happy-dom
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as sync from "y-protocols/sync";
import * as Y from "yjs";
import { MESSAGE_SYNC } from "./presence-wire";
import {
  AUTH_RETRY_MS,
  DEAD_AFTER_MS,
  LOCAL_WAIT_MS,
  PASS_TIMEOUT_MS,
  PING_MS,
  RoomProvider,
  SEND_EVERY_MS,
} from "./provider";

class FakeSocket {
  static all: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  binaryType = "";
  sent: (Uint8Array | string)[] = [];
  onopen: (() => void) | null = null;
  onclose: ((event?: { code?: number }) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: Uint8Array | string) {
    this.sent.push(data);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  close(code?: number) {
    this.readyState = 3;
    this.onclose?.(code === undefined ? undefined : { code });
  }
  receive(data: Uint8Array | string) {
    this.onmessage?.({ data: typeof data === "string" ? data : data.slice().buffer });
  }
  /** The room's half of a handshake: its state vector, then its state (an empty room's). */
  handshake(room = new Y.Doc()) {
    const step1 = encoding.createEncoder();
    encoding.writeVarUint(step1, MESSAGE_SYNC);
    sync.writeSyncStep1(step1, room);
    this.receive(encoding.toUint8Array(step1));
    const step2 = encoding.createEncoder();
    encoding.writeVarUint(step2, MESSAGE_SYNC);
    sync.writeSyncStep2(step2, room);
    this.receive(encoding.toUint8Array(step2));
  }
  /** The doc updates this socket carried (sync step 2 and update messages), in order. */
  updates(): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (const data of this.sent) {
      if (typeof data === "string") continue;
      const decoder = decoding.createDecoder(data);
      if (decoding.readVarUint(decoder) !== MESSAGE_SYNC) continue;
      const step = decoding.readVarUint(decoder);
      if (step === sync.messageYjsUpdate || step === sync.messageYjsSyncStep2)
        out.push(decoding.readVarUint8Array(decoder));
    }
    return out;
  }
}

let visibility = "visible";
beforeEach(() => {
  FakeSocket.all = [];
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function provider(doc = new Y.Doc(), extra: Partial<ConstructorParameters<typeof RoomProvider>[1]> = {}) {
  return new RoomProvider(doc, {
    url: (token) => `ws://room?token=${token}`,
    pass: async () => ({ token: "t", expiresAt: Date.now() + 600_000 }),
    ...extra,
  });
}

/** A provider whose socket is open and synced with an empty room. */
async function live(doc = new Y.Doc()) {
  const room = provider(doc);
  await vi.advanceTimersByTimeAsync(0);
  const socket = FakeSocket.all[0] as FakeSocket;
  socket.open();
  socket.handshake();
  socket.sent = [];
  return { room, socket, doc };
}

describe("RoomProvider reconnecting", () => {
  it("opens one socket however many reasons to connect arrive at once", async () => {
    const room = provider();
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.all).toHaveLength(1);
    room.destroy();
  });

  it("backs off from a room that accepts and then drops every socket", async () => {
    const room = provider();
    await vi.advanceTimersByTimeAsync(0);
    // Open then drop at once, six times: each retry waits longer than the last, instead of every half second.
    for (let round = 0; round < 6; round++) {
      FakeSocket.all.at(-1)?.open();
      FakeSocket.all.at(-1)?.close();
      const before = FakeSocket.all.length;
      await vi.advanceTimersByTimeAsync(600);
      if (round >= 2) expect(FakeSocket.all.length).toBe(before);
      await vi.advanceTimersByTimeAsync(40_000);
    }
    room.destroy();
  });

  it("reconnects at once when the tab comes back, not after the backoff", async () => {
    const room = provider();
    await vi.advanceTimersByTimeAsync(0);
    FakeSocket.all[0]?.open();
    FakeSocket.all[0]?.handshake();
    expect(room.status).toBe("connected");
    // Several drops while hidden push the backoff up.
    visibility = "hidden";
    for (let drop = 0; drop < 5; drop++) {
      FakeSocket.all.at(-1)?.close();
      await vi.advanceTimersByTimeAsync(30_000);
    }
    FakeSocket.all.at(-1)?.close();
    const before = FakeSocket.all.length;
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.all.length).toBe(before + 1);
    FakeSocket.all.at(-1)?.open();
    FakeSocket.all.at(-1)?.handshake();
    expect(room.status).toBe("connected");
    room.destroy();
  });

  it("asks again when a pass never comes, instead of waiting forever", async () => {
    let asked = 0;
    const room = provider(new Y.Doc(), {
      pass: () => {
        asked++;
        return asked === 1 ? new Promise(() => {}) : Promise.resolve({ token: "t", expiresAt: Date.now() + 600_000 });
      },
    });
    await vi.advanceTimersByTimeAsync(PASS_TIMEOUT_MS - 1);
    expect(FakeSocket.all).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(asked).toBe(2);
    expect(FakeSocket.all).toHaveLength(1);
    room.destroy();
  });

  it("asks again, slowly, when refused as signed out, and only gives up after the last wait", async () => {
    let asked = 0;
    const room = provider(new Y.Doc(), {
      pass: async () => {
        asked++;
        throw new Error('Uncaught ConvexError: {"code":"forbidden","message":"Sign in to Straye to continue."}');
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(room.refused).toBeNull();
    for (const wait of AUTH_RETRY_MS) await vi.advanceTimersByTimeAsync(wait * 1.3);
    expect(asked).toBe(AUTH_RETRY_MS.length + 1);
    expect(room.refused).toMatch(/Sign in/);
    room.destroy();
  });

  it("gives up at once on a file that is gone", async () => {
    const room = provider(new Y.Doc(), {
      pass: async () => {
        throw new Error('Uncaught ConvexError: {"code":"invalid","message":"That file no longer exists."}');
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(room.refused).toMatch(/no longer exists/);
    room.destroy();
  });
});

describe("RoomProvider sending local edits", () => {
  it("sends the first edit at once and merges the ones that follow into one message, in order", async () => {
    const { room, socket, doc } = await live();
    const map = doc.getMap("nodes");
    map.set("x", 0);
    expect(socket.updates()).toHaveLength(1);
    // A drag: many writes inside one window.
    for (let step = 1; step <= 20; step++) map.set("x", step);
    expect(socket.updates()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SEND_EVERY_MS);
    expect(socket.updates()).toHaveLength(2);
    // The room, applying what arrived, ends where this browser did.
    const remote = new Y.Doc();
    for (const update of socket.updates()) Y.applyUpdate(remote, update);
    expect(remote.getMap("nodes").get("x")).toBe(20);
    room.destroy();
  });

  it("sends what is buffered when the provider closes, and when the tab hides", async () => {
    const { room, socket, doc } = await live();
    const map = doc.getMap("nodes");
    map.set("a", 1);
    map.set("b", 2);
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(socket.updates()).toHaveLength(2);
    map.set("c", 3);
    await vi.advanceTimersByTimeAsync(SEND_EVERY_MS);
    map.set("d", 4);
    room.destroy();
    const remote = new Y.Doc();
    for (const update of socket.updates()) Y.applyUpdate(remote, update);
    expect(remote.getMap("nodes").toJSON()).toEqual({ a: 1, b: 2, c: 3, d: 4 });
    visibility = "visible";
  });

  it("says connected only once the room's state arrived, and counts edits made meanwhile as unsent until then", async () => {
    const doc = new Y.Doc();
    const room = provider(doc);
    await vi.advanceTimersByTimeAsync(0);
    const socket = FakeSocket.all[0] as FakeSocket;
    doc.getMap("nodes").set("offline", 1);
    expect(room.unsent).toBe(true);
    socket.open();
    expect(room.status).toBe("connecting");
    socket.handshake();
    expect(room.status).toBe("connected");
    expect(room.unsent).toBe(false);
    // The offline edit went up in the answer to the room's step 1.
    const remote = new Y.Doc();
    for (const update of socket.updates()) Y.applyUpdate(remote, update);
    expect(remote.getMap("nodes").get("offline")).toBe(1);
    room.destroy();
  });

  it("warns before the page unloads only while edits are unsent", async () => {
    const { room, socket, doc } = await live();
    const quiet = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(quiet);
    expect(quiet.defaultPrevented).toBe(false);
    socket.close();
    doc.getMap("nodes").set("late", 1);
    const warned = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(warned);
    expect(warned.defaultPrevented).toBe(true);
    room.destroy();
  });

  it("waits for the local copy before the first connection, but not for long", async () => {
    let loaded: () => void = () => {};
    const quick = provider(new Y.Doc(), { local: new Promise<void>((resolve) => (loaded = resolve)) });
    await vi.advanceTimersByTimeAsync(500);
    expect(FakeSocket.all).toHaveLength(0);
    loaded();
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeSocket.all).toHaveLength(1);
    quick.destroy();
    const slow = provider(new Y.Doc(), { local: new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(LOCAL_WAIT_MS + 10);
    expect(FakeSocket.all).toHaveLength(2);
    slow.destroy();
  });
});

describe("RoomProvider noticing a dead socket", () => {
  it("keeps a socket the room answers, and drops one that stops answering", async () => {
    const { room, socket } = await live();
    // The room answers each ping.
    for (let tick = 0; tick < 4; tick++) {
      await vi.advanceTimersByTimeAsync(PING_MS);
      expect(socket.sent.at(-1)).toBe("ping");
      socket.receive("pong");
    }
    expect(room.status).toBe("connected");
    // Then silence: dropped once a ping has gone unanswered for DEAD_AFTER_MS, and a new socket follows.
    await vi.advanceTimersByTimeAsync(PING_MS + DEAD_AFTER_MS);
    expect(socket.readyState).toBe(3);
    expect(room.status).not.toBe("connected");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeSocket.all).toHaveLength(2);
    room.destroy();
  });

  it("waits out a first sync slower than the dead timeout instead of dropping it", async () => {
    const room = provider();
    await vi.advanceTimersByTimeAsync(0);
    const socket = FakeSocket.all[0] as FakeSocket;
    socket.open();
    // A big file's step 2 still downloading: nothing arrives, its pongs queued behind it.
    await vi.advanceTimersByTimeAsync(PING_MS * 2 + DEAD_AFTER_MS * 2);
    expect(socket.readyState).toBe(1);
    expect(FakeSocket.all).toHaveLength(1);
    socket.handshake();
    expect(room.status).toBe("connected");
    room.destroy();
  });
});

describe("RoomProvider while a sign-in retry is waiting", () => {
  it("doesn't spend the retries early when the tab comes back online", async () => {
    let calls = 0;
    const room = provider(new Y.Doc(), {
      pass: async () => {
        calls++;
        throw new Error("Sign in to open this file.");
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    // The wait carries up to 25% jitter either way (scheduleReconnect): early, it hasn't asked; past the longest, it has.
    await vi.advanceTimersByTimeAsync((AUTH_RETRY_MS[0] as number) * 0.75 - 10);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync((AUTH_RETRY_MS[0] as number) * 0.5 + 20);
    expect(calls).toBe(2);
    room.destroy();
  });
});
