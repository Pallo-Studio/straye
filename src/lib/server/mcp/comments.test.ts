import { describe, expect, it } from "vitest";
import { pinnedNodeIds, shapeCommentResult } from "./comments";

// Convex returns objects with sorted keys and no doc context; the Worker hands agents a fixed key order and names.

const context = {
  pages: [{ id: "p1", name: "Page 1" }],
  nodes: { hero: { component: "Frame", name: "Hero", id: "hero" }, root_node_p1: null },
};

describe("comment results", () => {
  it("fill page names and pinned nodes, in a fixed key order", () => {
    const fromConvex = {
      commentThreads: [
        {
          authorDisplayName: "Soren",
          authorUserId: "u1",
          commentThreadId: "t1",
          createdAt: 1,
          firstMessagePreview: { updatedAt: 1, text: "Hi", messageId: "m1", truncated: false },
          messageCount: 1,
          node: null,
          nodeId: "hero",
          pageId: "p1",
          pageName: null,
          replyCount: 0,
          status: "open",
          updatedAt: 1,
        },
      ],
      count: 1,
      offset: 0,
    };
    expect(pinnedNodeIds("list_comment_threads", fromConvex)).toEqual(["hero"]);
    const shaped = shapeCommentResult("list_comment_threads", fromConvex, context) as {
      commentThreads: Record<string, unknown>[];
    };
    const [thread] = shaped.commentThreads;
    expect(Object.keys(shaped)).toEqual(["commentThreads", "count", "offset"]);
    expect(Object.keys(thread ?? {})).toEqual([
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
    ]);
    expect(thread?.pageName).toBe("Page 1");
    expect(JSON.stringify(thread?.node)).toBe('{"id":"hero","name":"Hero","component":"Frame"}');
    expect(Object.keys(thread?.firstMessagePreview as object)).toEqual(["messageId", "text", "truncated", "updatedAt"]);
  });

  it("read a node that is gone as null", () => {
    const shaped = shapeCommentResult(
      "get_comment_thread",
      { nodeId: "gone", pageId: "p9", messages: [{ text: "x", messageId: "m" }] },
      context,
    ) as Record<string, unknown>;
    expect(shaped).toMatchObject({ node: null, pageName: null, messages: [{ messageId: "m", text: "x" }] });
  });
});
