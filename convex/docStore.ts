import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { SNAPSHOT_CHUNK_BYTES, splitUpdate, UPDATES_PAGE } from "./lib/syncWire";

// The server's own reads and writes of docs, for Node actions (docWork.ts, compaction, MCP tools) that load a doc,
// change it with the same code the rooms used, and append what changed. lib/docLoad.ts puts these together.

const part = v.optional(v.object({ group: v.string(), index: v.number(), count: v.number() }));

/**
 * How many bytes one function reads from big rows (updates, chunks) before stopping. Convex allows 16 MiB per
 * function; row counts alone don't bound that when rows can be 900 KB each.
 */
export const READ_BYTES = 8_000_000;
/** How long after a compaction commits its folded rows are deleted. */
export const FOLD_GRACE_MS = 60_000;

/** Rows of a query, oldest first, until `maxRows` or `maxBytes` of data; `more` when it stopped early. */
export async function takeWithin<R extends { data?: ArrayBuffer }>(
  query: AsyncIterable<R>,
  maxRows: number,
  maxBytes: number,
): Promise<{ rows: R[]; more: boolean }> {
  const rows: R[] = [];
  let bytes = 0;
  for await (const row of query) {
    const size = row.data?.byteLength ?? 0;
    if (rows.length >= maxRows || (rows.length > 0 && bytes + size > maxBytes)) return { rows, more: true };
    rows.push(row);
    bytes += size;
  }
  return { rows, more: false };
}

export const readHead = internalQuery({
  args: { fileId: v.id("files"), doc: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      gen: v.number(),
      chunks: v.number(),
      bytes: v.number(),
      upTo: v.number(),
      compactingSince: v.optional(v.number()),
      packed: v.optional(v.boolean()),
    }),
  ),
  handler: async (ctx, { fileId, doc }) => {
    const head = await ctx.db
      .query("docHeads")
      .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", doc))
      .unique();
    return head
      ? {
          gen: head.gen,
          chunks: head.chunks,
          bytes: head.bytes,
          upTo: head.upTo,
          ...(head.compactingSince ? { compactingSince: head.compactingSince } : {}),
          ...(head.packed ? { packed: true } : {}),
        }
      : null;
  },
});

export const readChunk = internalQuery({
  args: { fileId: v.id("files"), doc: v.string(), gen: v.number(), seq: v.number() },
  returns: v.union(v.null(), v.bytes()),
  handler: async (ctx, { fileId, doc, gen, seq }) => {
    const row = await ctx.db
      .query("docChunks")
      .withIndex("by_doc_gen", (q) => q.eq("fileId", fileId).eq("doc", doc).eq("gen", gen).eq("seq", seq))
      .unique();
    return row?.data ?? null;
  },
});

export const readUpdates = internalQuery({
  args: { fileId: v.id("files"), doc: v.string(), after: v.number(), until: v.optional(v.number()) },
  returns: v.object({
    updates: v.array(v.object({ id: v.string(), t: v.number(), data: v.bytes(), part })),
    more: v.boolean(),
    gen: v.number(),
  }),
  handler: async (ctx, { fileId, doc, after, until }) => {
    const query = ctx.db.query("docUpdates").withIndex("by_doc", (q) => {
      const from = q.eq("fileId", fileId).eq("doc", doc).gt("_creationTime", after);
      return until === undefined ? from : from.lte("_creationTime", until);
    });
    const { rows, more } = await takeWithin(query, UPDATES_PAGE, READ_BYTES);
    const head = await ctx.db
      .query("docHeads")
      .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", doc))
      .unique();
    return {
      updates: rows.map((row) => ({
        id: row._id as string,
        t: row._creationTime,
        data: row.data,
        ...(row.part ? { part: row.part } : {}),
      })),
      more,
      gen: head?.gen ?? 0,
    };
  },
});

/** Appends one update the server made, split into parts when it is too big for one row. */
export async function appendServerUpdate(
  ctx: MutationCtx,
  fileId: Id<"files">,
  doc: string,
  data: ArrayBuffer,
  by: string,
  quiet: boolean,
): Promise<void> {
  const parts = splitUpdate(new Uint8Array(data));
  const group = parts.length > 1 ? crypto.randomUUID() : null;
  for (const [index, piece] of parts.entries()) {
    await ctx.db.insert("docUpdates", {
      fileId,
      doc,
      data: piece.slice().buffer as ArrayBuffer,
      by,
      ...(quiet ? { quiet: true } : {}),
      ...(group ? { part: { group, index, count: parts.length } } : {}),
    });
  }
}

/** Appends an update made by server work. Several docs' updates can go in one call, so they land together. */
export const append = internalMutation({
  args: {
    fileId: v.id("files"),
    /** Each update fits a row; lib/docLoad.ts appendUpdates splits bigger ones into parts first. */
    updates: v.array(v.object({ doc: v.string(), data: v.bytes(), part })),
    by: v.string(),
    quiet: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, { fileId, updates, by, quiet }) => {
    // A file deleted meanwhile takes no more writes (purge.ts removes its docs).
    if (!(await ctx.db.get(fileId))) return null;
    for (const update of updates) {
      if (update.part) {
        await ctx.db.insert("docUpdates", {
          fileId,
          doc: update.doc,
          data: update.data,
          by,
          part: update.part,
          ...(quiet ? { quiet: true } : {}),
        });
      } else await appendServerUpdate(ctx, fileId, update.doc, update.data, by, quiet);
    }
    return null;
  },
});

const LOST_BOOKING = "Another compaction of this doc took over.";

/**
 * A compaction works under its booking: the head's compactingSince, which the sweep gives away again when it takes too
 * long. One whose booking went to another stops at its next write, so two never clear or commit each other's rows.
 */
async function holdBooking(ctx: MutationCtx, fileId: Id<"files">, doc: string, booked: number) {
  const head = await ctx.db
    .query("docHeads")
    .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", doc))
    .unique();
  if (head?.compactingSince !== booked) throw new Error(LOST_BOOKING);
  return head;
}

/**
 * Starts a compaction's booking over as it begins, since it may have waited in the pool for as long as a booking lasts.
 * Null when it went to another meanwhile. A run nobody booked (by hand, or one queued before bookings were handed over)
 * books itself.
 */
export const bookCompaction = internalMutation({
  args: { fileId: v.id("files"), doc: v.string(), held: v.optional(v.number()) },
  returns: v.union(v.null(), v.number()),
  handler: async (ctx, { fileId, doc, held }) => {
    const booked = Date.now();
    const head = await ctx.db
      .query("docHeads")
      .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", doc))
      .unique();
    if (held !== undefined && head?.compactingSince !== held) return null;
    if (head) await ctx.db.patch(head._id, { compactingSince: booked });
    else
      await ctx.db.insert("docHeads", {
        fileId,
        doc,
        gen: 0,
        chunks: 0,
        bytes: 0,
        upTo: 0,
        packed: true,
        compactingSince: booked,
      });
    return booked;
  },
});

/**
 * Removes rows of generations never committed: a compaction that died after writing some would leave them mixed with
 * the next one's, which takes the same number. True when some may be left.
 */
export const clearChunks = internalMutation({
  args: { fileId: v.id("files"), doc: v.string(), from: v.number(), booked: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { fileId, doc, from, booked }) => {
    const head = await holdBooking(ctx, fileId, doc, booked);
    if (from <= head.gen) throw new Error(LOST_BOOKING);
    const query = ctx.db
      .query("docChunks")
      .withIndex("by_doc_gen", (q) => q.eq("fileId", fileId).eq("doc", doc).gte("gen", from));
    const { rows, more } = await takeWithin(query, 64, READ_BYTES);
    for (const row of rows) await ctx.db.delete(row._id);
    return more;
  },
});

/** One chunk of a new snapshot generation, written before the generation is committed. */
export const writeChunk = internalMutation({
  args: {
    fileId: v.id("files"),
    doc: v.string(),
    gen: v.number(),
    seq: v.number(),
    data: v.bytes(),
    booked: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { booked, ...args }) => {
    if (booked !== undefined) await holdBooking(ctx, args.fileId, args.doc, booked);
    if (args.data.byteLength > SNAPSHOT_CHUNK_BYTES) throw new Error("A snapshot chunk is too big.");
    await ctx.db.insert("docChunks", args);
    return null;
  },
});

/** Deletes up to `limit` rows of a doc's chunks older than `beforeGen`; true when some may be left. */
async function dropChunks(ctx: MutationCtx, fileId: Id<"files">, doc: string, beforeGen: number, limit: number) {
  const query = ctx.db
    .query("docChunks")
    .withIndex("by_doc_gen", (q) => q.eq("fileId", fileId).eq("doc", doc).lt("gen", beforeGen));
  const { rows, more } = await takeWithin(query, limit, READ_BYTES);
  for (const row of rows) await ctx.db.delete(row._id);
  return { deleted: rows.length, more };
}

/** Deletes up to `limit` updates at or before `upTo`; true when some may be left. */
async function dropUpdates(ctx: MutationCtx, fileId: Id<"files">, doc: string, upTo: number, limit: number) {
  const query = ctx.db
    .query("docUpdates")
    .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", doc).lte("_creationTime", upTo));
  const { rows, more } = await takeWithin(query, limit, READ_BYTES);
  for (const row of rows) await ctx.db.delete(row._id);
  return { deleted: rows.length, more };
}

/**
 * Makes a new generation live: the head moves to it (readers start from its chunks and the updates after `upTo`),
 * then the old chunks and the folded updates go, in batches. `folded` and `foldedBytes` come off the doc's pending
 * counts, so updates that arrived during the compaction still count toward the next one.
 */
export const commitCompaction = internalMutation({
  args: {
    fileId: v.id("files"),
    doc: v.string(),
    gen: v.number(),
    chunks: v.number(),
    bytes: v.number(),
    upTo: v.number(),
    folded: v.number(),
    foldedBytes: v.number(),
    /** Those updates, unless there are too many to list. */
    foldedRows: v.optional(v.array(v.object({ id: v.string(), t: v.number() }))),
    /** The chunks are gzipped. Not said by a compaction that was running as this was deployed. */
    packed: v.optional(v.boolean()),
    booked: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { fileId, doc, gen, chunks, bytes, upTo, folded, foldedBytes, foldedRows, packed, booked }) => {
    if (booked !== undefined) await holdBooking(ctx, fileId, doc, booked);
    const head = await ctx.db
      .query("docHeads")
      .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", doc))
      .unique();
    if (head && head.gen >= gen) return null;
    const next = {
      gen,
      chunks,
      bytes,
      upTo,
      packed,
      // Unknown when there are too many to list: open tabs then read the snapshot, as they always did.
      folded: foldedRows,
    };
    if (head) await ctx.db.patch(head._id, { ...next, compactingSince: undefined });
    else await ctx.db.insert("docHeads", { fileId, doc, ...next });
    const activity = await ctx.db
      .query("docActivity")
      .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", doc))
      .unique();
    if (activity)
      await ctx.db.patch(activity._id, {
        pendingUpdates: Math.max(0, activity.pendingUpdates - folded),
        pendingBytes: Math.max(0, activity.pendingBytes - foldedBytes),
      });
    // Readers that started on the old generation notice the head moved and start over (lib/docLoad.ts,
    // convex-connect.ts); the grace period lets the ones mid-read finish without that.
    await ctx.scheduler.runAfter(FOLD_GRACE_MS, internal.docStore.dropFolded, { fileId, doc, gen, upTo });
    return null;
  },
});

/** Removes what a compaction made redundant, a batch at a time. */
export const dropFolded = internalMutation({
  args: { fileId: v.id("files"), doc: v.string(), gen: v.number(), upTo: v.number() },
  returns: v.null(),
  handler: async (ctx, { fileId, doc, gen, upTo }) => {
    // Chunks first, then updates, each within the read budget, never both in one call.
    const chunks = await dropChunks(ctx, fileId, doc, gen, 32);
    const more = chunks.deleted > 0 || (await dropUpdates(ctx, fileId, doc, upTo, 500)).more;
    if (more) await ctx.scheduler.runAfter(0, internal.docStore.dropFolded, { fileId, doc, gen, upTo });
    return null;
  },
});

/** A compaction that failed lets the doc be compacted again by the next sweep. */
export const releaseCompaction = internalMutation({
  args: { fileId: v.id("files"), doc: v.string(), booked: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { fileId, doc, booked }) => {
    const head = await ctx.db
      .query("docHeads")
      .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", doc))
      .unique();
    if (head?.compactingSince && (booked === undefined || head.compactingSince === booked))
      await ctx.db.patch(head._id, { compactingSince: undefined });
    return null;
  },
});

/** Every row a deleted file's docs left, a batch at a time (purge.ts). */
export const purgeFile = internalMutation({
  args: { fileId: v.id("files") },
  returns: v.null(),
  handler: async (ctx, { fileId }) => {
    let left = false;
    // Each table by an index that starts with fileId.
    const tables = [
      ["docUpdates", "by_file"],
      ["docChunks", "by_file"],
      ["docHeads", "by_file"],
      ["docActivity", "by_file"],
      ["fileActivity", "by_file"],
      ["nodeIndex", "by_page"],
      ["pendingMoves", "by_file"],
      ["docOnce", "by_key"],
      ["presenceStates", "by_file"],
      ["agentPresence", "by_file"],
      ["thumbnailWork", "by_file"],
    ] as const;
    for (const [table, index] of tables) {
      // biome-ignore lint/suspicious/noExplicitAny: every index here starts with fileId.
      const query = (ctx.db.query(table) as any).withIndex(index, (q: any) => q.eq("fileId", fileId));
      const { rows } = await takeWithin(query, 200, READ_BYTES);
      for (const row of rows as { _id: Id<"docUpdates"> }[]) await ctx.db.delete(row._id);
      // One table's batch per call, so the read budget is never spent twice; called again until all are empty.
      if (rows.length) {
        left = true;
        break;
      }
    }
    if (left) await ctx.scheduler.runAfter(0, internal.docStore.purgeFile, { fileId });
    return null;
  },
});

// ---- The node index (nodeIndex): written by publishing, read by search and the MCP tools ----

const indexRow = v.object({ nodeId: v.string(), pageId: v.string(), name: v.string(), text: v.string() });

/** A page of the index rows a file has on one page, or (with nodeIds) the rows of those nodes wherever they are. */
export const readIndex = internalQuery({
  args: {
    fileId: v.id("files"),
    pageId: v.optional(v.string()),
    nodeIds: v.optional(v.array(v.string())),
    cursor: v.optional(v.union(v.null(), v.string())),
  },
  returns: v.object({ rows: v.array(indexRow), cursor: v.union(v.null(), v.string()) }),
  handler: async (ctx, { fileId, pageId, nodeIds, cursor }) => {
    const shape = (row: { nodeId: string; pageId: string; name: string; text: string }) => ({
      nodeId: row.nodeId,
      pageId: row.pageId,
      name: row.name,
      text: row.text,
    });
    if (nodeIds) {
      const rows = [];
      for (const nodeId of nodeIds.slice(0, 2000)) {
        const row = await ctx.db
          .query("nodeIndex")
          .withIndex("by_node", (q) => q.eq("fileId", fileId).eq("nodeId", nodeId))
          .first();
        if (row) rows.push(shape(row));
      }
      return { rows, cursor: null };
    }
    const page = await ctx.db
      .query("nodeIndex")
      .withIndex("by_page", (q) => q.eq("fileId", fileId).eq("pageId", pageId ?? ""))
      .paginate({ cursor: cursor ?? null, numItems: 4000 });
    return { rows: page.page.map(shape), cursor: page.isDone ? null : page.continueCursor };
  },
});

/** Writes the index rows that changed and removes the ones that went (only those: see page-index.ts indexPlan). */
export const writeIndex = internalMutation({
  args: {
    fileId: v.id("files"),
    pageId: v.string(),
    upsert: v.array(v.object({ nodeId: v.string(), name: v.string(), text: v.string() })),
    remove: v.array(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { fileId, pageId, upsert, remove }) => {
    if (!(await ctx.db.get(fileId))) return null;
    for (const nodeId of remove) {
      const row = await ctx.db
        .query("nodeIndex")
        .withIndex("by_node", (q) => q.eq("fileId", fileId).eq("nodeId", nodeId))
        .first();
      if (row && row.pageId === pageId) await ctx.db.delete(row._id);
    }
    for (const { nodeId, name, text } of upsert) {
      const row = await ctx.db
        .query("nodeIndex")
        .withIndex("by_node", (q) => q.eq("fileId", fileId).eq("nodeId", nodeId))
        .first();
      const fields = { pageId, name, text, haystack: `${name}\n${text}`.toLowerCase() };
      if (row) await ctx.db.patch(row._id, fields);
      else await ctx.db.insert("nodeIndex", { fileId, nodeId, ...fields });
    }
    return null;
  },
});
