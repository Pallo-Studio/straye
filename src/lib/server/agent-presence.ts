import {
  type AgentPresenceInput,
  type AwarenessEntry,
  awarenessMessage,
  sanitizePresence,
} from "../sync/presence-wire";

// Agents' presence (the MCP server) in the room that carries a file's presence, its FileShell. Stored, unlike people's, because no socket keeps it alive: the room renews it in every browser
// until the agent says it is done or goes quiet.

/** Clients drop a presence that hasn't been renewed for 30 s; agents' are renewed well inside that. */
export const PRESENCE_RENEW_MS = 12_000;
/** An agent that never says it finished stops showing after this long. */
export const AGENT_PRESENCE_TTL_MS = 5 * 60_000;

/** A stable awareness client id for an agent session, clear of the range browsers draw from (uint32). */
export function agentClientId(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) + 2 ** 32;
}

type Host = {
  broadcast(message: Uint8Array): void;
  /** Books the room's "presence" task. */
  scheduleRenewal(at: number): void;
};

export class AgentPresence {
  constructor(
    private readonly sql: SqlStorage,
    private readonly host: Host,
  ) {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS agents (key TEXT PRIMARY KEY, client INTEGER NOT NULL, clock INTEGER NOT NULL, state TEXT NOT NULL, expires INTEGER NOT NULL)",
    );
  }

  /** Shows an agent (`key` is its session), or with null stops showing it. */
  set(key: string, state: AgentPresenceInput | null): void {
    const row = this.sql
      .exec<{ client: number; clock: number }>("SELECT client, clock FROM agents WHERE key = ?", key)
      .toArray()[0];
    const client = row?.client ?? agentClientId(key);
    const clock = (row?.clock ?? 0) + 1;
    const clean = state ? sanitizePresence(state, { id: state.user.id, name: state.user.name, kind: "agent" }) : null;
    if (clean) {
      this.sql.exec(
        "INSERT OR REPLACE INTO agents (key, client, clock, state, expires) VALUES (?, ?, ?, ?, ?)",
        key,
        client,
        clock,
        JSON.stringify(clean),
        Date.now() + AGENT_PRESENCE_TTL_MS,
      );
      this.host.scheduleRenewal(Date.now() + PRESENCE_RENEW_MS);
    } else {
      this.sql.exec("DELETE FROM agents WHERE key = ?", key);
    }
    this.host.broadcast(awarenessMessage([{ clientId: client, clock, state: clean }]));
  }

  entries(): AwarenessEntry[] {
    return this.sql
      .exec<{ client: number; clock: number; state: string }>("SELECT client, clock, state FROM agents")
      .toArray()
      .map((row) => ({ clientId: row.client, clock: row.clock, state: JSON.parse(row.state) as unknown }));
  }

  /** Keeps agents' presence alive in every browser, and lets go of agents that went quiet. */
  renew(): void {
    const now = Date.now();
    const rows = this.sql
      .exec<{ key: string; client: number; clock: number; state: string; expires: number }>(
        "SELECT key, client, clock, state, expires FROM agents",
      )
      .toArray();
    const out: AwarenessEntry[] = [];
    for (const row of rows) {
      const expired = row.expires <= now;
      out.push({ clientId: row.client, clock: row.clock + 1, state: expired ? null : JSON.parse(row.state) });
      if (expired) this.sql.exec("DELETE FROM agents WHERE key = ?", row.key);
      else this.sql.exec("UPDATE agents SET clock = ? WHERE key = ?", row.clock + 1, row.key);
    }
    if (out.length) this.host.broadcast(awarenessMessage(out));
    if (rows.some((row) => row.expires > now)) this.host.scheduleRenewal(now + PRESENCE_RENEW_MS);
  }
}
