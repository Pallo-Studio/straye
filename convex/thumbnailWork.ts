import { v } from "convex/values";
import { THUMBNAIL_GAP_MS, THUMBNAIL_MAX_FAILURES, thumbnailDueAt } from "../src/lib/server/room-thumbnail";
import { rendererConfig } from "../src/lib/server/render/page";
import { internal } from "./_generated/api";
import type { DataModel, Id } from "./_generated/dataModel";
import { internalQuery, type MutationCtx, mutation, query } from "./_generated/server";
import { publicFunction } from "./lib/access";
import { pool } from "./lib/docPool";
import { mayWrite, syncAccess } from "./lib/syncAccess";

// Dashboard thumbnails the server draws after agents' edits (src/lib/server/room-thumbnail.ts has the rhythm). The
// sweep (syncWork.ts) books one when it sees `agent:` updates, the same pass that reads them for everything else, so
// a save stays a plain insert; it starts the ones that are due as jobs in the doc work pool (render.ts
// drawThumbnail), and `drawn` books a failed one again, up to three times in a row.

/** Whether the file is still there (render.ts checks before drawing). */
export const fileExists = internalQuery({
  args: { fileId: v.id("files") },
  returns: v.boolean(),
  handler: async (ctx, { fileId }) => (await ctx.db.get(fileId)) !== null,
});

/** A drawing that started this long ago and never finished is started again. */
const STUCK_MS = 5 * 60_000;

async function rowFor(ctx: MutationCtx, fileId: Id<"files">) {
  return ctx.db
    .query("thumbnailWork")
    .withIndex("by_file", (q) => q.eq("fileId", fileId))
    .unique();
}

const union = (a: string[], b: Iterable<string>) => [...new Set([...a, ...b])];

/** Agents edited `docs` of a file just now: its thumbnail is due 8 s after they stop (or a minute after the first). */
export async function bookThumbnail(ctx: MutationCtx, fileId: Id<"files">, docs: Iterable<string>, now: number) {
  const row = await rowFor(ctx, fileId);
  const queuedAt = row?.queuedAt ?? now;
  const dueAt = thumbnailDueAt({ now, lastAt: row?.lastAt ?? 0, queuedAt });
  if (row) await ctx.db.patch(row._id, { queuedAt, dueAt, docs: union(row.docs, docs) });
  else await ctx.db.insert("thumbnailWork", { fileId, queuedAt, dueAt, docs: [...new Set(docs)], failures: 0 });
}

/** Starts the drawings that are due (and any that got stuck), a few per sweep. */
export async function startThumbnails(ctx: MutationCtx, now: number) {
  const due = await ctx.db
    .query("thumbnailWork")
    .withIndex("by_due", (q) => q.eq("running", undefined).gt("dueAt", 0).lte("dueAt", now))
    .take(10);
  const stuck = await ctx.db
    .query("thumbnailWork")
    .withIndex("by_due", (q) => q.gt("running", 0).lt("running", now - STUCK_MS))
    .take(5);
  for (const row of [...due, ...stuck]) {
    await ctx.db.patch(row._id, { running: now, queuedAt: undefined, dueAt: undefined, docs: [] });
    await pool.enqueueAction(
      ctx,
      internal.render.drawThumbnail,
      { fileId: row.fileId, docs: row.docs },
      { onComplete: internal.thumbnailWork.drawn, context: { workId: row._id, startedAt: now, docs: row.docs } },
    );
  }
}

const drawnContext = v.object({ workId: v.id("thumbnailWork"), startedAt: v.number(), docs: v.array(v.string()) });

/** What render.drawThumbnail answers: a picture stored, nothing to draw, or why it failed. */
export type DrawResult = { ok: true; key: string } | { ok: false; skipped: string } | { ok: false; error: string };

export const drawn = pool.defineOnComplete<DataModel, typeof drawnContext>({
  context: drawnContext,
  handler: async (ctx, { context, result }) => {
    const row = await ctx.db.get(context.workId);
    if (!row) return;
    const answer = result.kind === "success" ? (result.returnValue as DrawResult) : null;
    if (answer?.ok) {
      await ctx.db.patch(row._id, { running: undefined, lastAt: context.startedAt, failures: 0 });
      return;
    }
    if (answer && "skipped" in answer) {
      await ctx.db.patch(row._id, { running: undefined });
      return;
    }
    const error = answer && "error" in answer ? answer.error : result.kind === "failed" ? result.error : result.kind;
    const failures = row.failures + 1;
    console.warn(`[thumbnail] drawing ${row.fileId} failed (${failures} of ${THUMBNAIL_MAX_FAILURES}): ${error}`);
    if (failures >= THUMBNAIL_MAX_FAILURES) {
      // Given up: the next agent edit books it afresh.
      await ctx.db.patch(row._id, { running: undefined, failures: 0 });
      return;
    }
    const now = Date.now();
    await ctx.db.patch(row._id, {
      running: undefined,
      failures,
      queuedAt: row.queuedAt ?? context.startedAt,
      dueAt: Math.max(row.dueAt ?? 0, now + THUMBNAIL_GAP_MS),
      docs: union(row.docs, context.docs),
    });
  },
});

/** Whether this deployment can draw cards itself (render.ts): a self-hosted one often has no renderer. */
export const available = publicFunction(
  query({
    args: {},
    returns: v.boolean(),
    handler: async () => rendererConfig(process.env) !== null,
  }),
);

/**
 * An editor's browser asks for the file's card to be drawn on the server: its first page is too big to copy in the
 * browser without stalling the canvas (src/editor/thumbnails.ts SERVER_DRAWN_LAYERS). Booked like an agent's edit,
 * so the same spacing and retries apply. Editors only.
 */
export const request = publicFunction(
  mutation({
    args: { pass: v.string() },
    returns: v.null(),
    handler: async (ctx, { pass }) => {
      const access = await syncAccess(ctx, pass);
      if (!mayWrite(access)) return null;
      await bookThumbnail(ctx, access.fileId, ["shell"], Date.now());
      return null;
    },
  }),
);
