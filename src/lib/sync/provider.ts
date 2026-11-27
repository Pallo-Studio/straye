import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as sync from "y-protocols/sync";
import * as Y from "yjs";
import { authMessage, MESSAGE_AWARENESS, MESSAGE_QUERY_AWARENESS, MESSAGE_SYNC } from "./presence-wire";
import { MESSAGE_REFUSED } from "./refusal";

// The browser end of a sync room (a file's shell, or one of its pages): keeps a Yjs doc in sync over a WebSocket, fetching a fresh room token before every
// connection and reconnecting with backoff when the network or the room drops. Offline edits stay in the doc (and
// in IndexedDB) and go up in the sync handshake on the next connection. Presence (y-protocols awareness) rides the
// same socket: this browser's state goes up whenever it changes, everyone else's comes down. An open socket renews
// its pass before it runs out, and at once when asked (the person's role changed): the room takes the role from
// the latest pass and closes a socket whose pass expired.
//
// Local edits go up throttled (SEND_EVERY_MS): the first at once, the ones that follow within the window merged into
// one message. A drag writes the doc on every pointer move, and one socket message per write made the room store,
// broadcast and book-keep each of them; merged, a drag costs the room a few dozen messages a second at most. Anything
// still buffered goes at once when the page hides or the provider closes, and a socket that closes with edits in the
// buffer loses nothing: they are in the doc, and the next handshake sends whatever the room lacks.
//
// "connected" means synced, not merely open: the room's sync step 2 has arrived on this socket, and this browser has
// answered the room's step 1 with whatever the room lacks. Until then the socket counts as connecting, so nothing says
// the file is live (or that offline edits went up) before the handshake that sends them is done.
//
// A socket can die without closing: a laptop that slept, a network that dropped without a close frame. The room
// answers every "ping" with "pong" (sync-room.ts), without waking; a socket that hears nothing for DEAD_AFTER_MS
// after a ping is dropped and reconnected, instead of looking open while edits pile up unsent.

export type SyncStatus = "connecting" | "connected" | "offline";

/** `expiresAt` (ms since the epoch) is when the room stops trusting the pass; the socket renews it before then. */
export type RoomPass = { token: string; expiresAt?: number };

/** How long before a pass runs out the open socket asks for the next one. */
const RENEW_BEFORE_MS = 90_000;
/** How often an open socket says it is still here, for the room to tell it from a sleeping one (liveness.ts SILENT_MS). */
export const PING_MS = 15_000;
/** A socket that has heard nothing this long after a ping is dead, though it never closed. */
export const DEAD_AFTER_MS = 2 * PING_MS;
/** How long a socket has to stay open before reconnecting starts again from the shortest wait. */
const STABLE_MS = 10_000;
/** Local edits go up at most this often; the ones made in between are merged into the next message. */
export const SEND_EVERY_MS = 40;
/** A buffer this big goes at once rather than waiting out the window. */
const SEND_NOW_BYTES = 64_000;
/** How long a pass may take before the attempt counts as failed and is retried. */
export const PASS_TIMEOUT_MS = 10_000;
/** How long the first connection waits for the local copy (IndexedDB) to load, so its state isn't sent twice. */
export const LOCAL_WAIT_MS = 1_500;
/**
 * Waits before asking again for a pass refused as signed out. A session that is refreshing its token (a laptop
 * waking up) is refused the same way for a moment, so it is asked again, on a long backoff; after the last wait the
 * refusal stands (someone removed from the workspace is refused this way too).
 */
export const AUTH_RETRY_MS = [10_000, 30_000, 60_000];

type Listener = () => void;

/** Refusals that won't fix themselves: the person may not open the file, or it is gone. */
const FINAL = /not_allowed|no longer exists|isn't shared/i;
/** Refusals for a session that may only be refreshing its sign-in. */
const SIGNED_OUT = /forbidden|Sign in/i;

class PassTimeout extends Error {}

export class RoomProvider {
  status: SyncStatus = "connecting";
  /** True once the room's state has arrived at least once on this page load. */
  synced = false;
  /** Set when the room refused the pass (removed from the team, file deleted). Reconnecting stops. */
  refused: string | null = null;
  /**
   * True while edits made here may not have reached the room: made while the socket wasn't synced, or still in the
   * send buffer. Cleared once a later handshake has sent them.
   */
  unsent = false;

  private socket: WebSocket | null = null;
  private attempt = 0;
  private authFailures = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private renewTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  /** Local updates waiting for the send window to close, oldest first. */
  private outbox: Uint8Array[] = [];
  private outboxBytes = 0;
  private expiresAt: number | null = null;
  private destroyed = false;
  private connecting = false;
  /** The next pass must be a fresh one: the last was refused as signed out. */
  private freshPass = false;
  /** When the oldest ping still unanswered went out; null once the room said anything since. */
  private awaitingSince: number | null = null;
  /**
   * This socket has had the room's step 2. Until then a "pong" can sit behind a big first sync on the same stream,
   * so silence is not taken for a dead socket: a large file whose first sync takes longer than DEAD_AFTER_MS to
   * download would otherwise be dropped and fetched again forever.
   */
  private socketSynced = false;
  /** This socket has answered the room's step 1, so everything the room lacked has been sent on it. */
  private answeredRoom = false;
  private listeners = new Set<Listener>();

  constructor(
    private readonly doc: Y.Doc,
    private readonly options: {
      url: (token: string) => string;
      /** A room pass; `fresh` skips any cached one, for renewing. */
      pass: (fresh?: boolean) => Promise<RoomPass>;
      /** The room dropped a change from this browser: the local copy holds edits the file never got. */
      onRefusedWrite?: (reason: string) => void;
      awareness?: awarenessProtocol.Awareness;
      /**
       * Resolves once the local copy (IndexedDB) has loaded into the doc. The first connection waits for it, at most
       * LOCAL_WAIT_MS: a socket open before it loads sends the handshake, then the loaded copy again as an update.
       */
      local?: Promise<unknown>;
    },
  ) {
    doc.on("update", this.onLocalUpdate);
    options.awareness?.on("update", this.onAwarenessUpdate);
    window.addEventListener("online", this.onOnline);
    window.addEventListener("offline", this.onOffline);
    window.addEventListener("pagehide", this.onPageHide);
    window.addEventListener("beforeunload", this.onBeforeUnload);
    document.addEventListener("visibilitychange", this.onVisible);
    if (options.local) void this.start(options.local);
    else void this.connect();
  }

  private async start(local: Promise<unknown>) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      local.catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, LOCAL_WAIT_MS);
      }),
    ]);
    if (timer) clearTimeout(timer);
    await this.connect();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }

  private setStatus(status: SyncStatus) {
    if (this.status === status) return;
    this.status = status;
    this.emit();
  }

  private setUnsent(unsent: boolean) {
    if (this.unsent === unsent) return;
    this.unsent = unsent;
    this.emit();
  }

  /** A pass, or a rejection once it has taken PASS_TIMEOUT_MS: a stalled request mustn't stall reconnecting. */
  private passWithTimeout(): Promise<RoomPass> {
    const asked = this.freshPass ? this.options.pass(true) : this.options.pass();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new PassTimeout("The room pass took too long.")), PASS_TIMEOUT_MS);
    });
    return Promise.race([asked, timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  private async connect() {
    // One attempt at a time: the online event, a tab coming back and the backoff timer can all ask at once.
    if (this.destroyed || this.socket || this.connecting || this.refused) return;
    this.connecting = true;
    this.setStatus("connecting");
    let pass: RoomPass;
    try {
      pass = await this.passWithTimeout();
    } catch (error) {
      this.connecting = false;
      if (this.destroyed) return;
      const message = error instanceof Error ? error.message : String(error);
      // Membership and file errors won't fix themselves; network errors will.
      if (FINAL.test(message)) {
        this.refused = message;
        this.setStatus("offline");
        return;
      }
      // Signed out, or only between tokens: asked again a few times, slowly, before it counts as final.
      if (SIGNED_OUT.test(message)) {
        const wait = AUTH_RETRY_MS[this.authFailures];
        this.authFailures++;
        if (wait === undefined) {
          this.refused = message;
          this.setStatus("offline");
          return;
        }
        this.freshPass = true;
        this.setStatus("offline");
        this.scheduleReconnect(wait);
        return;
      }
      this.setStatus("offline");
      this.scheduleReconnect();
      return;
    }
    this.connecting = false;
    if (this.destroyed) return;
    this.authFailures = 0;
    this.freshPass = false;
    this.expiresAt = pass.expiresAt ?? null;

    const socket = new WebSocket(this.options.url(pass.token));
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.answeredRoom = false;

    socket.onopen = () => {
      // The backoff only starts over once the socket has stayed up: a room that accepts and then drops every socket
      // (one resetting under a too-big file) would otherwise be asked again every half second, and each connection
      // costs it seconds of loading the doc.
      this.clearStable();
      this.stableTimer = setTimeout(() => {
        this.attempt = 0;
      }, STABLE_MS);
      const hello = encoding.createEncoder();
      encoding.writeVarUint(hello, MESSAGE_SYNC);
      sync.writeSyncStep1(hello, this.doc);
      socket.send(encoding.toUint8Array(hello));
      this.sendAwareness();
      this.scheduleRenew();
      this.clearPing();
      this.awaitingSince = null;
      this.socketSynced = false;
      this.pingTimer = setInterval(() => this.ping(socket), PING_MS);
    };
    socket.onmessage = (event) => {
      // Any word from the room, its "pong" included, says the socket is alive.
      this.awaitingSince = null;
      if (!(event.data instanceof ArrayBuffer)) return;
      const decoder = decoding.createDecoder(new Uint8Array(event.data));
      const type = decoding.readVarUint(decoder);
      if (type === MESSAGE_AWARENESS) {
        const awareness = this.options.awareness;
        if (awareness) awarenessProtocol.applyAwarenessUpdate(awareness, decoding.readVarUint8Array(decoder), this);
        return;
      }
      if (type === MESSAGE_QUERY_AWARENESS) {
        this.sendAwareness();
        return;
      }
      if (type === MESSAGE_REFUSED) {
        this.options.onRefusedWrite?.(decoding.readVarString(decoder));
        return;
      }
      if (type !== MESSAGE_SYNC) return;
      // Buffered edits go first, so the room hears this browser's changes in the order they were made.
      this.flush();
      const reply = encoding.createEncoder();
      encoding.writeVarUint(reply, MESSAGE_SYNC);
      const step = sync.readSyncMessage(decoder, reply, this.doc, this);
      if (encoding.length(reply) > 1) socket.send(encoding.toUint8Array(reply));
      if (step === sync.messageYjsSyncStep1) this.answeredRoom = true;
      if (step === sync.messageYjsSyncStep2 && this.socket === socket) {
        this.socketSynced = true;
        if (!this.synced) {
          this.synced = true;
          this.emit();
        }
        // The room's step 1 always comes first (sync-room.ts acceptSocket), so by its step 2 this browser has sent
        // everything the room lacked.
        if (this.answeredRoom) this.setUnsent(false);
        this.setStatus("connected");
      }
    };
    socket.onclose = () => this.closed(socket);
    socket.onerror = () => {
      // onclose follows and reconnects.
    };
  }

  /** Pings the room, and drops a socket that has heard nothing since a ping DEAD_AFTER_MS ago. */
  private ping(socket: WebSocket) {
    if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
    const now = Date.now();
    if (this.socketSynced && this.awaitingSince !== null && now - this.awaitingSince >= DEAD_AFTER_MS) {
      this.dropDead(socket);
      return;
    }
    this.awaitingSince ??= now;
    socket.send("ping");
  }

  /**
   * A socket that stopped answering: closed here, and handled as closed now. A dead connection's own close event can
   * take a minute or more to come (the close handshake has nobody to answer it), so it isn't waited for.
   */
  private dropDead(socket: WebSocket) {
    socket.onclose = null;
    socket.onmessage = null;
    socket.onerror = null;
    try {
      socket.close(4408, "No answer from the room.");
    } catch {
      // Already closing.
    }
    this.closed(socket);
  }

  private closed(socket: WebSocket) {
    if (this.socket !== socket) return;
    this.socket = null;
    // Buffered edits are in the doc: the next handshake sends what the room lacks.
    if (this.outbox.length) this.setUnsent(true);
    this.clearOutbox();
    this.clearStable();
    this.clearRenew();
    this.clearPing();
    this.awaitingSince = null;
    this.forgetPeers();
    this.setStatus("offline");
    this.scheduleReconnect();
  }

  /** Everyone else's presence goes when the socket does: it would only go stale while we can't hear them. */
  private forgetPeers() {
    const awareness = this.options.awareness;
    if (!awareness) return;
    const others = Array.from(awareness.getStates().keys()).filter((id) => id !== awareness.clientID);
    if (others.length) awarenessProtocol.removeAwarenessStates(awareness, others, this);
  }

  private sendAwareness(clients?: number[]) {
    const awareness = this.options.awareness;
    const socket = this.socket;
    if (!awareness || !socket || socket.readyState !== WebSocket.OPEN) return;
    const ids = clients ?? [awareness.clientID];
    if (!clients && awareness.getLocalState() === null) return;
    const message = encoding.createEncoder();
    encoding.writeVarUint(message, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(message, awarenessProtocol.encodeAwarenessUpdate(awareness, ids));
    socket.send(encoding.toUint8Array(message));
  }

  private onAwarenessUpdate = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin === this) return;
    // Only this browser's own state goes up; the room fans it out.
    const mine = [...added, ...updated, ...removed].filter((id) => id === this.options.awareness?.clientID);
    if (mine.length) this.sendAwareness(mine);
  };

  private clearRenew() {
    if (this.renewTimer) clearTimeout(this.renewTimer);
    this.renewTimer = null;
  }

  private clearStable() {
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.stableTimer = null;
  }

  private clearPing() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private clearOutbox() {
    if (this.sendTimer) clearTimeout(this.sendTimer);
    this.sendTimer = null;
    this.outbox = [];
    this.outboxBytes = 0;
  }

  private scheduleRenew(delay?: number) {
    this.clearRenew();
    if (this.destroyed || this.expiresAt === null) return;
    const wait = delay ?? Math.max(5_000, this.expiresAt - Date.now() - RENEW_BEFORE_MS);
    this.renewTimer = setTimeout(() => {
      this.renewTimer = null;
      void this.renew();
    }, wait);
  }

  /**
   * Sends the open socket a fresh pass: on a timer before the current one runs out, and at once when the person's
   * role may have changed. A closed socket needs nothing: it fetches a pass when it reconnects.
   */
  async renew() {
    if (this.destroyed || !this.socket) return;
    let pass: RoomPass;
    try {
      pass = await this.options.pass(true);
    } catch {
      // Try again shortly. If the pass runs out first, the room closes the socket and connect() says why.
      this.scheduleRenew(30_000);
      return;
    }
    const socket = this.socket;
    if (this.destroyed || !socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(authMessage(pass.token));
    this.expiresAt = pass.expiresAt ?? null;
    this.scheduleRenew();
  }

  private scheduleReconnect(wait?: number) {
    if (this.destroyed || this.timer || this.refused) return;
    const delay = (wait ?? Math.min(30_000, 500 * 2 ** this.attempt)) * (0.75 + Math.random() * 0.5);
    if (wait === undefined) this.attempt++;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.connect();
    }, delay);
  }

  private onOnline = () => {
    // Waiting out a sign-in retry: the wait is the point (a token refreshing after sleep), and each early try would
    // use up one of the few retries before the file counts as refused.
    if (this.authFailures > 0 && this.timer) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.attempt = 0;
    void this.connect();
  };

  /**
   * A tab coming back to the front: a socket dropped while it slept (the room closes silent ones, a frozen tab misses
   * its pings) reconnects now instead of waiting out the backoff, so the file is live again before anyone notices.
   * A tab going to the back sends what it has buffered first: a hidden tab's timers can be held back for a minute.
   */
  private onVisible = () => {
    if (document.visibilityState !== "visible") {
      this.flush();
      return;
    }
    if (this.socket || this.refused) return;
    this.onOnline();
  };

  /** The browser knows the network went: say so at once rather than when the socket times out. */
  private onOffline = () => {
    this.socket?.close();
  };

  private onPageHide = () => {
    this.flush();
    const awareness = this.options.awareness;
    if (awareness) awarenessProtocol.removeAwarenessStates(awareness, [awareness.clientID], "leave");
  };

  /** Leaving the page with edits the room may not have: the browser asks first. They stay in IndexedDB either way. */
  private onBeforeUnload = (event: BeforeUnloadEvent) => {
    this.flush();
    if (!this.unsent) return;
    event.preventDefault();
    // Older browsers show the prompt only for a returnValue.
    event.returnValue = "";
  };

  private onLocalUpdate = (update: Uint8Array, origin: unknown, _doc: Y.Doc, transaction?: Y.Transaction) => {
    if (origin === this) return;
    const socket = this.socket;
    const live = !!socket && socket.readyState === WebSocket.OPEN && this.status === "connected";
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      // Edits made here (not the local copy loading, nor a page's state over HTTP) wait for the next handshake.
      if (transaction?.local !== false) this.setUnsent(true);
      return;
    }
    if (!live && transaction?.local !== false) this.setUnsent(true);
    this.outbox.push(update);
    this.outboxBytes += update.byteLength;
    // The first edit after a quiet spell goes at once; the window then gathers the ones that follow it.
    if (!this.sendTimer || this.outboxBytes >= SEND_NOW_BYTES) {
      this.flush();
      this.openWindow();
    }
  };

  /** Starts a send window: edits made before it closes go up together when it does. */
  private openWindow() {
    if (this.sendTimer) return;
    this.sendTimer = setTimeout(() => {
      this.sendTimer = null;
      if (!this.outbox.length) return;
      this.flush();
      this.openWindow();
    }, SEND_EVERY_MS);
  }

  /** Sends every buffered local update now, merged into one message. */
  flush() {
    if (!this.outbox.length) return;
    const socket = this.socket;
    const updates = this.outbox;
    this.outbox = [];
    this.outboxBytes = 0;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      this.setUnsent(true);
      return;
    }
    const update = updates.length === 1 ? (updates[0] as Uint8Array) : Y.mergeUpdates(updates);
    const message = encoding.createEncoder();
    encoding.writeVarUint(message, MESSAGE_SYNC);
    sync.writeUpdate(message, update);
    socket.send(encoding.toUint8Array(message));
  }

  destroy() {
    // Whatever is buffered goes before the socket does.
    this.flush();
    this.destroyed = true;
    if (this.timer) clearTimeout(this.timer);
    this.clearRenew();
    this.clearPing();
    this.clearStable();
    this.clearOutbox();
    // Leave visibly: the others see this cursor go now, not when it times out.
    this.onPageHide();
    this.doc.off("update", this.onLocalUpdate);
    this.options.awareness?.off("update", this.onAwarenessUpdate);
    window.removeEventListener("online", this.onOnline);
    window.removeEventListener("offline", this.onOffline);
    window.removeEventListener("pagehide", this.onPageHide);
    window.removeEventListener("beforeunload", this.onBeforeUnload);
    document.removeEventListener("visibilitychange", this.onVisible);
    const socket = this.socket;
    this.socket = null;
    socket?.close(1000, "closed");
    this.listeners.clear();
  }
}
