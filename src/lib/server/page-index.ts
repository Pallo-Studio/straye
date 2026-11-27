// The shell's indexes of a paged file (file-shell.ts): which page each node is on (node_pages) and what search reads
// (search). Neither is synced to browsers: they live in the shell's SQLite, and each page's room keeps its own rows
// up to date when it publishes (page-room.ts). Pure, so the diffs are tested without Cloudflare.

/** Text kept per node for search; longer text is cut. */
export const SEARCH_TEXT_CHARS = 500;
/** Search answers at most this many nodes. */
export const SEARCH_LIMIT = 50;

export type SearchRow = { nodeId: string; name: string; text: string };

/** What search keeps of a node: its layer name and, for text, its words. */
export function searchRowOf(node: { id: string; name?: string; text?: string }): SearchRow {
  return {
    nodeId: node.id,
    name: (node.name ?? "").slice(0, 200),
    text: (node.text ?? "").slice(0, SEARCH_TEXT_CHARS),
  };
}

/**
 * A page's rows for the shell: every node's (`full`, after the room loaded its doc and so lost track of what
 * changed), or only the changed ones, with the ids that left the page.
 */
export type IndexDiff = { full: boolean; rows: SearchRow[]; removed: string[] };

type StoredNode = { id: string; name?: string; text?: string; pageId?: string };

/**
 * The rows a page's room sends for `changed` node ids ("all" for every node). A changed id the page no longer holds
 * (deleted, or moved to another page) is removed.
 */
export function indexDiff(
  changed: Iterable<string> | "all",
  page: { pageId: string; read: (id: string) => StoredNode | null; ids: () => Iterable<string> },
): IndexDiff {
  if (changed === "all") {
    const rows: SearchRow[] = [];
    for (const id of page.ids()) {
      const node = page.read(id);
      if (node && (node.pageId ?? page.pageId) === page.pageId) rows.push(searchRowOf(node));
    }
    return { full: true, rows, removed: [] };
  }
  const rows: SearchRow[] = [];
  const removed: string[] = [];
  for (const id of new Set(changed)) {
    const node = page.read(id);
    if (node && (node.pageId ?? page.pageId) === page.pageId) rows.push(searchRowOf(node));
    else removed.push(id);
  }
  return { full: false, rows, removed };
}

/** What the shell already holds for a node: its page (node_pages) and its search row, null when it has none. */
export type StoredIndexRow = { pageId: string; name: string | null; text: string | null };

/**
 * The writes that bring node_pages and search in line with a page's diff, given what the shell holds now: for a full
 * diff, every node it has on this page (and any of the diff's nodes found elsewhere); else the diff's own nodes.
 *
 * Only what differs is written. Cloudflare bills every row a Durable Object writes, index entries included, and a
 * page's room sends a full diff each time it loads its doc, which an MCP call on a page nobody has open does on every
 * call. Clearing the page and writing every node back cost about eight billed rows a node per publish (two tables,
 * each with a page index), so agents editing a 7,500-layer page wrote over 40 million rows an hour on 2026-11-25. A
 * publish of a page that hasn't changed now writes nothing.
 *
 * - `pages`: nodes whose node_pages row is missing or names another page.
 * - `search`: nodes whose search row is missing, on another page, or has another name or text.
 * - `remove`: nodes the shell has on this page that it no longer holds: for a full diff, every stored one the diff
 *   leaves out; else the removed ones still stored on this page (a node moved to another page may already be
 *   published there, and stays).
 */
export function indexPlan(
  pageId: string,
  diff: IndexDiff,
  stored: ReadonlyMap<string, StoredIndexRow>,
): { pages: string[]; search: SearchRow[]; remove: string[] } {
  const pages: string[] = [];
  const search: SearchRow[] = [];
  const kept = new Set<string>();
  for (const row of diff.rows) {
    kept.add(row.nodeId);
    const now = stored.get(row.nodeId);
    const here = now?.pageId === pageId;
    if (!here) pages.push(row.nodeId);
    if (!here || now?.name !== row.name || now?.text !== row.text) search.push(row);
  }
  const remove = diff.full
    ? [...stored].filter(([id, row]) => row.pageId === pageId && !kept.has(id)).map(([id]) => id)
    : [...new Set(diff.removed)].filter((id) => !kept.has(id) && stored.get(id)?.pageId === pageId);
  return { pages, search, remove };
}

/** A LIKE pattern matching `query` anywhere, with LIKE's own characters escaped (ESCAPE '\'). Null for nothing. */
export function likePattern(query: string): string | null {
  const clean = query.trim().slice(0, 100);
  if (!clean) return null;
  return `%${clean.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** Splits `items` into runs of `size`, for SQL statements with one bound value per item. */
export function batches<T>(items: readonly T[], size = 100): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
