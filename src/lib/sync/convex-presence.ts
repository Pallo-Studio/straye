import { Player, Sender } from "@convex-dev/batched-replay";
import type { Awareness } from "y-protocols/awareness";
import { api } from "../../../convex/_generated/api";
import type { SyncClient, SyncPass } from "./convex-connect";
import { AGENT_COLOR, type PresenceState } from "./presence-wire";

// A file's presence over Convex, kept in this tab's y-protocols Awareness so the editor reads it as before
// (cursors, selections, viewports, avatars). This tab's state (without its cursor) is set on the file's presence
// room (convex/live.ts) when it changes; its cursor goes through batched replay, about four writes a second while it
// moves, and everyone else's cursors are replayed smoothly a few hundred milliseconds behind. A heartbeat keeps the
// tab in the room; one that stops is dropped by the server.

const HEARTBEAT_MS = 10_000;
const STATE_THROTTLE_MS = 150;
const CURSOR_FLUSH_MS = 250;

type Cursor = { x: number; y: number } | null;
type Member = { key: string; userId: string; name: string; state: PresenceState | null };
type Agent = { keyId: string; name: string; pageId: string; nodeIds: string[] };

/** A stable awareness client id for an agent, clear of the range browsers draw from (agent-presence.ts did the same). */
export function agentClientId(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) + 2 ** 32;
}

const clientIdOf = (key: string) => Number(key.slice(key.lastIndexOf("|") + 1));

export class ConvexPresence {
  private readonly tab: string;
  private roomToken: string | null = null;
  private sessionToken: string | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private stateTimer: ReturnType<typeof setTimeout> | null = null;
  private unwatchList: (() => void) | null = null;
  private unwatchCursors: (() => void) | null = null;
  private frame: number | null = null;
  private readonly sender: Sender<Cursor>;
  private readonly player = new Player<Cursor>({ interpolate: true });
  /** Remote states as the server last sent them, by awareness client id, without cursors. */
  private remote = new Map<number, PresenceState>();
  private lastCursor: string | undefined;
  /** The pass the list and cursor subscriptions were made with. */
  private watchToken: string | null = null;
  private destroyed = false;

  constructor(
    private readonly client: SyncClient,
    private readonly awareness: Awareness,
    private readonly pass: SyncPass,
  ) {
    this.tab = String(awareness.clientID);
    this.sender = new Sender<Cursor>({
      flushMs: CURSOR_FLUSH_MS,
      send: async ({ samples, duration }) => {
        const { token } = await this.pass();
        await this.client.mutation(api.live.moveCursor, { pass: token, tab: this.tab, samples, duration });
      },
      onError: () => {},
    });
    awareness.on("change", this.onAwarenessChange);
    if (typeof window !== "undefined") window.addEventListener("pagehide", this.leave);
    void this.join();
  }

  /** How many other people have the file open (the editor saves faster while there are any). */
  others(): number {
    return [...this.remote.values()].filter((state) => state.user.kind !== "agent").length;
  }

  private async join() {
    try {
      await this.beat();
      this.heartbeat = setInterval(() => void this.beat().catch(() => {}), HEARTBEAT_MS);
      this.sendState();
      await this.watch();
    } catch {
      if (!this.destroyed) setTimeout(() => void this.join(), 3_000);
    }
  }

  private async beat() {
    const { token } = await this.pass();
    // A renewed pass: the subscriptions made with the old one would fail once it expires.
    if (this.watchToken && token !== this.watchToken) void this.watch().catch(() => {});
    const joined = await this.client.mutation<{ roomToken: string; sessionToken: string }>(api.live.heartbeat, {
      pass: token,
      tab: this.tab,
      interval: HEARTBEAT_MS * 2,
    });
    this.roomToken = joined.roomToken;
    this.sessionToken = joined.sessionToken;
  }

  /** Re-subscribes with a fresh pass (it lasts minutes; the subscriptions are made again when it renews). */
  async renew() {
    if (this.roomToken) await this.watch();
  }

  private async watch() {
    const { token } = await this.pass();
    if (this.destroyed || !this.roomToken) return;
    this.watchToken = token;
    this.unwatchList?.();
    this.unwatchCursors?.();
    const list = this.client.watchQuery<{ members: Member[]; agents: Agent[] }>(api.live.list, {
      pass: token,
      roomToken: this.roomToken,
    });
    const cursors = this.client.watchQuery<{ stream: string; batches: never[] }[]>(api.live.cursorBatches, {
      pass: token,
    });
    const onList = () => {
      try {
        const result = list.localQueryResult();
        if (result) this.applyMembers(result.members, result.agents);
      } catch {
        // An expired pass: subscribe again with a fresh one.
        this.rewatchSoon();
      }
    };
    const onCursors = () => {
      try {
        for (const { stream, batches } of cursors.localQueryResult() ?? []) {
          if (stream.endsWith(`|${this.tab}`)) continue;
          this.player.ingest(stream, batches);
        }
        this.tick();
      } catch {
        this.rewatchSoon();
      }
    };
    this.unwatchList = list.onUpdate(onList);
    this.unwatchCursors = cursors.onUpdate(onCursors);
    onList();
    onCursors();
  }

  private rewatchTimer: ReturnType<typeof setTimeout> | null = null;

  /** Subscribes again with a fresh pass, at most every couple of seconds. */
  private rewatchSoon() {
    if (this.rewatchTimer || this.destroyed) return;
    this.rewatchTimer = setTimeout(() => {
      this.rewatchTimer = null;
      void this.pass(true)
        .then(() => this.watch())
        .catch(() => {});
    }, 2_000);
  }

  private applyMembers(members: Member[], agents: Agent[]) {
    const next = new Map<number, PresenceState>();
    for (const member of members) {
      const id = clientIdOf(member.key);
      if (!Number.isFinite(id) || id === this.awareness.clientID || !member.state) continue;
      next.set(id, member.state);
    }
    for (const agent of agents) {
      next.set(agentClientId(`agent:${agent.keyId}`), {
        user: { id: `agent:${agent.keyId}`, name: agent.name, color: AGENT_COLOR, kind: "agent" },
        page: agent.pageId,
        working: { nodeIds: agent.nodeIds },
      });
    }
    this.remote = next;
    this.publish();
  }

  /** Writes remote states, each with its replayed cursor, into the awareness and tells the editor what changed. */
  private publish() {
    const states = this.awareness.states;
    const added: number[] = [];
    const updated: number[] = [];
    const removed: number[] = [];
    for (const [id, state] of this.remote) {
      const cursor = this.cursorFor(id);
      const withCursor = cursor === undefined ? state : { ...state, cursor };
      const before = states.get(id);
      if (!before) added.push(id);
      else if (JSON.stringify(before) !== JSON.stringify(withCursor)) updated.push(id);
      else continue;
      states.set(id, withCursor);
      this.awareness.meta.set(id, { clock: (this.awareness.meta.get(id)?.clock ?? 0) + 1, lastUpdated: Date.now() });
    }
    for (const id of [...states.keys()]) {
      if (id === this.awareness.clientID || this.remote.has(id)) continue;
      states.delete(id);
      this.awareness.meta.delete(id);
      removed.push(id);
    }
    if (added.length || updated.length || removed.length) {
      this.awareness.emit("change", [{ added, updated, removed }, "remote"]);
      this.awareness.emit("update", [{ added, updated, removed }, "remote"]);
    }
  }

  private cursorFor(id: number): Cursor | undefined {
    for (const stream of this.player.streams()) if (clientIdOf(stream) === id) return this.player.value(stream);
    return undefined;
  }

  /** Plays cursors on animation frames while any are moving. */
  private tick = () => {
    if (this.frame !== null || this.destroyed) return;
    const step = () => {
      this.frame = null;
      if (this.destroyed) return;
      this.player.tick();
      this.publish();
      if (this.player.isPlaying()) this.frame = requestAnimationFrame(step);
    };
    this.frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(step) : null;
  };

  private onAwarenessChange = ({ added, updated }: { added: number[]; updated: number[] }, origin: unknown) => {
    if (origin === "remote") return;
    const mine = this.awareness.clientID;
    if (![...added, ...updated].includes(mine)) return;
    const state = this.awareness.getLocalState() as PresenceState | null;
    const cursor = state?.cursor ?? null;
    const key = JSON.stringify(cursor);
    if (key !== this.lastCursor) {
      this.lastCursor = key;
      this.sender.push(cursor, { keep: cursor === null });
    }
    if (!this.stateTimer) this.stateTimer = setTimeout(() => this.sendState(), STATE_THROTTLE_MS);
  };

  private sendState() {
    if (this.stateTimer) clearTimeout(this.stateTimer);
    this.stateTimer = null;
    const state = this.awareness.getLocalState() as PresenceState | null;
    if (!state || this.destroyed) return;
    const { cursor: _cursor, ...rest } = state;
    void this.pass()
      .then(({ token }) => this.client.mutation(api.live.setState, { pass: token, tab: this.tab, state: rest }))
      .catch(() => {});
  }

  private leave = () => {
    const sessionToken = this.sessionToken;
    if (!sessionToken) return;
    void this.sender.flush();
    void this.pass()
      .then(({ token }) => this.client.mutation(api.live.leave, { pass: token, sessionToken }))
      .catch(() => {});
  };

  destroy() {
    if (this.destroyed) return;
    this.leave();
    this.destroyed = true;
    this.awareness.off("change", this.onAwarenessChange);
    if (typeof window !== "undefined") window.removeEventListener("pagehide", this.leave);
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.rewatchTimer) clearTimeout(this.rewatchTimer);
    if (this.stateTimer) clearTimeout(this.stateTimer);
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.unwatchList?.();
    this.unwatchCursors?.();
    this.sender.dispose();
    for (const id of [...this.awareness.states.keys()]) {
      if (id !== this.awareness.clientID) this.awareness.states.delete(id);
    }
  }
}
