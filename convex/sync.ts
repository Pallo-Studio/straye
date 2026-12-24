import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, type QueryCtx, query } from "./_generated/server";
import { READ_BYTES, takeWithin } from "./docStore";
import { publicFunction } from "./lib/access";
import { plainChunks, unpackSnapshot } from "./lib/pack";
import { checkDocName, mayWrite, syncAccess } from "./lib/syncAccess";
import { OVERLAP_MS, SNAPSHOT_CHUNK_BYTES, UPDATE_PART_BYTES, UPDATES_PAGE } from "./lib/syncWire";

// Live sync for browsers (src/lib/sync/convex-connect.ts). A doc is read with one `open`: its snapshot, unless the
// browser's own copy already covers it, and the updates after it, which the browser then stays subscribed to from its
// cursor (`updates`). `head` and `chunk` read the snapshot in pieces, for one too big for a single answer and for tabs
// from before `open`. A doc is written by appending updates (`push`). Pushing never reads another browser's rows, so saves never conflict.

const wireUpdate = v.object({
  id: v.string(),
  t: v.number(),
  data: v.bytes(),
  part: v.optional(v.object({ group: v.string(), index: v.number(), count: v.number() })),
});

/** Bytes of updates `open` answers with beside a snapshot; more are read with `updates`. */
const OPEN_UPDATE_BYTES = 4_000_000;

const wireRow = (row: Doc<"docUpdates">) => ({
  id: row._id as string,
  t: row._creationTime,
  data: row.data,
  ...(row.part ? { part: row.part } : {}),
});

async function headOf(ctx: QueryCtx, fileId: Id<"files">, doc: string) {
  return await ctx.db
    .query("docHeads")
    .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", doc))
    .unique();
}

/** The rows of a doc's snapshot, or null when its generation was replaced meanwhile. */
async function chunkRows(ctx: QueryCtx, head: Doc<"docHeads">): Promise<ArrayBuffer[] | null> {
  const rows = await ctx.db
    .query("docChunks")
    .withIndex("by_doc_gen", (q) => q.eq("fileId", head.fileId).eq("doc", head.doc).eq("gen", head.gen))
    .collect();
  return rows.length === head.chunks ? rows.map((row) => row.data) : null;
}

async function snapshotOf(ctx: QueryCtx, head: Doc<"docHeads">): Promise<Uint8Array | null> {
  const rows = await chunkRows(ctx, head);
  return (
    rows &&
    unpackSnapshot(
      rows.map((row) => new Uint8Array(row)),
      head.packed,
    )
  );
}

/** The most snapshot rows `open` answers with: a function may answer 16 MiB, and the updates after it need room. */
const OPEN_CHUNKS = 8;

/**
 * Everything a browser needs to show a doc and go on from there, in one answer. `have` is the cursor of a copy it kept
 * that had settled (convex-connect.ts): when the snapshot folded nothing newer, only the updates since come back
 * (`snapshot` null, `resumed`). `snapshot` is also null with `resumed` false when it is too big to answer in one: read
 * it with `head` and `chunk`.
 */
export const open = publicFunction(
  query({
    args: { pass: v.string(), doc: v.string(), have: v.optional(v.number()) },
    returns: v.object({
      gen: v.number(),
      upTo: v.number(),
      resumed: v.boolean(),
      snapshot: v.union(v.null(), v.object({ rows: v.array(v.bytes()), packed: v.boolean() })),
      vector: v.optional(v.bytes()),
      updates: v.array(wireUpdate),
      more: v.boolean(),
    }),
    handler: async (ctx, { pass, doc, have }) => {
      const access = await syncAccess(ctx, pass);
      const name = checkDocName(doc);
      const found = await headOf(ctx, access.fileId, name);
      const upTo = found?.upTo ?? 0;
      // Without the snapshot's vector the browser couldn't tell edits it never sent, so it reads the snapshot.
      const resumed = have !== undefined && have >= upTo && found?.vector !== undefined;
      const rows = !resumed && found?.chunks && found.chunks <= OPEN_CHUNKS ? await chunkRows(ctx, found) : null;
      const after = resumed ? Math.max(upTo, have - OVERLAP_MS) : upTo;
      const taken = await takeWithin(
        ctx.db
          .query("docUpdates")
          .withIndex("by_doc", (q) => q.eq("fileId", access.fileId).eq("doc", name).gt("_creationTime", after)),
        UPDATES_PAGE,
        OPEN_UPDATE_BYTES,
      );
      return {
        gen: found?.gen ?? 0,
        upTo,
        resumed,
        snapshot: rows
          ? { rows, packed: !!found?.packed }
          : found?.chunks || resumed
            ? null
            : { rows: [], packed: false },
        ...(resumed && found?.vector ? { vector: found.vector } : {}),
        updates: taken.rows.map(wireRow),
        more: taken.more,
      };
    },
  }),
);

/** Where a doc's snapshot is: its generation and how many chunks, and the cursor its updates start after. */
export const head = publicFunction(
  query({
    args: { pass: v.string(), doc: v.string() },
    returns: v.object({
      gen: v.number(),
      chunks: v.number(),
      bytes: v.number(),
      upTo: v.number(),
      writable: v.boolean(),
    }),
    handler: async (ctx, { pass, doc }) => {
      const access = await syncAccess(ctx, pass);
      const found = await headOf(ctx, access.fileId, checkDocName(doc));
      return {
        gen: found?.gen ?? 0,
        chunks: found ? plainChunks(found) : 0,
        bytes: found?.bytes ?? 0,
        upTo: found?.upTo ?? 0,
        writable: mayWrite(access),
      };
    },
  }),
);

/** One chunk of a doc's snapshot. Chunks are read one per query so a big page never meets the read limit. */
export const chunk = publicFunction(
  query({
    args: { pass: v.string(), doc: v.string(), gen: v.number(), seq: v.number() },
    returns: v.union(v.null(), v.bytes()),
    handler: async (ctx, { pass, doc, gen, seq }) => {
      const access = await syncAccess(ctx, pass);
      const found = await headOf(ctx, access.fileId, checkDocName(doc));
      // Replaced while the browser was reading. Its rows may still be here, but whether they were packed isn't known.
      if (found && found.gen !== gen) return null;
      if (found?.packed) {
        const state = await snapshotOf(ctx, found);
        return state
          ? (state.slice(seq * SNAPSHOT_CHUNK_BYTES, (seq + 1) * SNAPSHOT_CHUNK_BYTES).buffer as ArrayBuffer)
          : null;
      }
      const row = await ctx.db
        .query("docChunks")
        .withIndex("by_doc_gen", (q) =>
          q.eq("fileId", access.fileId).eq("doc", checkDocName(doc)).eq("gen", gen).eq("seq", seq),
        )
        .unique();
      // Null: the generation was replaced by a newer one while the browser was reading; it starts over.
      return row?.data ?? null;
    },
  }),
);

/**
 * The doc's updates after `after` (a _creationTime), oldest first, at most UPDATES_PAGE. `more` says the browser
 * should read again from the last one; `gen` changes when a compaction folds updates into a new snapshot.
 */
export const updates = publicFunction(
  query({
    args: { pass: v.string(), doc: v.string(), after: v.number(), newest: v.optional(v.boolean()) },
    returns: v.object({
      updates: v.array(wireUpdate),
      more: v.boolean(),
      gen: v.number(),
      upTo: v.number(),
      /** Updates after `after` that a compaction folded and may have deleted; absent when it isn't known which. */
      folded: v.optional(v.array(v.string())),
    }),
    handler: async (ctx, { pass, doc, after, newest }) => {
      const access = await syncAccess(ctx, pass);
      const name = checkDocName(doc);
      const range = ctx.db
        .query("docUpdates")
        .withIndex("by_doc", (q) => q.eq("fileId", access.fileId).eq("doc", name).gt("_creationTime", after));
      // `newest`: the latest rows after `after` (for a live subscription, which must change whenever a row lands);
      // `more` then says older rows after `after` were left out. Otherwise the oldest first, `more` meaning newer ones.
      const taken = await takeWithin(newest ? range.order("desc") : range, UPDATES_PAGE, READ_BYTES);
      const rows = newest ? taken.rows.reverse() : taken.rows;
      const found = await headOf(ctx, access.fileId, name);
      return {
        updates: rows.map(wireRow),
        more: taken.more,
        gen: found?.gen ?? 0,
        upTo: found?.upTo ?? 0,
        ...(found?.folded ? { folded: found.folded.filter((row) => row.t > after).map((row) => row.id) } : {}),
      };
    },
  }),
);

/**
 * Appends one update (or one part of a big one). Viewers' writes are refused with a reason, which tells the browser
 * to throw away the change it couldn't send (paged-room.ts rollback). Inserts only: nothing here reads rows other
 * browsers write, so concurrent saves never conflict.
 */
export const push = publicFunction(
  mutation({
    args: {
      pass: v.string(),
      doc: v.string(),
      data: v.bytes(),
      part: v.optional(v.object({ group: v.string(), index: v.number(), count: v.number() })),
    },
    returns: v.object({ ok: v.boolean(), refused: v.optional(v.string()), t: v.optional(v.number()) }),
    handler: async (ctx, { pass, doc, data, part }) => {
      const access = await syncAccess(ctx, pass);
      const name = checkDocName(doc);
      if (!mayWrite(access))
        return { ok: false, refused: "You can view this file but not change it, so your change wasn't saved." };
      if (data.byteLength > UPDATE_PART_BYTES + 1024)
        throw new ConvexError({ code: "invalid", message: "That change is too big to save in one piece." });
      if (part && (part.count < 2 || part.index < 0 || part.index >= part.count || part.count > 64))
        throw new ConvexError({ code: "invalid", message: "That change arrived in pieces that don't fit." });
      const id = await ctx.db.insert("docUpdates", {
        fileId: access.fileId,
        doc: name,
        data,
        by: access.claims.userId,
        ...(part ? { part } : {}),
      });
      const row = await ctx.db.get(id);
      return { ok: true, t: row?._creationTime };
    },
  }),
);
