import { ToolError } from "./results";

// The Worker's line to Convex for the MCP server: POST /mcp/op on the deployment's site URL, with the
// INTERNAL_API_SECRET both sides hold. Every op re-checks the access key or OAuth token by its hash (convex/mcp.ts).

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

export type ConvexEnv = { CONVEX_SITE_URL?: string; INTERNAL_API_SECRET?: string };

/** A key Convex refused (unknown, revoked, owner gone): the MCP request is answered 401. */
export class KeyRefused extends Error {}

export async function convexOp<T>(env: ConvexEnv, op: string, args: Record<string, unknown>): Promise<T> {
  const base = env.CONVEX_SITE_URL?.trim().replace(/\/+$/, "");
  const secret = env.INTERNAL_API_SECRET?.trim();
  if (!base || !secret) throw new Error("CONVEX_SITE_URL or INTERNAL_API_SECRET is not set on the Worker.");
  const response = await fetch(`${base}/mcp/op`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ op, args }),
  });
  if (!response.ok) throw new Error(`Convex answered ${response.status} for ${op}.`);
  const body = (await response.json()) as { ok: boolean; result?: T; code?: string; error?: string };
  if (body.ok) return body.result as T;
  if (body.code === "unauthorized") throw new KeyRefused(body.error ?? "That access key isn't valid.");
  throw new ToolError(body.error ?? "Straye couldn't finish that.");
}
