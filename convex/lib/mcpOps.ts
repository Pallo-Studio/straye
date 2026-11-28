import { ConvexError } from "convex/values";
import { KeyRefused } from "../../src/lib/server/mcp/convex";
import { ToolError } from "../../src/lib/server/mcp/results";
import type { McpOp } from "../../src/lib/server/mcp/tools";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";

// The MCP server's calls into convex/mcp.ts, by name, from the /mcp HTTP action (identify, begin) and the tool
// call's Node action (the rest). Every op but fileFonts takes the bearer's hash and checks it afresh. A refusal comes
// back as the ToolError the agent reads, a refused key as KeyRefused (the request is answered 401).

const OPS = {
  identify: { kind: "mutation", fn: internal.mcp.identify },
  begin: { kind: "mutation", fn: internal.mcp.begin },
  listFiles: { kind: "query", fn: internal.mcp.listFiles },
  file: { kind: "query", fn: internal.mcp.file },
  openFile: { kind: "mutation", fn: internal.mcp.openFile },
  createFile: { kind: "mutation", fn: internal.mcp.createFile },
  listCommentThreads: { kind: "query", fn: internal.mcp.listCommentThreads },
  getCommentThread: { kind: "query", fn: internal.mcp.getCommentThread },
  listCommentThreadAuthors: { kind: "query", fn: internal.mcp.listCommentThreadAuthors },
  setCommentThreadStatus: { kind: "mutation", fn: internal.mcp.setCommentThreadStatus },
  teamFonts: { kind: "query", fn: internal.mcp.teamFonts },
  // The one op without a key: render pages ask for it for a file the call already checked.
  fileFonts: { kind: "query", fn: internal.mcp.fileFonts },
} as const satisfies Record<McpOp, { kind: "query" | "mutation"; fn: unknown }>;

export async function mcpOp<T>(ctx: ActionCtx, op: McpOp, args: Record<string, unknown>): Promise<T> {
  const entry = OPS[op];
  try {
    // Each op validates its own arguments.
    return (
      entry.kind === "query"
        ? await ctx.runQuery(entry.fn as never, args as never)
        : await ctx.runMutation(entry.fn as never, args as never)
    ) as T;
  } catch (error) {
    if (error instanceof ConvexError) {
      const data = error.data as { code?: string; message?: string };
      const message = data.message ?? String(error.data);
      if (data.code === "unauthorized") throw new KeyRefused(message || "That access key isn't valid.");
      throw new ToolError(message || "Straye couldn't finish that.");
    }
    console.error("mcp op failed", op, error);
    throw new ToolError("Straye couldn't finish that. Try again.");
  }
}
