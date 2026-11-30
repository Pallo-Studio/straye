import { CanvasDoc, catchUpRenames, type PageMeta, ShellDoc } from "@straye/doc";
import * as Y from "yjs";
import { pageCommentContext, runPageMcp, runShellMcp } from "../page-ops";
import type { McpRoomCall, RenderFont } from "./room-rpc";
import { outlineTextInWorker } from "./text-fonts";

// The doc ops agents call most (reading the outline, every shell and page tool, comment context), run wherever the
// tools run: they load the file's docs through `DocIO`, run the same functions the editor's rooms run
// (src/lib/server/page-ops.ts), and push back what changed as one Yjs update per doc. Two hosts use this: the local
// MCP server on someone's machine (packages/cli, DocIO over HTTP) and the cloud MCP server in Convex's default
// runtime (convex/lib/mcpCloud.ts, DocIO in-process). Every other doc op goes to `remote`.

/** How a host reads and writes a file's docs. Each call is checked against the caller's access to the file. */
export type DocIO = {
  /** A doc's whole state as one Yjs update. */
  read(fileId: string, doc: string): Promise<Uint8Array>;
  /**
   * The doc itself, where the host runs next to the store and keeps it for the call: no copy is made (applying
   * updates is the costly part of a call), the host changes it in place and never destroys it.
   */
  readDoc?(fileId: string, doc: string): Promise<Y.Doc>;
  /** Appends what changed, credited to the caller's agent. */
  push(fileId: string, doc: string, update: Uint8Array): Promise<void>;
  /** Publishes a page into its shell and the node index, as the cloud does right after a write. */
  publish(fileId: string, pageId: string): Promise<unknown>;
  /** The file's team fonts, for outlining text. */
  fonts(fileId: string): Promise<RenderFont[]>;
  /** A doc op this module doesn't run (moves and copies across pages, render pages, bookkeeping). */
  remote(fileId: string, op: string, args: Record<string, unknown>): Promise<unknown>;
};

const SHELL = "shell";
const LOAD = Symbol("load");

/** A loaded doc, collecting the updates made to it since. `kept`: the IO keeps it, so it isn't destroyed here. */
type HostDoc = { name: string; ydoc: Y.Doc; made: Uint8Array[]; kept: boolean; stop: () => void };

async function load(io: DocIO, fileId: string, name: string): Promise<HostDoc> {
  const kept = Boolean(io.readDoc);
  let ydoc: Y.Doc;
  if (io.readDoc) ydoc = await io.readDoc(fileId, name);
  else {
    ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, await io.read(fileId, name), LOAD);
  }
  const made: Uint8Array[] = [];
  const collect = (update: Uint8Array, origin: unknown) => {
    if (origin !== LOAD) made.push(update);
  };
  ydoc.on("update", collect);
  return { name, ydoc, made, kept, stop: () => ydoc.off("update", collect) };
}

/** Done with a doc: a kept one stops being watched, one of the host's own is destroyed. */
function release(doc: HostDoc) {
  if (doc.kept) doc.stop();
  else doc.ydoc.destroy();
}

async function save(io: DocIO, fileId: string, docs: HostDoc[]): Promise<number> {
  let saved = 0;
  for (const doc of docs) {
    if (!doc.made.length) continue;
    const update = doc.made.length === 1 ? (doc.made[0] as Uint8Array) : Y.mergeUpdates(doc.made);
    await io.push(fileId, doc.name, update);
    doc.made.length = 0;
    saved += 1;
  }
  return saved;
}

const PAGE_ID = /^[\w-]{1,64}$/;

/**
 * Runs `work` on one page opened on the file's shell. When it changed either doc, the changes go back, then the page
 * is published, so the next call finds what this one made. Catching up on token renames alone writes nothing: it
 * rides along with a real change, or is left to the next editor, so a read never needs write access.
 */
async function onPage<T>(
  io: DocIO,
  fileId: string,
  pageId: unknown,
  work: (page: CanvasDoc) => T | Promise<T>,
): Promise<T> {
  if (typeof pageId !== "string" || !PAGE_ID.test(pageId))
    throw new Error(`That isn't a page of this file: ${String(pageId)}`);
  const [shell, loaded] = await Promise.all([load(io, fileId, SHELL), load(io, fileId, pageId)]);
  const page = new CanvasDoc(loaded.ydoc, { shell: new ShellDoc(shell.ydoc), pageId, origin: "renames" });
  try {
    catchUpRenames(page);
    const before = shell.made.length + loaded.made.length;
    const result = await work(page);
    if (shell.made.length + loaded.made.length > before) {
      await save(io, fileId, [shell, loaded]);
      await io.publish(fileId, pageId);
    }
    return result;
  } finally {
    page.dispose();
    release(shell);
    release(loaded);
  }
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** The doc ops this module runs; every other op goes to `remote`. */
const HOST_OPS: Record<string, (io: DocIO, fileId: string, args: Record<string, unknown>) => Promise<unknown>> = {
  async outline(io, fileId) {
    const shell = await load(io, fileId, SHELL);
    const doc = new ShellDoc(shell.ydoc);
    const pageMeta: Record<string, PageMeta> = {};
    for (const page of doc.pages()) {
      const meta = doc.pageMeta(page.id);
      if (meta) pageMeta[page.id] = meta;
    }
    release(shell);
    return { pages: doc.pages(), pageMeta };
  },

  async shellMcp(io, fileId, args) {
    const shell = await load(io, fileId, SHELL);
    try {
      const outcome = await runShellMcp(new ShellDoc(shell.ydoc), args.call as McpRoomCall);
      await save(io, fileId, [shell]);
      return outcome;
    } finally {
      release(shell);
    }
  },

  async pageMcp(io, fileId, args) {
    const call = args.call as McpRoomCall;
    return onPage(io, fileId, args.pageId, (page) =>
      runPageMcp(page, call, {
        outlineText: async (doc, id) =>
          outlineTextInWorker(doc, id, {
            teamFonts: await io.fonts(fileId),
            // Team font files by their public URL (fonts are capability URLs, like images): the local server doesn't
            // know the deployment's asset origins, so it can't turn the URL into a storage key.
            readUrl: async (url) => {
              const response = await fetch(url);
              return response.ok ? await response.arrayBuffer() : null;
            },
          }),
      }),
    );
  },

  async commentContext(io, fileId, args) {
    return onPage(io, fileId, args.pageId, (page) => {
      const read = pageCommentContext(page, strings(args.nodeIds));
      return { nodes: read.nodes, touched: read.touched };
    });
  },
};

/** The doc ops this module runs itself. */
export const HOST_DOC_OPS = new Set(Object.keys(HOST_OPS));

/** A ToolHost's docOp: the common ops here, the rest through `io.remote`. Arguments and answers go through JSON. */
export function hostDocOp(io: DocIO) {
  return async <T>(fileId: string, op: string, args: Record<string, unknown>): Promise<T> => {
    const plain = JSON.parse(JSON.stringify(args)) as Record<string, unknown>;
    const here = HOST_OPS[op];
    const result = here ? await here(io, fileId, plain) : await io.remote(fileId, op, plain);
    return JSON.parse(JSON.stringify(result ?? null)) as T;
  };
}
