import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, type QueryCtx, query } from "./_generated/server";
import { READ_BYTES, takeWithin } from "./docStore";
import { publicFunction } from "./lib/access";
import { checkDocName, mayWrite, syncAccess } from "./lib/syncAccess";
import { UPDATE_PART_BYTES, UPDATES_PAGE } from "./lib/syncWire";

// Live sync for browsers (src/lib/sync/convex-connect.ts). A doc is read as its snapshot (`head`, then `chunk` for
// each row of it) plus the updates after it (`updates`, which the browser keeps subscribed to from its cursor), and
// written by appending updates (`push`). Pushing never reads another browser's rows, so saves never conflict.

const wireUpdate = v.object({
  id: v.string(),
  t: v.number(),
  data: v.bytes(),
  part: v.optional(v.object({ group: v.string(), index: v.number(), count: v.number() })),
});

async function headOf(ctx: QueryCtx, fileId: Id<"files">, doc: string) {
  return await ctx.db
    .query("docHeads")
    .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", doc))
    .unique();
}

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
        chunks: found?.chunks ?? 0,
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
    returns: v.object({ updates: v.array(wireUpdate), more: v.boolean(), gen: v.number(), upTo: v.number() }),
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
        updates: rows.map((row) => ({
          id: row._id as string,
          t: row._creationTime,
          data: row.data,
          ...(row.part ? { part: row.part } : {}),
        })),
        more: taken.more,
        gen: found?.gen ?? 0,
        upTo: found?.upTo ?? 0,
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
