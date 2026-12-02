import {
  CanvasDoc,
  detachInstancesOf,
  isVirtualId,
  markRenamesCaughtUp,
  type NodeData,
  type NodeSpec,
  nodeMap,
  receiveNodes,
  releaseNodes,
  type ShellDoc,
  takeSubtrees,
} from "@straye/doc";
import * as Y from "yjs";
import { ToolError } from "./mcp/results";
import { type McpRoomCall, runMcpInRoom } from "./mcp/room-rpc";
import {
  commentContext,
  component,
  position,
  type RoomDeps,
  type RoomOutcome,
  roomFull,
  rootId,
} from "./mcp/room-tools";

// What a file's rooms do for the MCP server and the Worker, as pure functions of a page doc (a CanvasDoc on
// the file's shell) or of the shell doc itself. convex/docOps.ts only calls these on docs it loads, and the tests run
// them on in-memory docs (paged-fakes.ts), so the rooms stay thin.

/** Who an agent's change is credited to: the room's editorOf reads `userId`. */
export type ChangeOrigin = { userId: string; agent?: boolean };

/** The tools that only read or write the shell (tokens, pages, the components index): they run on the shell doc. */
export const SHELL_TOOLS = new Set([
  "get_tokens",
  "create_tokens",
  "set_tokens",
  "create_page",
  "rename_pages",
  "list_components",
  // Shared keyframes live on the shell (@straye/doc keyframes.ts), and presets need no page.
  "set_keyframes",
  "list_animation_presets",
]);

/** A tool on one page, as the agent, on the room's page doc (opened on its shell copy). */
export function runPageMcp(page: CanvasDoc, call: McpRoomCall, deps: RoomDeps): Promise<RoomOutcome> {
  if (!page.shell || !page.pageId) throw new Error("runPageMcp needs a page doc opened on a shell.");
  return runMcpInRoom(page.ydoc, call, deps, { shell: page.shell, pageId: page.pageId });
}

/**
 * A shell tool on the shell doc itself, as the agent, through a page doc that holds no page: pages, tokens and
 * libraries are the shell's, so a token rename goes on the rename log every page catches up on, and the components
 * list reads every page's mains from the shell's index and counts instances from their meta.
 */
export async function runShellMcp(shell: ShellDoc, call: McpRoomCall): Promise<RoomOutcome> {
  const scratch = new Y.Doc();
  try {
    return await runMcpInRoom(scratch, call, {}, { shell });
  } finally {
    scratch.destroy();
  }
}

/** A page doc on the same Y.Doc and shell, writing in `origin`. */
function writer(page: CanvasDoc, origin: unknown): CanvasDoc {
  if (!page.shell || !page.pageId) throw new Error("Expected a page doc opened on a shell.");
  return new CanvasDoc(page.ydoc, { shell: page.shell, pageId: page.pageId, origin });
}

const ROOT = "root_node_";
const rootPage = (id: string) => (id.startsWith(ROOT) ? id.slice(ROOT.length) : null);

// ---- Moving layers to another page's room (move_nodes) ----

/** Where moved layers land on their new page: a parent (null for the page itself) and index, or next to a layer. */
export type MoveTarget = { parentId: string | null; index?: number } | { sibling: string; after: boolean };

/** The stored subtree of a layer about to move to another page, or why it can't. Nothing changes here. */
export function takeForMove(page: CanvasDoc, nodeId: string): NodeData[] {
  if (rootPage(nodeId)) throw new ToolError("Cannot move a page root node");
  if (isVirtualId(nodeId))
    throw new ToolError(
      "Cannot move a layer inside an instance: its layers come from the main component. Move the instance, or detach_instance first.",
    );
  return takeSubtrees(page, [nodeId]);
}

export type Received = {
  roots: string[];
  /** Each root's parent as move_nodes reports it, and its index there. */
  placed: { nodeId: string; parentId: string; index: number }[];
  /** The parent the layers went into, with its children now. */
  parent: { parentId: string; childIds: string[] };
};

/**
 * The target half of a move from another page: writes the layers with their ids (receiving them twice adds nothing)
 * where `target` says, as `origin`. Refuses what move_nodes refuses on one page: a parent that can't hold children.
 */
export function receiveMove(page: CanvasDoc, nodes: NodeData[], target: MoveTarget, origin: unknown): Received {
  const full = roomFull(page);
  if (full) throw new ToolError(full);
  const doc = writer(page, origin);
  try {
    const pageId = doc.pageId as string;
    let parentId: string | null;
    let index: number | undefined;
    if ("sibling" in target) {
      const other = doc.node(target.sibling);
      if (!other) throw new ToolError(`Sibling not found: ${target.sibling}`);
      parentId = other.parentId;
      const list = doc.childIds(other.parentId, pageId);
      index = list.indexOf(target.sibling) + (target.after ? 1 : 0);
    } else {
      parentId = target.parentId;
      index = target.index;
    }
    if (parentId) {
      const parent = doc.node(parentId);
      if (!parent) throw new ToolError(`Target parent not found: ${parentId}`);
      if (parent.type !== "frame" && !parent.boolean)
        throw new ToolError(`Target parent "${parent.name}" (${component(parent)}) cannot have children`);
    }
    const roots = receiveNodes(doc, nodes, { parentId, ...(index !== undefined ? { index } : {}) });
    const key = parentId ?? rootId(pageId);
    return {
      roots,
      placed: roots.map((id) => ({ nodeId: id, parentId: key, index: doc.siblingIds(id).indexOf(id) })),
      parent: { parentId: key, childIds: doc.childIds(parentId, pageId) },
    };
  } finally {
    doc.dispose();
  }
}

/** The source half, once the target has the layers: they go from here. Says which parents changed, and how. */
export function releaseMove(
  page: CanvasDoc,
  ids: string[],
  origin: unknown,
): { released: string[]; parents: { parentId: string; childIds: string[] }[] } {
  const doc = writer(page, origin);
  try {
    const pageId = doc.pageId as string;
    const parents = new Map<string, string | null>();
    for (const id of doc.roots(ids.filter((id) => doc.nodesMap.has(id)))) {
      const parentId = doc.rawNode(id)?.parentId ?? null;
      parents.set(parentId ?? rootId(pageId), parentId);
    }
    const released = releaseNodes(doc, ids);
    return {
      released,
      parents: [...parents].map(([key, parentId]) => ({ parentId: key, childIds: doc.childIds(parentId, pageId) })),
    };
  } finally {
    doc.dispose();
  }
}

// ---- Duplicating layers onto another page (duplicate_nodes) ----

/** A layer as a spec to copy onto another page, with its ids in order (to pair with the copy's). */
export function copyForDuplicate(page: CanvasDoc, nodeId: string): { spec: NodeSpec; subtree: string[] } {
  if (rootPage(nodeId)) throw new ToolError("Cannot duplicate a page root node");
  if (!page.has(nodeId)) throw new ToolError(`Node not found: ${nodeId}`);
  if (isVirtualId(nodeId))
    throw new ToolError(
      "Cannot duplicate a layer inside an instance: its layers come from the main component. Duplicate the instance, or detach_instance first.",
    );
  return { spec: page.toSpec(nodeId), subtree: page.subtreeIds(nodeId) };
}

export type DuplicateCopy = { newId: string; subtree: string[]; entry: Record<string, unknown> };

/**
 * Writes a copy of another page's layer (copyForDuplicate) under `parentId` (a frame, or null for the page), as
 * `origin`. `done` remembers each operation's copy by `opId`, so a call that runs again returns the copy it made
 * rather than making a second.
 */
export function receiveDuplicate(
  page: CanvasDoc,
  opId: string,
  copy: { spec: NodeSpec; sourceId: string },
  parentId: string | null,
  origin: unknown,
  done: { get(opId: string): DuplicateCopy | null; set(opId: string, copy: DuplicateCopy): void },
): DuplicateCopy {
  const before = done.get(opId);
  if (before && page.has(before.newId)) return before;
  const full = roomFull(page);
  if (full) throw new ToolError(full);
  const doc = writer(page, origin);
  try {
    const pageId = doc.pageId as string;
    let newId: string;
    if (parentId) {
      const parent = doc.node(parentId);
      if (!parent) throw new ToolError(`Target parent not found: ${parentId}`);
      if (parent.type !== "frame")
        throw new ToolError(`Target parent "${parent.name}" (${component(parent)}) cannot have children`);
      newId = doc.insertSpecs([copy.spec], { parentId })[0] as string;
    } else {
      const spot = doc.findEmptySpot(pageId);
      const styles: NodeSpec["styles"] = { ...copy.spec.styles, left: spot.left, top: spot.top };
      delete styles.position;
      const spec = { ...copy.spec, styles };
      newId = doc.insertSpecs([spec], { parentId: null, pageId })[0] as string;
    }
    const node = doc.requireNode(newId);
    const made: DuplicateCopy = {
      newId,
      subtree: doc.subtreeIds(newId),
      entry: { sourceId: copy.sourceId, newId, name: node.name, component: component(node), ...position(doc, newId) },
    };
    done.set(opId, made);
    return made;
  } finally {
    doc.dispose();
  }
}

// ---- Comments, libraries and restoring versions ----

/** The comment tools' reading of pinned nodes on one page (room-tools.ts commentContext). */
export function pageCommentContext(page: CanvasDoc, nodeIds: string[]) {
  return commentContext(page, nodeIds);
}

/**
 * Detaches every instance of `refs` (library components, or mains about to go) stored on this page, so each keeps
 * what it showed: applying or removing a library in a file does this on every page using it first, one page at
 * a time, while the shell still has the copy to draw them from. Returns how many it detached.
 */
export function detachRefs(page: CanvasDoc, refs: string[], origin: unknown): number {
  const doc = writer(page, origin);
  try {
    return detachInstancesOf(doc, refs).length;
  } finally {
    doc.dispose();
  }
}

/**
 * Makes a page's nodes exactly `nodes` (a version's page snapshot), as one change in `origin`: nodes the version
 * lacks go, the rest are written as the version has them. The version's nodes use its own token names, which the
 * restored shell has, so the page owes no renames afterwards. Returns how many nodes the page has now.
 */
export function restorePageNodes(page: CanvasDoc, nodes: NodeData[], origin: unknown): number {
  const doc = writer(page, origin);
  try {
    const pageId = doc.pageId as string;
    const keep = new Set(nodes.map((node) => node.id));
    doc.transact(() => {
      for (const id of Array.from(doc.nodesMap.keys())) if (!keep.has(id)) doc.nodesMap.delete(id);
      for (const node of nodes) doc.nodesMap.set(node.id, nodeMap({ ...node, pageId }));
    });
    markRenamesCaughtUp(doc);
    return doc.nodesMap.size;
  } finally {
    doc.dispose();
  }
}
