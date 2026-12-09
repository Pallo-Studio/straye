import { createContext, useContext, useSyncExternalStore } from "react";
import type { Awareness } from "y-protocols/awareness";
import type { PresenceState, PresenceUser } from "~/lib/sync/presence-wire";
import { pageWork } from "./page-work";
import type { Camera, EditorStore } from "./store";

// Who else is in the file, and what this browser tells them. Reads the room's awareness (people and agents), and
// writes this person's page, selection, viewport and cursor back into it, throttled. Also owns follow mode: while
// following someone, their page and viewport drive this camera, until any pan, zoom, page switch or Esc.

export type Peer = { clientId: number; state: PresenceState };

/** One avatar per person or agent, however many tabs they have open. */
export type Participant = { user: PresenceUser; clientId: number; page?: string };

type Listener = () => void;

const SEND_EVERY_MS = 50;
const MIN_ZOOM = 0.005;
const MAX_ZOOM = 256;

export class Presence {
  peers: Peer[] = [];
  /**
   * Everyone else without their pointers and viewports: what they have selected and are working on. The same array
   * while only pointers and cameras move (replayed cursors change the peers every frame), so what draws from it,
   * which artboards stay live and the outlines of others' work, isn't worked out again each frame.
   */
  work: Peer[] = [];
  private workKey = "[]";
  participants: Participant[] = [];
  pageWork = new Map<string, string>();
  /** The awareness client being followed, if any. */
  following: number | null = null;

  private listeners = new Set<Listener>();
  private pending: Partial<Omit<PresenceState, "user">> = {};
  private sent: Omit<PresenceState, "user"> = {};
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSend = 0;
  private workDocTick = -1;
  private unsubscribeStore: (() => void) | null = null;
  /** The camera follow mode last set, so a camera change from anything else can end following. */
  private followCamera: Camera | null = null;
  private followPage: string | null = null;
  /** After following switches page, the editor settles its camera for a moment; that isn't the person panning. */
  private settleUntil = 0;

  constructor(
    readonly store: EditorStore,
    readonly awareness: Awareness,
    readonly me: PresenceUser,
  ) {}

  attach() {
    this.awareness.on("change", this.onAwareness);
    this.unsubscribeStore = this.store.subscribe(this.onStore);
    window.addEventListener("keydown", this.onKey, true);
    this.readPeers();
    this.onStore();
    this.flush();
  }

  detach() {
    this.awareness.off("change", this.onAwareness);
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    window.removeEventListener("keydown", this.onKey, true);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit() {
    for (const listener of this.listeners) listener();
  }

  // ---- Reading everyone else ----

  private onAwareness = () => {
    this.readPeers();
    this.applyFollow();
  };

  private readPeers() {
    const peers: Peer[] = [];
    for (const [clientId, state] of this.awareness.getStates()) {
      if (clientId === this.awareness.clientID) continue;
      const presence = state as PresenceState | null;
      if (!presence?.user?.id) continue;
      peers.push({ clientId, state: presence });
    }
    peers.sort((a, b) => a.clientId - b.clientId);
    this.peers = peers;
    const work = peers.map(({ clientId, state: { cursor: _cursor, viewport: _viewport, ...state } }) => ({
      clientId,
      state,
    }));
    const workKey = JSON.stringify(work);
    if (workKey !== this.workKey) {
      this.work = work;
      this.workKey = workKey;
    }

    // Newest tab wins for each person, and never yourself in another tab.
    const byUser = new Map<string, Participant>();
    for (const peer of peers) {
      if (peer.state.user.id === this.me.id) continue;
      byUser.set(peer.state.user.id, { user: peer.state.user, clientId: peer.clientId, page: peer.state.page });
    }
    const participants = Array.from(byUser.values()).sort(
      (a, b) =>
        (a.user.kind === "agent" ? 1 : 0) - (b.user.kind === "agent" ? 1 : 0) || a.user.name.localeCompare(b.user.name),
    );
    this.participants = sameParticipants(this.participants, participants) ? this.participants : participants;
    this.readPageWork();
    if (this.following !== null && !peers.some((peer) => peer.clientId === this.following)) this.following = null;
    this.emit();
  }

  // ---- Telling everyone else ----

  private onStore = () => {
    const view = this.store.view;
    if (this.workDocTick !== view.docTick) {
      this.readPageWork();
      this.emit();
    }
    if (this.following !== null) this.checkStillFollowing();
    const viewport = this.visibleWorld();
    this.update({ page: view.pageId, selection: view.selection, ...(viewport ? { viewport } : {}) });
  };

  private readPageWork() {
    this.workDocTick = this.store.view.docTick;
    // A paged file holds only the open page: an agent working on a layer it doesn't have is on the page it names.
    this.pageWork = pageWork(
      this.peers,
      (id, state) => this.store.node(id)?.pageId ?? (this.store.shell ? state.page : undefined),
    );
  }

  /** Where the pointer is on the canvas, in world coordinates; null when it leaves. */
  setCursor(point: { x: number; y: number } | null) {
    this.update({ cursor: point ? { x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 } : null });
  }

  private visibleWorld() {
    if (!this.store.viewport) return null;
    const { x, y, zoom } = this.store.view.camera;
    // Kept by the canvas as it resizes: reading clientWidth here, on every store change, forced a layout mid-frame.
    const { width, height } = this.store.viewportSize;
    if (!width || !height) return null;
    const round = (value: number) => Math.round(value * 10) / 10;
    return { x: round(-x / zoom), y: round(-y / zoom), width: round(width / zoom), height: round(height / zoom) };
  }

  private update(patch: Partial<Omit<PresenceState, "user">>) {
    let changed = false;
    for (const [key, value] of Object.entries(patch) as [keyof typeof patch, unknown][]) {
      const current = key in this.pending ? this.pending[key] : this.sent[key];
      if (JSON.stringify(current) !== JSON.stringify(value)) {
        (this.pending as Record<string, unknown>)[key] = value;
        changed = true;
      }
    }
    if (!changed || this.timer) return;
    const wait = Math.max(0, SEND_EVERY_MS - (Date.now() - this.lastSend));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, wait);
  }

  private flush() {
    this.sent = { ...this.sent, ...this.pending };
    this.pending = {};
    this.lastSend = Date.now();
    this.awareness.setLocalState({ user: this.me, ...this.sent } satisfies PresenceState);
  }

  // ---- Follow mode ----

  follow(clientId: number | null) {
    if (clientId === this.awareness.clientID) return;
    this.following = clientId;
    this.followCamera = null;
    this.followPage = null;
    this.emit();
    this.applyFollow();
  }

  private applyFollow() {
    if (this.following === null) return;
    const peer = this.peers.find((candidate) => candidate.clientId === this.following);
    if (!peer) return;
    const { page, viewport } = peer.state;
    if (page && page !== this.store.view.pageId && this.store.pages().some((candidate) => candidate.id === page)) {
      this.followPage = page;
      this.settleUntil = performance.now() + 400;
      this.store.setPage(page);
      // The editor restores the page's own camera a frame later; follow wins once it has.
      requestAnimationFrame(() => requestAnimationFrame(() => this.applyFollow()));
    }
    const element = this.store.viewport;
    if (!viewport || !element) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    if (!width || !height) return;
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min(width / viewport.width, height / viewport.height)));
    const camera = {
      zoom,
      x: width / 2 - (viewport.x + viewport.width / 2) * zoom,
      y: height / 2 - (viewport.y + viewport.height / 2) * zoom,
    };
    this.followCamera = camera;
    this.followPage = this.store.view.pageId;
    this.store.set({ camera });
  }

  /** Any camera or page change follow mode didn't make is the person taking over: stop following. */
  private checkStillFollowing() {
    const view = this.store.view;
    if (performance.now() < this.settleUntil) return;
    const pageMoved = this.followPage !== null && view.pageId !== this.followPage;
    const cameraMoved = this.followCamera !== null && view.camera !== this.followCamera;
    if (pageMoved || cameraMoved) this.follow(null);
  }

  private onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || this.following === null) return;
    event.preventDefault();
    event.stopPropagation();
    this.follow(null);
  };
}

function sameParticipants(a: Participant[], b: Participant[]) {
  return (
    a.length === b.length &&
    a.every((item, i) => {
      const other = b[i];
      return (
        other &&
        item.clientId === other.clientId &&
        item.page === other.page &&
        JSON.stringify(item.user) === JSON.stringify(other.user)
      );
    })
  );
}

// ---- React bindings ----

export const PresenceContext = createContext<Presence | null>(null);

export function usePresence(): Presence | null {
  return useContext(PresenceContext);
}

export function usePresenceValue<T>(pick: (presence: Presence) => T, fallback: T): T {
  const presence = usePresence();
  return useSyncExternalStore(
    presence?.subscribe ?? noopSubscribe,
    () => (presence ? pick(presence) : fallback),
    () => (presence ? pick(presence) : fallback),
  );
}

const noopSubscribe = () => () => {};
