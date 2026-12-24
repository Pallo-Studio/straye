import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { takeWithin } from "./docStore";
import { pool } from "./lib/docPool";
import { SHELL } from "./lib/syncAccess";
import { OVERLAP_MS } from "./lib/syncWire";
import { bookThumbnail, startThumbnails } from "./thumbnailWork";
import { countUsage } from "./usage";

// The sweep: every couple of seconds it reads the updates appended since last time (docUpdates, in creation
// order) and turns them into work, so saving stays a plain insert:
//   - each doc's pending counts, which start a compaction past COMPACT_UPDATES or COMPACT_BYTES;
//   - pages to publish into the shell (their meta, mains and search rows), once quiet for PUBLISH_QUIET_MS or
//     PUBLISH_MAX_MS after the first change;
//   - each file's edits per person, its last edit (on the file row, at most every EDIT_REPORT_MS, for Recents) and
//     its autosave, AUTOSAVE_MS after the first edit since the last version;
//   - a server-drawn dashboard thumbnail for files agents edited (thumbnailWork.ts).
// Every job is idempotent, so the overlap the sweep re-reads (OVERLAP_MS) can only repeat work, never lose it.
// The sweep and the jobs are the only writers of docActivity, fileActivity and docHeads.

export const COMPACT_UPDATES = 200;
export const COMPACT_BYTES = 2_000_000;
export const PUBLISH_QUIET_MS = 1_500;
export const PUBLISH_MAX_MS = 6_000;
export const AUTOSAVE_MS = 10 * 60_000;
export const EDIT_REPORT_MS = 10_000;
/** Updates newer than this aren't folded yet: a slow transaction may still commit one just before them. */
export const SETTLE_MS = 30_000;
/** A compaction or publish that started this long ago and never finished is started again. */
export const STUCK_MS = 5 * 60_000;
/** Unpacked snapshots looked through for one to pack; ones just booked or without a snapshot are passed over. */
const PACK_LOOK = 100;
const SWEEP_PAGE = 1_000;
/** Bytes of updates one sweep reads, forward and looking back each (Convex allows 16 MiB per function). */
const SWEEP_BYTES = 6_000_000;
/** Ids remembered inside the overlap; past this (a very busy few seconds) a late row may be counted twice. */
const SEEN_CAP = 5_000;

type Group = { fileId: Id<"files">; doc: string; count: number; bytes: number; edits: Map<string, number> };

async function activityFor(ctx: MutationCtx, fileId: Id<"files">, doc: string) {
  return await ctx.db
    .query("docActivity")
    .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", doc))
    .unique();
}

/** Whose change an update is, for versions and Recents: people and agents, not server work or link visitors. */
const isEditor = (row: Doc<"docUpdates">) =>
  !row.quiet && row.by !== "system" && !row.by.startsWith("anon:") && (!row.part || row.part.index === 0);

export const sweep = internalMutation({
  args: {},
  returns: v.object({ updates: v.number(), docs: v.number() }),
  handler: async (ctx) => {
    const now = Date.now();
    const state = await ctx.db.query("syncSweep").first();
    const watermark = state?.watermark ?? now - OVERLAP_MS;
    const seen = new Set((state?.seen ?? []).map((entry) => entry.id));
    // Forward from the watermark, always moving on; and a look back over the overlap for rows that committed late
    // (a transaction can commit after a later-created one). Both within a read budget: rows can be 900 KB each.
    const forward = await takeWithin(
      ctx.db.query("docUpdates").withIndex("by_creation_time", (q) => q.gt("_creationTime", watermark)),
      SWEEP_PAGE,
      SWEEP_BYTES,
    );
    // The look back carries on from where it stopped, so a page of rows already seen can't hide a late one.
    const lookFrom = Math.max(state?.lookback ?? 0, watermark - OVERLAP_MS);
    const late = await takeWithin(
      ctx.db
        .query("docUpdates")
        .withIndex("by_creation_time", (q) => q.gt("_creationTime", lookFrom).lte("_creationTime", watermark)),
      SWEEP_PAGE,
      SWEEP_BYTES,
    );
    const lookback = late.more ? (late.rows.at(-1)?._creationTime ?? lookFrom) : 0;
    const rows = [...late.rows, ...forward.rows];
    const fresh = rows.filter((row) => !seen.has(row._id));

    const groups = new Map<string, Group>();
    for (const row of fresh) {
      const key = `${row.fileId}/${row.doc}`;
      const group = groups.get(key) ?? { fileId: row.fileId, doc: row.doc, count: 0, bytes: 0, edits: new Map() };
      group.count += 1;
      group.bytes += row.data.byteLength;
      if (isEditor(row)) group.edits.set(row.by, (group.edits.get(row.by) ?? 0) + 1);
      groups.set(key, group);
    }

    const files = new Map<Id<"files">, Map<string, number>>();
    for (const group of groups.values()) {
      const activity = await activityFor(ctx, group.fileId, group.doc);
      const pendingUpdates = (activity?.pendingUpdates ?? 0) + group.count;
      const pendingBytes = (activity?.pendingBytes ?? 0) + group.bytes;
      // A page whose people changed it is published into the shell; the shell's own changes are already there.
      const publish = group.doc !== SHELL && group.edits.size > 0;
      const patch = {
        pendingUpdates,
        pendingBytes,
        ...(publish ? { publishFirst: activity?.publishFirst ?? now, publishLast: now } : {}),
      };
      if (activity) await ctx.db.patch(activity._id, patch);
      else await ctx.db.insert("docActivity", { fileId: group.fileId, doc: group.doc, ...patch });
      if (pendingUpdates >= COMPACT_UPDATES || pendingBytes >= COMPACT_BYTES)
        await startCompaction(ctx, group.fileId, group.doc, now);
      if (group.edits.size) {
        const edits = files.get(group.fileId) ?? new Map<string, number>();
        for (const [by, count] of group.edits) edits.set(by, (edits.get(by) ?? 0) + count);
        files.set(group.fileId, edits);
      }
    }

    for (const [fileId, edits] of files) await noteEdits(ctx, fileId, edits, rows, now);
    // Agents edit with no browser to draw the dashboard card, so their edits book a server-drawn one.
    const agentDocs = new Map<Id<"files">, Set<string>>();
    for (const group of groups.values()) {
      if (![...group.edits.keys()].some((by) => by.startsWith("agent:"))) continue;
      agentDocs.set(group.fileId, (agentDocs.get(group.fileId) ?? new Set()).add(group.doc));
    }
    for (const [fileId, docs] of agentDocs) await bookThumbnail(ctx, fileId, docs, now);
    await startPublishes(ctx, now);
    await startAutosaves(ctx, now);
    await startThumbnails(ctx, now);
    await packOne(ctx, now);

    await countUsage(ctx, { updates: fresh.length, bytes: fresh.reduce((sum, row) => sum + row.data.byteLength, 0) });

    if (fresh.length || !state || lookback !== (state.lookback ?? 0)) {
      const next = forward.rows.length ? Math.max(...forward.rows.map((row) => row._creationTime)) : watermark;
      // Ids seen inside the overlap behind the new watermark, so the look back counts nothing twice.
      const keep = [...(state?.seen ?? []), ...fresh.map((row) => ({ id: row._id, t: row._creationTime }))]
        .filter((entry) => entry.t > next - OVERLAP_MS)
        .slice(-SEEN_CAP);
      if (state) await ctx.db.patch(state._id, { watermark: next, seen: keep, lookback });
      else await ctx.db.insert("syncSweep", { watermark: next, seen: keep, lookback });
    }
    return { updates: fresh.length, docs: groups.size };
  },
});

async function noteEdits(
  ctx: MutationCtx,
  fileId: Id<"files">,
  edits: Map<string, number>,
  rows: Doc<"docUpdates">[],
  now: number,
) {
  const last = rows.filter((row) => row.fileId === fileId && isEditor(row)).at(-1);
  const activity = await ctx.db
    .query("fileActivity")
    .withIndex("by_file", (q) => q.eq("fileId", fileId))
    .unique();
  const editors = { ...(activity?.editors ?? {}) };
  for (const [by, count] of edits) editors[by] = (editors[by] ?? 0) + count;
  const patch = {
    editors,
    firstEditAt: activity?.firstEditAt ?? now,
    lastEditAt: last?._creationTime ?? now,
    lastEditBy: last?.by,
    autosaveAt: activity?.autosaveAt ?? now + AUTOSAVE_MS,
  };
  if (activity) await ctx.db.patch(activity._id, patch);
  else await ctx.db.insert("fileActivity", { fileId, ...patch });
  // The file row's last edit, for Recents and the dashboard, at most every EDIT_REPORT_MS.
  const file = await ctx.db.get(fileId);
  if (file && last && (now - file.lastEditedAt >= EDIT_REPORT_MS || file.lastEditedBy !== last.by)) {
    await ctx.db.patch(fileId, {
      lastEditedAt: Math.max(file.lastEditedAt, Math.min(last._creationTime, now)),
      lastEditedBy: last.by,
    });
  }
}

/**
 * Snapshots from before they were gzipped are written again packed, one a sweep, so opening them is as quick as any
 * other without anyone having to edit them first.
 */
async function packOne(ctx: MutationCtx, now: number) {
  const heads = await ctx.db
    .query("docHeads")
    .withIndex("by_packed", (q) => q.eq("packed", undefined))
    .take(PACK_LOOK);
  const next = heads.find(
    (head) => head.chunks > 0 && !(head.compactingSince && now - head.compactingSince < STUCK_MS),
  );
  if (!next) return;
  await ctx.db.patch(next._id, { compactingSince: now });
  await pool.enqueueAction(ctx, internal.docWork.compact, {
    fileId: next.fileId,
    doc: next.doc,
    pack: true,
    booked: now,
  });
}

async function startCompaction(ctx: MutationCtx, fileId: Id<"files">, doc: string, now: number) {
  const head = await ctx.db
    .query("docHeads")
    .withIndex("by_doc", (q) => q.eq("fileId", fileId).eq("doc", doc))
    .unique();
  if (head?.compactingSince && now - head.compactingSince < STUCK_MS) return;
  if (head) await ctx.db.patch(head._id, { compactingSince: now });
  else
    await ctx.db.insert("docHeads", {
      fileId,
      doc,
      gen: 0,
      chunks: 0,
      bytes: 0,
      upTo: 0,
      packed: true,
      compactingSince: now,
    });
  await pool.enqueueAction(ctx, internal.docWork.compact, { fileId, doc, booked: now });
}

async function startPublishes(ctx: MutationCtx, now: number) {
  const due = await ctx.db
    .query("docActivity")
    .withIndex("by_publish", (q) =>
      q
        .eq("publishing", undefined)
        .gt("publishLast", 0)
        .lt("publishLast", now - PUBLISH_QUIET_MS),
    )
    .take(50);
  const overdue = await ctx.db
    .query("docActivity")
    .withIndex("by_publish", (q) => q.eq("publishing", undefined).gte("publishLast", now - PUBLISH_QUIET_MS))
    .take(200);
  const stuck = await ctx.db
    .query("docActivity")
    .withIndex("by_publish", (q) => q.eq("publishing", true))
    .take(50);
  const start = [
    ...due,
    ...overdue.filter((row) => row.publishFirst !== undefined && now - row.publishFirst >= PUBLISH_MAX_MS),
    ...stuck.filter((row) => row.publishFirst !== undefined && now - (row.publishLast ?? 0) >= STUCK_MS),
  ];
  for (const row of start) {
    if (row.publishFirst === undefined) continue;
    await ctx.db.patch(row._id, { publishing: true, publishFirst: undefined, publishLast: undefined });
    await pool.enqueueAction(
      ctx,
      internal.docWork.publish,
      { fileId: row.fileId, pageId: row.doc },
      { onComplete: internal.syncWork.published, context: { activityId: row._id } },
    );
  }
}

async function startAutosaves(ctx: MutationCtx, now: number) {
  const due = await ctx.db
    .query("fileActivity")
    .withIndex("by_autosave", (q) => q.gt("autosaveAt", 0).lte("autosaveAt", now))
    .take(20);
  for (const row of due) {
    // The edits go with the job: edits made while it runs count toward the next version.
    await ctx.db.patch(row._id, { editors: {}, autosaveAt: undefined, firstEditAt: undefined });
    await pool.enqueueAction(ctx, internal.docWork.saveVersion, {
      fileId: row.fileId,
      editors: Object.entries(row.editors).map(([userId, edits]) => ({ userId, edits })),
      name: null,
      namedBy: null,
    });
  }
}

/** A publish finished: the page can be published again, and changes that came meanwhile are already booked. */
const publishContext = v.object({ activityId: v.id("docActivity") });

export const published = pool.defineOnComplete<DataModel, typeof publishContext>({
  context: publishContext,
  handler: async (ctx, { context, result }) => {
    const row = await ctx.db.get(context.activityId);
    if (!row) return;
    // A failed publish is booked again, so the page's meta and search rows catch up.
    const retry = result.kind !== "success" && row.publishFirst === undefined;
    await ctx.db.patch(row._id, {
      publishing: undefined,
      ...(retry ? { publishFirst: Date.now() - PUBLISH_MAX_MS, publishLast: Date.now() } : {}),
    });
    if (result.kind === "success") {
      const writes = (result.returnValue as { indexWrites?: number } | undefined)?.indexWrites ?? 0;
      await countUsage(ctx, { indexWrites: writes });
    }
    if (result.kind === "failed") console.warn(`[sync] publishing ${row.doc} of ${row.fileId} failed: ${result.error}`);
  },
});
