import { CanvasDoc, catchUpRenames, type PageMeta, ShellDoc } from "@straye/doc";
import * as Y from "yjs";
import type { McpRoomCall } from "../../../src/lib/server/mcp/room-rpc";
import { outlineTextInWorker } from "../../../src/lib/server/mcp/text-fonts";
import type { ToolHost } from "../../../src/lib/server/mcp/tools";
import { pageCommentContext, runPageMcp, runShellMcp } from "../../../src/lib/server/page-ops";
import { fromBase64, type Service, toBase64 } from "./service";

// The tools' host on the person's own machine (src/lib/server/mcp/tools.ts ToolHost). The doc ops agents call most
// (reading the outline, every shell and page tool, comment context) load the file's docs from the service, run the
// same functions the cloud runs (src/lib/server/page-ops.ts), and push back what changed as one Yjs update per doc.
// The rest go to the service: moving and copying across pages and render pages (docOp), stored images, and the ops
// on file and team data (convex/mcp.ts). The renderer is the cloud's, so tools that draw are sent there whole
// (index.ts).

const SHELL = "shell";
const LOAD = Symbol("load");

/** A doc read from the service, collecting the updates made to it since. */
type LocalDoc = { name: string; ydoc: Y.Doc; made: Uint8Array[] };

async function load(svc: Service, fileId: string, name: string): Promise<LocalDoc> {
  const { state } = await svc.request<{ state: string }>({ type: "read", fileId, doc: name });
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, fromBase64(state), LOAD);
  const made: Uint8Array[] = [];
  ydoc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== LOAD) made.push(update);
  });
  return { name, ydoc, made };
}

/** Pushes what changed in each doc; the service credits it to the key's agent. */
async function save(svc: Service, fileId: string, docs: LocalDoc[]): Promise<number> {
  let saved = 0;
  for (const doc of docs) {
    if (!doc.made.length) continue;
    const update = doc.made.length === 1 ? (doc.made[0] as Uint8Array) : Y.mergeUpdates(doc.made);
    await svc.request({ type: "push", fileId, doc: doc.name, update: toBase64(update) });
    doc.made.length = 0;
    saved += 1;
  }
  return saved;
}

const PAGE_ID = /^[\w-]{1,64}$/;

/**
 * Runs `work` on one page opened on the file's shell. When it changed either doc, the changes go back, then the page
 * is published into the shell and the node index (as the cloud does right after a write), so the next call finds
 * what this one made. Catching up on token renames alone writes nothing: it rides along with a real change, or is
 * left to the next editor, so a read never needs write access.
 */
async function onPage<T>(
  svc: Service,
  fileId: string,
  pageId: unknown,
  work: (page: CanvasDoc) => T | Promise<T>,
): Promise<T> {
  if (typeof pageId !== "string" || !PAGE_ID.test(pageId))
    throw new Error(`That isn't a page of this file: ${String(pageId)}`);
  const [shell, loaded] = await Promise.all([load(svc, fileId, SHELL), load(svc, fileId, pageId)]);
  const page = new CanvasDoc(loaded.ydoc, { shell: new ShellDoc(shell.ydoc), pageId, origin: "renames" });
  try {
    catchUpRenames(page);
    const before = shell.made.length + loaded.made.length;
    const result = await work(page);
    if (shell.made.length + loaded.made.length > before) {
      await save(svc, fileId, [shell, loaded]);
      await svc.request({ type: "publish", fileId, pageId });
    }
    return result;
  } finally {
    page.dispose();
    shell.ydoc.destroy();
    loaded.ydoc.destroy();
  }
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** The doc ops that run here; every other op goes to the service. */
const LOCAL_OPS: Record<string, (svc: Service, fileId: string, args: Record<string, unknown>) => Promise<unknown>> = {
  async outline(svc, fileId) {
    const shell = await load(svc, fileId, SHELL);
    const doc = new ShellDoc(shell.ydoc);
    const pageMeta: Record<string, PageMeta> = {};
    for (const page of doc.pages()) {
      const meta = doc.pageMeta(page.id);
      if (meta) pageMeta[page.id] = meta;
    }
    shell.ydoc.destroy();
    return { pages: doc.pages(), pageMeta };
  },

  async shellMcp(svc, fileId, args) {
    const shell = await load(svc, fileId, SHELL);
    try {
      const outcome = await runShellMcp(new ShellDoc(shell.ydoc), args.call as McpRoomCall);
      await save(svc, fileId, [shell]);
      return outcome;
    } finally {
      shell.ydoc.destroy();
    }
  },

  async pageMcp(svc, fileId, args) {
    const call = args.call as McpRoomCall;
    return onPage(svc, fileId, args.pageId, (page) =>
      runPageMcp(page, call, {
        outlineText: async (doc, id) =>
          outlineTextInWorker(doc, id, {
            teamFonts: await svc.request({ type: "fonts", fileId }),
            // Team font files by their public URL (fonts are capability URLs, like images): this process doesn't
            // know the deployment's asset origins, so it can't turn the URL into a storage key.
            readUrl: async (url) => {
              const response = await fetch(url);
              return response.ok ? await response.arrayBuffer() : null;
            },
          }),
      }),
    );
  },

  async commentContext(svc, fileId, args) {
    return onPage(svc, fileId, args.pageId, (page) => {
      const read = pageCommentContext(page, strings(args.nodeIds));
      return { nodes: read.nodes, touched: read.touched };
    });
  },
};

export function localHost(svc: Service, appOrigin: string): ToolHost {
  return {
    op: (op, args) => svc.request({ type: "op", op, args }),
    async docOp<T>(fileId: string, op: string, args: Record<string, unknown>): Promise<T> {
      // Arguments and answers go through JSON either way, as on the service.
      const plain = JSON.parse(JSON.stringify(args)) as Record<string, unknown>;
      const local = LOCAL_OPS[op];
      const result = local
        ? await local(svc, fileId, plain)
        : await svc.request({ type: "docOp", fileId, op, args: plain });
      return JSON.parse(JSON.stringify(result ?? null)) as T;
    },
    storeImage: (fileId, _keyId, dataUrl) => svc.request({ type: "storeImage", fileId, dataUrl }),
    async storeAsset() {
      throw new Error("Storing files runs in the cloud.");
    },
    async storeExport() {
      throw new Error("Exports run in the cloud.");
    },
    async readAsset(url) {
      const found = await svc.request<{ bytes: string; contentType: string } | "missing" | null>({
        type: "readAsset",
        url,
      });
      if (!found || found === "missing") return found;
      return { bytes: fromBase64(found.bytes), contentType: found.contentType };
    },
    renderer: null,
    appOrigin,
    siteOrigin: svc.url,
  };
}
