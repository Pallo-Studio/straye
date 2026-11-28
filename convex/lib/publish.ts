import { applyPublication, CanvasDoc, catchUpRenames, pagePublication, ShellDoc } from "@straye/doc";
import { indexDiff, indexPlan, type StoredIndexRow } from "../../src/lib/server/page-index";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { type LoadedDoc, saveDocs } from "./docLoad";

// Publishing a page into its file's shell (its meta, mains and node index), without Node: the sweep's publish
// (docWork.ts), the cloud MCP's doc ops (docOps.ts) and the local MCP server's writes (lib/mcpLocalHttp.ts) share it.

/** A page opened on its file's shell, as the editor and the MCP tools see it. */
export function openPage(shell: LoadedDoc, page: LoadedDoc, origin: unknown = "renames"): CanvasDoc {
  return new CanvasDoc(page.ydoc, { shell: new ShellDoc(shell.ydoc), pageId: page.doc, origin });
}

async function storedIndex(ctx: ActionCtx, fileId: Id<"files">, pageId: string) {
  const stored = new Map<string, StoredIndexRow>();
  let cursor: string | null = null;
  do {
    const page: { rows: { nodeId: string; pageId: string; name: string; text: string }[]; cursor: string | null } =
      await ctx.runQuery(internal.docStore.readIndex, { fileId, pageId, cursor });
    for (const row of page.rows) stored.set(row.nodeId, { pageId: row.pageId, name: row.name, text: row.text });
    cursor = page.cursor;
  } while (cursor);
  return stored;
}

/**
 * Publishes a page already loaded with its shell (publish, and the MCP tools right after they write, docOps.ts), so
 * the shell's meta and the node index are current before the agent's next call.
 */
export async function publishLoaded(
  ctx: ActionCtx,
  fileId: Id<"files">,
  shell: LoadedDoc,
  pageLoaded: LoadedDoc,
): Promise<{ published: boolean; indexWrites: number }> {
  const pageId = pageLoaded.doc;
  const shellDoc = new ShellDoc(shell.ydoc);
  if (!shellDoc.pages().some((page) => page.id === pageId)) return { published: false, indexWrites: 0 };
  const page = openPage(shell, pageLoaded);
  try {
    catchUpRenames(page);
    applyPublication(shellDoc, pageId, pagePublication(shellDoc, page, pageId), "publish");
    await saveDocs(ctx, fileId, [shell, pageLoaded], { by: "system", quiet: true });

    const diff = indexDiff("all", { pageId, read: (id) => page.rawNode(id), ids: () => page.nodesMap.keys() });
    const plan = indexPlan(pageId, diff, await storedIndex(ctx, fileId, pageId));
    const rows = new Map(diff.rows.map((row) => [row.nodeId, row]));
    const upsert = [
      ...new Map(
        [...plan.pages.map((id) => rows.get(id)), ...plan.search].flatMap((row) => (row ? [[row.nodeId, row]] : [])),
      ).values(),
    ].map((row) => ({ nodeId: row.nodeId, name: row.name, text: row.text }));
    for (let at = 0; at < Math.max(upsert.length, plan.remove.length); at += 500) {
      await ctx.runMutation(internal.docStore.writeIndex, {
        fileId,
        pageId,
        upsert: upsert.slice(at, at + 500),
        remove: plan.remove.slice(at, at + 500),
      });
    }
    return { published: true, indexWrites: upsert.length + plan.remove.length };
  } finally {
    page.dispose();
  }
}
