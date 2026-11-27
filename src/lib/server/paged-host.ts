import type { McpRoomCall } from "./mcp/room-rpc";
import { agentUserId } from "./mcp/working";
import type { ChangeOrigin } from "./page-ops";
import type { CommentRead, PagedHost } from "./paged-mcp";
import { type PageRef, pageStub, shellStub } from "./paged-rpc";

// The Worker's PagedHost (paged-mcp.ts): the shell and page rooms of one file, over RPC. Each call names the
// file and page, so a room that was never opened by a socket knows which it is.

type Namespace = Pick<DurableObjectNamespace, "idFromName" | "get">;

export function pagedHost(
  env: { FILE_SHELL: Namespace; PAGE_ROOM: Namespace },
  fileId: string,
  call?: Pick<McpRoomCall, "agent">,
): PagedHost & { commentContext(pageId: string, nodeIds: string[]): Promise<CommentRead> } {
  const shell = shellStub(env.FILE_SHELL, fileId);
  const origin: ChangeOrigin = call ? { userId: agentUserId(call.agent.keyId), agent: true } : { userId: "" };
  const ref = (pageId: string): PageRef => ({ fileId, pageId });
  return {
    shell: {
      outline: () => shell.outline(fileId),
      locate: (nodeIds) => shell.locate(fileId, nodeIds),
      textPages: (prefix) => shell.textPages(fileId, prefix),
      mcp: (each) => shell.mcp(fileId, each),
      working: (agent, pageId, touched, release) => shell.working(fileId, agent, pageId, touched, release),
      pendingMoves: (nodeIds) => shell.pendingMoves(fileId, nodeIds),
      noteMoves: (nodeIds, from, to) => shell.noteMoves(fileId, nodeIds, from, to),
      clearMoves: (nodeIds) => shell.clearMoves(fileId, nodeIds),
    },
    page(pageId) {
      const page = pageStub(env.PAGE_ROOM, fileId, pageId);
      return {
        mcp: (each) => page.mcp(ref(pageId), each),
        takeForMove: (nodeId) => page.takeForMove(ref(pageId), nodeId),
        receiveMove: (nodes, target) => page.receiveMove(ref(pageId), nodes, target, origin),
        releaseMove: (ids) => page.releaseMove(ref(pageId), ids, origin),
        copyForDuplicate: (nodeId) => page.copyForDuplicate(ref(pageId), nodeId),
        receiveDuplicate: (opId, copy, parentId) => page.receiveDuplicate(ref(pageId), opId, copy, parentId, origin),
      };
    },
    commentContext: (pageId, nodeIds) => pageStub(env.PAGE_ROOM, fileId, pageId).commentContext(ref(pageId), nodeIds),
  };
}
