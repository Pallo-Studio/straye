import { v } from "convex/values";
import { WORKING_MS } from "../src/lib/server/mcp/working";
import { SEARCH_LIMIT } from "../src/lib/server/page-index";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, query } from "./_generated/server";
import { publicFunction } from "./lib/access";
import { canEdit } from "./lib/roomToken";
import { syncAccess } from "./lib/syncAccess";

// The rows the server-side doc operations (docOps.ts) read and write besides the docs themselves: the pass check
// for the browser's actions, search in file, which pages hold a text, duplicates done once, an agent's working
// indicator, and moves between pages part way through.

/** A room pass checked for an action (actions have no db): who it is, in which file, and whether they may edit. */
export const access = internalQuery({
  args: { pass: v.string() },
  returns: v.object({ fileId: v.id("files"), userId: v.string(), editor: v.boolean() }),
  handler: async (ctx, { pass }) => {
    const found = await syncAccess(ctx, pass);
    return { fileId: found.fileId, userId: found.claims.userId, editor: canEdit(found.claims.role) };
  },
});

const hit = v.object({ nodeId: v.string(), pageId: v.string(), name: v.string(), text: v.string() });

/**
 * Search in file: layer names and text across every page, from the node index, so the browser finds layers on pages
 * it hasn't loaded (src/editor/panels/search-panel.tsx). The browser drops hits on pages the file no longer has.
 */
export const search = publicFunction(
  query({
    args: { pass: v.string(), q: v.string(), limit: v.optional(v.number()) },
    returns: v.array(hit),
    handler: async (ctx, { pass, q, limit }) => {
      const found = await syncAccess(ctx, pass);
      const clean = q.trim().slice(0, 100).toLowerCase();
      if (!clean) return [];
      const take = Math.min(Math.max(1, Math.floor(limit ?? SEARCH_LIMIT)), SEARCH_LIMIT);
      const rows = await ctx.db
        .query("nodeIndex")
        .withSearchIndex("search", (s) => s.search("haystack", clean).eq("fileId", found.fileId))
        .take(take);
      return rows.map((row) => ({ nodeId: row.nodeId, pageId: row.pageId, name: row.name, text: row.text }));
    },
  }),
);

/** The most rows textPages reads; past it, it can't say which pages to skip. */
const TEXT_PAGES_ROWS = 1000;

/**
 * Pages with a text that starts with `prefix` (find_nodes over the whole file skips the rest), or null when the
 * index can't say: a prefix with no word in it, or more candidates than it reads.
 */
export const textPages = internalQuery({
  args: { fileId: v.id("files"), prefix: v.string() },
  returns: v.union(v.null(), v.array(v.string())),
  handler: async (ctx, { fileId, prefix }) => {
    const clean = prefix.slice(0, 100).toLowerCase();
    if (!/[a-z0-9]/.test(clean)) return null;
    const rows = await ctx.db
      .query("nodeIndex")
      .withSearchIndex("search", (s) => s.search("haystack", clean).eq("fileId", fileId))
      .take(TEXT_PAGES_ROWS);
    if (rows.length === TEXT_PAGES_ROWS) return null;
    return [...new Set(rows.filter((row) => row.text.toLowerCase().startsWith(clean)).map((row) => row.pageId))];
  },
});

// ---- Operations done once (duplicates between pages, by op id) ----

export const once = internalQuery({
  args: { fileId: v.id("files"), doc: v.string(), key: v.string() },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { fileId, doc, key }) => {
    const row = await ctx.db
      .query("docOnce")
      .withIndex("by_key", (q) => q.eq("fileId", fileId).eq("doc", doc).eq("key", key))
      .unique();
    return typeof row?.result === "string" ? row.result : null;
  },
});

export const setOnce = internalMutation({
  args: { fileId: v.id("files"), doc: v.string(), key: v.string(), result: v.string() },
  returns: v.null(),
  handler: async (ctx, { fileId, doc, key, result }) => {
    const row = await ctx.db
      .query("docOnce")
      .withIndex("by_key", (q) => q.eq("fileId", fileId).eq("doc", doc).eq("key", key))
      .unique();
    if (row) await ctx.db.patch(row._id, { result });
    else await ctx.db.insert("docOnce", { fileId, doc, key, result });
    return null;
  },
});

// ---- An agent's working indicator (src/lib/server/mcp/working.ts) ----

/**
 * After a tool call: the artboards it touched join the agent's indicator, which lasts WORKING_MS from the last touch,
 * and the ones it finished leave it. The indicator names the page touched last, so browsers on another page still
 * show the work there (src/editor/page-work.ts). One row per agent and file (live.ts list reads them).
 *
 * An agent calls tools several times a second, often two at once, and every call lands here. So the row is written
 * only when what browsers see changes (its frames, page or name) or its expiry needs pushing out: a touch sets the
 * expiry WORKING_REFRESH_MS past WORKING_MS, and touches until it is that close again only read the row. Read-only
 * calls can't conflict with each other, where writing on every call made concurrent calls for one agent conflict.
 * One expiry job per row (expireWorking reschedules itself while the agent keeps working) rather than one per call,
 * each of which ran 40 seconds later reading the row the agent was still writing.
 */
export const working = internalMutation({
  args: {
    fileId: v.id("files"),
    agent: v.object({ keyId: v.string(), name: v.string() }),
    pageId: v.union(v.null(), v.string()),
    touched: v.array(v.string()),
    release: v.optional(v.union(v.literal("all"), v.array(v.string()))),
  },
  returns: v.null(),
  handler: async (ctx, { fileId, agent, pageId, touched, release }) => {
    if (!touched.length && !release) return null;
    const now = Date.now();
    const row = await ctx.db
      .query("agentPresence")
      .withIndex("by_key", (q) => q.eq("fileId", fileId).eq("keyId", agent.keyId))
      .unique();
    const alive = row && row.expiresAt > now ? row : null;
    const live = alive?.nodeIds ?? [];
    const gone = release === "all" ? null : new Set(release ?? []);
    const nodeIds = gone ? [...new Set([...live, ...touched])].filter((id) => !gone.has(id)).slice(-200) : [];
    if (!nodeIds.length) {
      if (row) await ctx.db.delete(row._id);
      return null;
    }
    const nextPage = (touched.length ? pageId : null) ?? row?.pageId ?? pageId ?? "";
    const unchanged =
      !!alive && alive.name === agent.name && alive.pageId === nextPage && sameIds(alive.nodeIds, nodeIds);
    // Still lasting WORKING_MS from now: nothing to write.
    if (unchanged && (!touched.length || alive.expiresAt >= now + WORKING_MS)) return null;
    const expiresAt = touched.length ? now + WORKING_MS + WORKING_REFRESH_MS : (alive?.expiresAt ?? now + WORKING_MS);
    const fields = { name: agent.name, pageId: nextPage, nodeIds, expiresAt };
    if (row) await ctx.db.patch(row._id, fields);
    else await ctx.db.insert("agentPresence", { fileId, keyId: agent.keyId, ...fields });
    // Gone on time, rather than at the next minute's sweep (live.ts expireAgents). A row already there has its job.
    if (!row)
      await ctx.scheduler.runAt(expiresAt + 50, internal.docOpsData.expireWorking, { fileId, keyId: agent.keyId });
    return null;
  },
});

/** How far past WORKING_MS a touch sets the expiry, so the touches in between don't write. */
export const WORKING_REFRESH_MS = 5_000;

function sameIds(a: string[], b: string[]) {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** Drops an agent's indicator once it has run out, or comes back when it will have (one job per row). */
export const expireWorking = internalMutation({
  args: { fileId: v.id("files"), keyId: v.string() },
  returns: v.null(),
  handler: async (ctx, { fileId, keyId }) => {
    const row = await ctx.db
      .query("agentPresence")
      .withIndex("by_key", (q) => q.eq("fileId", fileId).eq("keyId", keyId))
      .unique();
    if (!row) return null;
    if (row.expiresAt <= Date.now()) await ctx.db.delete(row._id);
    else await ctx.scheduler.runAt(row.expiresAt + 50, internal.docOpsData.expireWorking, { fileId, keyId });
    return null;
  },
});

// ---- Moves between pages begun and not yet finished (paged-mcp.ts moveNodes) ----

const move = v.object({ nodeId: v.string(), from: v.string(), to: v.string() });

export const pendingMoves = internalQuery({
  args: { fileId: v.id("files"), nodeIds: v.array(v.string()) },
  returns: v.array(move),
  handler: async (ctx, { fileId, nodeIds }) => {
    const out = [];
    for (const nodeId of nodeIds.slice(0, 2000)) {
      const row = await ctx.db
        .query("pendingMoves")
        .withIndex("by_node", (q) => q.eq("fileId", fileId).eq("nodeId", nodeId))
        .first();
      if (row) out.push({ nodeId, from: row.fromPage, to: row.toPage });
    }
    return out;
  },
});

export const noteMoves = internalMutation({
  args: { fileId: v.id("files"), nodeIds: v.array(v.string()), from: v.string(), to: v.string() },
  returns: v.null(),
  handler: async (ctx, { fileId, nodeIds, from, to }) => {
    for (const nodeId of nodeIds) {
      const row = await ctx.db
        .query("pendingMoves")
        .withIndex("by_node", (q) => q.eq("fileId", fileId).eq("nodeId", nodeId))
        .first();
      if (row) await ctx.db.patch(row._id, { fromPage: from, toPage: to });
      else await ctx.db.insert("pendingMoves", { fileId, nodeId, fromPage: from, toPage: to });
    }
    return null;
  },
});

export const clearMoves = internalMutation({
  args: { fileId: v.id("files"), nodeIds: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, { fileId, nodeIds }) => {
    for (const nodeId of nodeIds) {
      const rows = await ctx.db
        .query("pendingMoves")
        .withIndex("by_node", (q) => q.eq("fileId", fileId).eq("nodeId", nodeId))
        .collect();
      for (const row of rows) await ctx.db.delete(row._id);
    }
    return null;
  },
});

// ---- Versions named on purpose ----

/** The edits since the last version, taken for a version named now (as the autosave takes them, syncWork.ts). */
export const takeEditors = internalMutation({
  args: { fileId: v.id("files") },
  returns: v.array(v.object({ userId: v.string(), edits: v.number() })),
  handler: async (ctx, { fileId }) => {
    const row = await ctx.db
      .query("fileActivity")
      .withIndex("by_file", (q) => q.eq("fileId", fileId))
      .unique();
    if (!row) return [];
    await ctx.db.patch(row._id, { editors: {}, autosaveAt: undefined, firstEditAt: undefined });
    return Object.entries(row.editors).map(([userId, edits]) => ({ userId, edits }));
  },
});
