import type { NodeData, NodeSpec } from "@straye/doc";
import type { McpRoomCall } from "./mcp/room-rpc";
import { DATA_URL, type RoomOutcome } from "./mcp/room-tools";
import type { DuplicateCopy, MoveTarget, Received } from "./page-ops";
import type { CommentRead, PagedHost, ShellOutline } from "./paged-mcp";

// The MCP server's PagedHost (paged-mcp.ts): a file's docs live in Convex, and every operation on them is one of
// convex/docOps.ts's ops, run in the same Node action as the tool call (convex/mcpTools.ts). The caller has already
// checked the agent's key and the file.
//
// A page tool's data: URL images are stored with the file first (convex/assets.ts), and the op gets their URLs.

/** One operation on a file's docs. Its refusals (not found, can't move that) come back as ToolErrors. */
export type DocOp = <T>(fileId: string, op: string, args: Record<string, unknown>) => Promise<T>;

/** Stores one data: URL image with the file, as the agent, and answers the URL it is served at. */
export type StoreImage = (fileId: string, keyId: string, dataUrl: string) => Promise<string>;

/**
 * A call's arguments with every data: URL image (in markup, styles, wherever) swapped for the URL it is stored at.
 * `stored` remembers each, so a call that runs on several pages stores an image once.
 */
export async function storeDataUrls(
  value: unknown,
  store: (dataUrl: string) => Promise<string>,
  stored = new Map<string, Promise<string>>(),
): Promise<unknown> {
  if (typeof value === "string") {
    const found = value.match(DATA_URL);
    if (!found) return value;
    let out = value;
    for (const dataUrl of new Set(found)) {
      const clean = dataUrl.replace(/\s+/g, "");
      let url = stored.get(clean);
      if (!url) {
        url = store(clean);
        stored.set(clean, url);
      }
      out = out.split(dataUrl).join(await url);
    }
    return out;
  }
  if (Array.isArray(value)) return Promise.all(value.map((item) => storeDataUrls(item, store, stored)));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = await storeDataUrls(item, store, stored);
    return out;
  }
  return value;
}

export type DocsHost = PagedHost & {
  commentContext(pageId: string, nodeIds: string[]): Promise<CommentRead>;
};

export function pagedHost(
  docOp: DocOp,
  fileId: string,
  call?: Pick<McpRoomCall, "agent">,
  storeImage?: StoreImage,
): DocsHost {
  const op = <T>(name: string, args: Record<string, unknown> = {}) => docOp<T>(fileId, name, args);
  const agent = call?.agent;
  const stored = new Map<string, Promise<string>>();
  const withImages = async (each: McpRoomCall): Promise<McpRoomCall> => {
    if (!storeImage || !JSON.stringify(each.args).includes("data:image")) return each;
    const args = (await storeDataUrls(
      each.args,
      (dataUrl) => storeImage(fileId, each.agent.keyId, dataUrl),
      stored,
    )) as Record<string, unknown>;
    return { ...each, args };
  };
  return {
    shell: {
      outline: () => op<ShellOutline>("outline"),
      locate: async (nodeIds) => new Map(Object.entries(await op<Record<string, string>>("locate", { nodeIds }))),
      textPages: (prefix) => op<string[]>("textPages", { prefix }),
      mcp: (each) => op<RoomOutcome>("shellMcp", { call: each }),
      working: (who, pageId, touched, release) =>
        op<void>("working", { agent: who, pageId, touched, ...(release ? { release } : {}) }),
      pendingMoves: async (nodeIds) => {
        const rows = await op<{ nodeId: string; from: string; to: string }[]>("pendingMoves", { nodeIds });
        return new Map(rows.map((row) => [row.nodeId, { from: row.from, to: row.to }]));
      },
      noteMoves: (nodeIds, from, to) => op<void>("noteMoves", { nodeIds, from, to }),
      clearMoves: (nodeIds) => op<void>("clearMoves", { nodeIds }),
    },
    page(pageId) {
      return {
        mcp: async (each) => op<RoomOutcome>("pageMcp", { pageId, call: await withImages(each) }),
        takeForMove: (nodeId) => op<NodeData[]>("takeForMove", { pageId, nodeId }),
        receiveMove: (nodes, target: MoveTarget) => op<Received>("receiveMove", { pageId, nodes, target, agent }),
        releaseMove: (ids) =>
          op<{ released: string[]; parents: { parentId: string; childIds: string[] }[] }>("releaseMove", {
            pageId,
            ids,
            agent,
          }),
        copyForDuplicate: (nodeId) => op<{ spec: NodeSpec; subtree: string[] }>("copyForDuplicate", { pageId, nodeId }),
        receiveDuplicate: (opId, copy, parentId) =>
          op<DuplicateCopy>("receiveDuplicate", { pageId, opId, copy, parentId, agent }),
      };
    },
    commentContext: (pageId, nodeIds) => op<CommentRead>("commentContext", { pageId, nodeIds }),
  };
}
