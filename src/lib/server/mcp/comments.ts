import type { CommentNode } from "./room-tools";

// The comment tools' results, put together from two places: the threads come from Convex (convex/mcp.ts), which
// leaves each thread's page name and pinned node null because the doc lives in the file's rooms; their
// commentContext fills them in here. Convex hands objects back with their keys sorted, so each object is rebuilt in
// a fixed key order, so agents always read the same shape.

type Row = Record<string, unknown>;

const ORDER = {
  summary: [
    "commentThreadId",
    "pageId",
    "pageName",
    "nodeId",
    "node",
    "status",
    "createdAt",
    "updatedAt",
    "messageCount",
    "replyCount",
    "authorUserId",
    "authorDisplayName",
    "firstMessagePreview",
  ],
  preview: ["messageId", "authorUserId", "authorDisplayName", "text", "truncated", "createdAt", "updatedAt"],
  thread: [
    "commentThreadId",
    "pageId",
    "pageName",
    "nodeId",
    "node",
    "status",
    "xOffset",
    "yOffset",
    "createdAt",
    "updatedAt",
    "authorUserId",
    "authorDisplayName",
    "messageCount",
    "replyCount",
    "messages",
  ],
  message: [
    "messageId",
    "authorUserId",
    "authorDisplayName",
    "text",
    "mentions",
    "reactions",
    "attachments",
    "createdAt",
    "updatedAt",
  ],
  author: ["userId", "displayName", "threadsStarted", "messageCount", "lastActivityAt"],
  node: ["id", "name", "component"],
} as const;

/** The keys in their fixed order; a key the row lacks stays out, as JSON.stringify leaves out undefined. */
function ordered(row: Row, keys: readonly string[]): Row {
  const out: Row = {};
  for (const key of keys) if (row[key] !== undefined) out[key] = row[key];
  return out;
}

export type CommentContext = { pages: { id: string; name: string }[]; nodes: Record<string, CommentNode> };

/** The pinned node ids a result needs described, so the room is asked once. */
export function pinnedNodeIds(tool: string, result: unknown): string[] {
  const threads =
    tool === "list_comment_threads"
      ? ((result as { commentThreads?: Row[] }).commentThreads ?? [])
      : tool === "get_comment_thread"
        ? [result as Row]
        : [];
  return threads.map((thread) => String(thread.nodeId));
}

/** A comment tool's result in its fixed shape, with page names and pinned nodes from the doc. */
export function shapeCommentResult(tool: string, result: unknown, context: CommentContext): unknown {
  const pageNames = new Map(context.pages.map((page) => [page.id, page.name]));
  const pinned = (thread: Row): Row => {
    const node = context.nodes[String(thread.nodeId)] ?? null;
    return {
      ...thread,
      pageName: pageNames.get(String(thread.pageId)) ?? null,
      node: node ? ordered(node, ORDER.node) : null,
    };
  };
  const row = result as Row;
  if (tool === "list_comment_threads") {
    const threads = (row.commentThreads as Row[]).map((thread) => {
      const summary = pinned(thread);
      summary.firstMessagePreview = ordered(summary.firstMessagePreview as Row, ORDER.preview);
      return ordered(summary, ORDER.summary);
    });
    return ordered({ ...row, commentThreads: threads }, [
      "commentThreads",
      "count",
      "offset",
      "truncated",
      "truncatedMessage",
    ]);
  }
  if (tool === "get_comment_thread") {
    const thread = pinned(row);
    thread.messages = (thread.messages as Row[]).map((message) => ordered(message, ORDER.message));
    return ordered(thread, ORDER.thread);
  }
  if (tool === "list_comment_thread_authors") {
    const authors = (row.authors as Row[]).map((author) => ordered(author, ORDER.author));
    return { authors, count: row.count };
  }
  return ordered(row, ["commentThreadId", "status"]);
}
