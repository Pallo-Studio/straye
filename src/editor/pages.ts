import { detachInstancesOf, mainIdsUnder, moveToPage } from "@straye/doc";
import type { EditorStore } from "./store";

// Changes that reach past one page, for both ways a file is stored. A whole-file doc makes them in one transaction.
// A paged file (packages/doc shell.ts) keeps its page list in the shell and each page's layers in that page's own
// doc, so these load the pages they touch (store.loadPage) and write each doc in turn; the undo coordinator
// (undo.ts) still makes them one step when they land together.

/**
 * Deletes a page. A paged file only takes it off the shell's list: its room keeps the layers (the shell marks it
 * gone, file-shell.ts), so undo puts the page back whole within the session. The last page can't go.
 */
export function deletePage(store: EditorStore, pageId: string) {
  const shell = store.shell;
  store.checkpoint();
  if (!shell) store.edit((doc) => doc.deletePage(pageId));
  else
    store.edit(() => {
      const at = shell.pagesArray.toArray().findIndex((page) => page.get("id") === pageId);
      if (at === -1) return;
      if (shell.pagesArray.length <= 1) throw new Error("A file needs at least one page.");
      shell.pagesArray.delete(at, 1);
    });
  store.checkpoint();
}

/** Duplicates a page right after it, with copies of its layers, and opens the copy. */
export async function duplicatePage(store: EditorStore, pageId: string, index: number) {
  const name = store.pages().find((page) => page.id === pageId)?.name ?? "Page";
  if (!store.shell) {
    const id = store.edit((doc) => doc.createPage(`${name} copy`, { index }));
    if (!id) return;
    // Duplicating a page copies its top-level nodes, with their trees.
    store.edit((doc) => {
      const specs = doc.childIds(null, pageId).map((nodeId) => doc.toSpec(nodeId));
      doc.insertSpecs(specs, { parentId: null, pageId: id });
    });
    store.setPage(id);
    return;
  }
  // The original is read from its own doc and the copy written into the new page's.
  const source = await store.loadPage(pageId).catch((error: unknown) => store.onError?.(error));
  if (!source) return;
  const specs = source.childIds(null, pageId).map((nodeId) => source.toSpec(nodeId));
  const id = store.edit((doc) => doc.createPage(`${name} copy`, { index }));
  if (!id) return;
  store.setPage(id);
  if (!specs.length) return;
  const target = await store.loadPage(id).catch((error: unknown) => store.onError?.(error));
  if (!target) return;
  store.editAcross(() => target.transact(() => target.insertSpecs(specs, { parentId: null, pageId: id })));
}

/**
 * Moves layers to another page, keeping their ids. A paged file writes the target page first and deletes from this
 * one after (paged.ts moveToPage), so a move cut short never loses layers and doing it again finishes it.
 */
export async function moveNodesToPage(store: EditorStore, ids: string[], pageId: string) {
  if (!ids.length || pageId === store.view.pageId) return;
  if (!store.shell) {
    store.checkpoint();
    store.edit((doc) => doc.moveNodes(ids, { parentId: null, pageId }));
    store.checkpoint();
    return;
  }
  const from = store.view.pageId;
  const source = store.doc;
  const target = await store.loadPage(pageId).catch((error: unknown) => store.onError?.(error));
  if (!target || store.view.pageId !== from || store.doc !== source) return;
  store.checkpoint();
  const moved = store.editAcross(() => moveToPage(source, target, ids));
  store.checkpoint();
  if (moved?.length) {
    store.select([]);
    store.notify?.(`Moved ${moved.length === 1 ? "1 layer" : `${moved.length} layers`} to ${pageName(store, pageId)}.`);
  }
}

function pageName(store: EditorStore, pageId: string) {
  return store.pages().find((page) => page.id === pageId)?.name ?? "the page";
}

/**
 * The other pages with instances of mains in `ids` (and under them), from each page's meta: a paged file has to
 * detach those before the mains go, as a whole-file doc does in one transaction. Empty for a whole-file doc.
 */
export function pagesUsingMains(store: EditorStore, ids: string[]): string[] {
  const shell = store.shell;
  if (!shell) return [];
  const mains = mainIdsUnder(store.doc, store.doc.roots(ids));
  return mains.length ? shell.pagesUsing(mains).filter((pageId) => pageId !== store.view.pageId) : [];
}

/**
 * Before a library is applied (components it dropped) or removed (all of them) in a paged file: every other page
 * with instances of `refs` (the shell's page meta says which) detaches them while the shell still has the library to
 * draw them from, so each keeps what it showed, as the open page does inside applyLibrary and removeLibrary. Pages
 * this browser has loaded detach here, in the same undo order; the rest are detached by their rooms on the server,
 * one page room at a time (`detachOnServer`, POST /api/rooms/:fileId/detach). A whole-file doc needs none of this.
 */
export async function detachAcrossPages(
  store: EditorStore,
  refs: string[],
  detachOnServer: (pageIds: string[], refs: string[]) => Promise<void>,
): Promise<void> {
  const shell = store.shell;
  if (!shell || !refs.length) return;
  const pages = shell.pagesUsing(refs).filter((pageId) => pageId !== store.view.pageId);
  if (!pages.length) return;
  const loaded = new Map(store.otherLoadedPages().map((page) => [page.pageId, page.doc]));
  for (const pageId of pages) {
    const doc = loaded.get(pageId);
    if (doc) store.editAcross(() => detachInstancesOf(doc, refs));
  }
  const rest = pages.filter((pageId) => !loaded.has(pageId));
  if (rest.length) await detachOnServer(rest, refs);
}

/**
 * Deletes layers holding mains that other pages of a paged file use: each of those pages is loaded and detaches its
 * instances first (so each keeps what it showed, paged.ts detachInstancesOf), one page at a time, then the layers go
 * here. When a page can't be loaded the layers stay (pages already done keep their detached instances, which look
 * just as they did).
 */
export async function deleteWithMains(store: EditorStore, ids: string[]) {
  const source = store.doc;
  const mains = mainIdsUnder(source, source.roots(ids));
  try {
    for (const pageId of pagesUsingMains(store, ids)) {
      const doc = await store.loadPage(pageId);
      if (store.doc !== source) return;
      store.editAcross(() => detachInstancesOf(doc, mains));
    }
  } catch (error) {
    store.onError?.(error);
    return;
  }
  if (store.doc !== source) return;
  store.edit((doc) => doc.deleteNodes(ids));
  store.checkpoint();
  store.select([]);
}
