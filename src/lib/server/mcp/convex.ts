// Who an MCP bearer acts as, and the file a tool works on, as convex/mcp.ts answers them. Every op re-checks the
// access key or OAuth token by its hash (convex/lib/mcpOps.ts calls them).

export type Identity = {
  /** An access key, or an agent someone connected by signing in (OAuth). */
  kind: "key" | "oauth";
  /** The agent's id (the access key's, or the OAuth grant's): it edits as `agent:<keyId>`. */
  keyId: string;
  /** The agent's name: the key's, or "Claude Code for Tamsin". */
  keyName: string;
  clientName: string | null;
  userId: string;
  userName: string;
  teamId: string;
  teamName: string;
  role: "admin" | "editor" | "viewer";
};

export type FileRef = {
  id: string;
  name: string;
  updatedAt: number;
  createdAt: number;
  focus: { fileId: string; pageId: string | null; selection: string[] } | null;
};

/** A key Convex refused (unknown, revoked, owner gone): the MCP request is answered 401. */
export class KeyRefused extends Error {}
