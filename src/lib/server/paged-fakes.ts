import {
  applyPublication,
  CanvasDoc,
  catchUpRenames,
  docFromNodes,
  markRenamesCaughtUp,
  type NodeData,
  pagePublication,
  type ShellDoc,
  shellFromSnapshot,
  splitSnapshot,
  toShellSnapshot,
  toSnapshot,
} from "@straye/doc";
import * as Y from "yjs";
import type { McpRoomCall } from "./mcp/room-rpc";
import type { RoomOutcome } from "./mcp/room-tools";
import {
  type ChangeOrigin,
  copyForDuplicate,
  type DuplicateCopy,
  detachRefs,
  pageCommentContext,
  receiveDuplicate,
  receiveMove,
  releaseMove,
  restorePageNodes,
  runPageMcp,
  runShellMcp,
  takeForMove,
} from "./page-ops";
import type { CommentRead, PagedHost } from "./paged-mcp";

// A file in memory, for tests: the file's shell doc, and each page's doc, as Convex holds them (convex/docOps.ts).
// Each visit to a "page room" opens the page on a fresh read-only copy of the shell (no page meta), runs the same
// page-ops.ts functions the rooms run, and publishes the page's meta and mains back to the shell, as the rooms do
// about a second later. Visits are logged in order, so tests can check that rooms are woken one at a time.

export type Visit = { room: string; what: string };

export class FakePagedFile {
  readonly shell: ShellDoc;
  readonly pages = new Map<string, Y.Doc>();
  readonly visits: Visit[] = [];
  readonly worked: { pageId: string | null; touched: string[]; release: string[] | "all" | undefined }[] = [];
  /** Duplicates by operation id, as each page room keeps them in its meta. */
  private readonly duplicates = new Map<string, Map<string, DuplicateCopy>>();
  /** Moves between pages not yet finished, as Convex keeps them (pendingMoves). */
  readonly moves = new Map<string, { from: string; to: string }>();
  /** Set to make the next releaseMove fail, as a move cut short between its two halves. */
  failNextRelease = false;
  /** Rooms currently running something: never more than one, as the Worker visits them one at a time. */
  private open = 0;
  maxOpen = 0;

  constructor(shell: ShellDoc) {
    this.shell = shell;
  }

  /** A file split from a whole-file doc into a shell and its pages. */
  static from(doc: CanvasDoc): FakePagedFile {
    const { shell, pages } = splitSnapshot(toSnapshot(doc));
    const file = new FakePagedFile(shellFromSnapshot(shell));
    for (const page of shell.pages) {
      const ydoc = docFromNodes(pages.get(page.id)?.nodes ?? []);
      file.pages.set(page.id, ydoc);
      const opened = file.open_(page.id);
      markRenamesCaughtUp(opened);
      opened.dispose();
    }
    return file;
  }

  /** A page's doc as its room opens it: on a fresh copy of the shell without page meta. */
  open_(pageId: string): CanvasDoc {
    let ydoc = this.pages.get(pageId);
    if (!ydoc) {
      ydoc = new Y.Doc();
      this.pages.set(pageId, ydoc);
    }
    const copy = shellFromSnapshot({ ...toShellSnapshot(this.shell), pageMeta: {} });
    return new CanvasDoc(ydoc, { shell: copy, pageId, origin: "renames" });
  }

  /** The page as an editor would read it, on the real shell. */
  read(pageId: string): CanvasDoc {
    return new CanvasDoc(this.pages.get(pageId) ?? new Y.Doc(), { shell: this.shell, pageId });
  }

  /** What a page's room tells the shell after edits: its meta and mains. */
  publish(pageId: string) {
    const page = this.open_(pageId);
    applyPublication(this.shell, pageId, pagePublication(page.shell as ShellDoc, page, pageId), "publish");
    page.dispose();
  }

  private async visit<T>(room: string, what: string, work: () => Promise<T> | T): Promise<T> {
    this.visits.push({ room, what });
    this.open++;
    this.maxOpen = Math.max(this.maxOpen, this.open);
    try {
      return await work();
    } finally {
      this.open--;
    }
  }

  private async onPage<T>(pageId: string, what: string, work: (page: CanvasDoc) => T | Promise<T>): Promise<T> {
    return this.visit(`page:${pageId}`, what, async () => {
      const page = this.open_(pageId);
      try {
        catchUpRenames(page);
        return await work(page);
      } finally {
        page.dispose();
        this.publish(pageId);
      }
    });
  }

  /** Where each node is, as the shell's index has it. */
  locate(ids: string[]): Map<string, string> {
    const out = new Map<string, string>();
    for (const page of this.shell.pages())
      for (const id of ids) if (!out.has(id) && this.pages.get(page.id)?.getMap("nodes").has(id)) out.set(id, page.id);
    return out;
  }

  host(origin: ChangeOrigin = { userId: "agent:key1", agent: true }): PagedHost & {
    commentContext(pageId: string, nodeIds: string[]): Promise<CommentRead>;
  } {
    return {
      shell: {
        outline: () =>
          this.visit("shell", "outline", () => {
            const pageMeta = Object.fromEntries(
              this.shell.pages().flatMap((page) => {
                const meta = this.shell.pageMeta(page.id);
                return meta ? [[page.id, meta]] : [];
              }),
            );
            return { pages: this.shell.pages(), pageMeta };
          }),
        locate: (ids) => this.visit("shell", "locate", () => this.locate(ids)),
        textPages: (prefix) =>
          this.visit("shell", "textPages", () =>
            this.shell
              .pages()
              .map((page) => page.id)
              .filter((pageId) =>
                Array.from(this.pages.get(pageId)?.getMap<Y.Map<unknown>>("nodes").values() ?? []).some((map) =>
                  String(map.get("text") ?? "")
                    .toLowerCase()
                    .startsWith(prefix.toLowerCase()),
                ),
              ),
          ),
        mcp: (call: McpRoomCall) => this.visit("shell", call.tool, () => runShellMcp(this.shell, call)),
        working: async (_agent, pageId, touched, release) => {
          this.worked.push({ pageId, touched, release });
        },
        pendingMoves: async (ids) =>
          new Map(
            ids.flatMap((id) => (this.moves.has(id) ? [[id, this.moves.get(id) as { from: string; to: string }]] : [])),
          ),
        noteMoves: async (ids, from, to) => {
          for (const id of ids) this.moves.set(id, { from, to });
        },
        clearMoves: async (ids) => {
          for (const id of ids) this.moves.delete(id);
        },
      },
      page: (pageId) => ({
        mcp: (call) => this.onPage(pageId, call.tool, (page): Promise<RoomOutcome> => runPageMcp(page, call, {})),
        takeForMove: (nodeId) => this.onPage(pageId, "takeForMove", (page) => takeForMove(page, nodeId)),
        receiveMove: (nodes: NodeData[], target) =>
          this.onPage(pageId, "receiveMove", (page) => receiveMove(page, nodes, target, origin)),
        releaseMove: (ids) =>
          this.onPage(pageId, "releaseMove", (page) => {
            if (this.failNextRelease) {
              this.failNextRelease = false;
              throw new Error("The room went away.");
            }
            return releaseMove(page, ids, origin);
          }),
        copyForDuplicate: (nodeId) => this.onPage(pageId, "copyForDuplicate", (page) => copyForDuplicate(page, nodeId)),
        receiveDuplicate: (opId, copy, parentId) =>
          this.onPage(pageId, "receiveDuplicate", (page) => {
            let done = this.duplicates.get(pageId);
            if (!done) {
              done = new Map();
              this.duplicates.set(pageId, done);
            }
            const store = done;
            return receiveDuplicate(page, opId, copy, parentId, origin, {
              get: (id) => store.get(id) ?? null,
              set: (id, made) => store.set(id, made),
            });
          }),
      }),
      commentContext: (pageId, nodeIds) =>
        this.onPage(pageId, "commentContext", (page) => {
          const read = pageCommentContext(page, nodeIds);
          return { nodes: read.nodes, touched: read.touched };
        }),
    };
  }

  /** Detaching on one page, as convex/docOps.ts detach does each page. */
  detachOn(pageId: string, refs: string[]): Promise<number> {
    return this.onPage(pageId, "detachRefs", (page) => detachRefs(page, refs, { userId: "user1" }));
  }

  /** Restoring one page, as convex/docOps.ts restoreFileVersion does each page. */
  restoreOn(pageId: string, nodes: NodeData[]): Promise<number> {
    return this.onPage(pageId, "restorePage", (page) => restorePageNodes(page, nodes, { userId: "user1" }));
  }
}
