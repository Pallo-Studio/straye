import type { AgentPresenceInput } from "../../sync/presence-wire";

// The agent working indicator, kept per agent and artboard in the room's SQLite: every tool that reads or writes a
// node touches its artboard, the touch lasts 40 seconds, and finish_working_on_nodes releases artboards early.
// The artboards still being worked on become the agent's presence (`working.nodeIds`). A paged file's shell keeps
// them for every page, with the page each artboard is on: the agent's presence names the page it touched last, so
// browsers that haven't loaded that page still show the work on it (src/editor/page-work.ts).

/** The indicator's timeout: an artboard stops showing the indicator 40 seconds after the agent last touched it. */
export const WORKING_MS = 40_000;

type SetPresence = (key: string, state: AgentPresenceInput | null) => void;

export type Agent = { keyId: string; name: string };

export const agentUserId = (keyId: string) => `agent:${keyId}`;

export class WorkingIndicators {
  constructor(
    private readonly sql: SqlStorage,
    private readonly setPresence: SetPresence,
  ) {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS mcp_working (key_id TEXT NOT NULL, node_id TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (key_id, node_id))",
    );
    // The page an artboard is on (paged files). Rooms made before it had none: the column is added once.
    const columns = sql.exec<{ name: string }>("PRAGMA table_info(mcp_working)").toArray();
    if (!columns.some((column) => column.name === "page_id"))
      sql.exec("ALTER TABLE mcp_working ADD COLUMN page_id TEXT");
  }

  private rows(keyId: string, now: number): { node_id: string; page_id: string | null }[] {
    return this.sql
      .exec<{ node_id: string; page_id: string | null }>(
        "SELECT node_id, page_id FROM mcp_working WHERE key_id = ? AND at > ? ORDER BY at",
        keyId,
        now - WORKING_MS,
      )
      .toArray();
  }

  private publish(keyId: string, name: string, now: number) {
    const rows = this.rows(keyId, now);
    const nodeIds = rows.map((row) => row.node_id);
    // The page touched last: rows come oldest first.
    const page = rows.findLast((row) => row.page_id)?.page_id ?? null;
    this.setPresence(
      agentUserId(keyId),
      nodeIds.length
        ? { user: { id: agentUserId(keyId), name }, working: { nodeIds }, ...(page ? { page } : {}) }
        : null,
    );
  }

  /**
   * After a tool call: touch what it read or wrote, release what it finished, and update the agent's presence.
   * `pageId` is the page the touched artboards are on, in a paged file; a legacy file's room leaves it out.
   */
  record(
    agent: Agent,
    touched: string[],
    release: string[] | "all" | undefined,
    now = Date.now(),
    pageId: string | null = null,
  ): void {
    for (const nodeId of touched) {
      this.sql.exec(
        "INSERT OR REPLACE INTO mcp_working (key_id, node_id, name, at, page_id) VALUES (?, ?, ?, ?, ?)",
        agent.keyId,
        nodeId,
        agent.name,
        now,
        pageId,
      );
    }
    if (release === "all") this.sql.exec("DELETE FROM mcp_working WHERE key_id = ?", agent.keyId);
    else if (release)
      for (const nodeId of release)
        this.sql.exec("DELETE FROM mcp_working WHERE key_id = ? AND node_id = ?", agent.keyId, nodeId);
    if (touched.length || release) this.publish(agent.keyId, agent.name, now);
  }

  /** From the room's alarm: drops touches older than 40 seconds. Returns when the next one runs out, or null. */
  expire(now = Date.now()): number | null {
    const stale = this.sql
      .exec<{ key_id: string; name: string }>(
        "SELECT DISTINCT key_id, name FROM mcp_working WHERE at <= ?",
        now - WORKING_MS,
      )
      .toArray();
    if (stale.length) {
      this.sql.exec("DELETE FROM mcp_working WHERE at <= ?", now - WORKING_MS);
      for (const row of stale) this.publish(row.key_id, row.name, now);
    }
    const next = this.sql.exec<{ at: number | null }>("SELECT MIN(at) AS at FROM mcp_working").toArray()[0]?.at;
    return typeof next === "number" ? next + WORKING_MS + 50 : null;
  }
}
