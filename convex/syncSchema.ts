import { defineTable } from "convex/server";
import { v } from "convex/values";

// Live documents in Convex (sync.ts, syncWork.ts, compact.ts). A file is a shell doc plus one doc per page; each
// doc is a Yjs document stored as a generation of snapshot chunks plus the updates appended after it.
//
// Writes from browsers only ever insert into `docUpdates`, so any number of people saving the same page never
// conflict. Everything that reads and folds updates (compaction, publishing a page into the shell, edit reports)
// runs later, from the sweep (syncWork.ts), and is the only writer of `docHeads`.

/** "shell" or a page id. */
export const docName = v.string();

export const syncTables = {
  /** One Yjs update to one doc. Never edited; deleted only by compaction once a snapshot covers it. */
  docUpdates: defineTable({
    fileId: v.id("files"),
    doc: docName,
    data: v.bytes(),
    /** The pass's user id (`anon:` never writes), or `agent:<keyId>`, or "system" for server work. */
    by: v.string(),
    /** Server-side changes that shouldn't count as someone's edit (publish, import, clone). */
    quiet: v.optional(v.boolean()),
    /**
     * One part of an update too big for one row (a document holds at most 1 MiB). Readers apply the group only once
     * every part is there, joined in index order.
     */
    part: v.optional(v.object({ group: v.string(), index: v.number(), count: v.number() })),
  })
    .index("by_doc", ["fileId", "doc"])
    .index("by_file", ["fileId"]),

  /** A doc's snapshot, split into rows of at most SNAPSHOT_CHUNK_BYTES. Only the generation in docHeads is live. */
  docChunks: defineTable({
    fileId: v.id("files"),
    doc: docName,
    gen: v.number(),
    seq: v.number(),
    data: v.bytes(),
  })
    .index("by_doc_gen", ["fileId", "doc", "gen", "seq"])
    .index("by_file", ["fileId"]),

  /** Where a doc's snapshot is and which updates it covers. Absent: no snapshot yet, every update is live. */
  docHeads: defineTable({
    fileId: v.id("files"),
    doc: docName,
    gen: v.number(),
    chunks: v.number(),
    bytes: v.number(),
    /** The _creationTime of the newest update folded into this generation. */
    upTo: v.number(),
    /** Set while a compaction runs, so a doc is compacted by one job at a time. */
    compactingSince: v.optional(v.number()),
    /** The chunks are slices of the gzipped state (lib/pack.ts). Absent on snapshots from before: `bytes` is unpacked. */
    packed: v.optional(v.boolean()),
    /** The snapshot's Yjs state vector: what a browser resuming from its own copy checks its edits against. */
    vector: v.optional(v.bytes()),
    /** The updates the last compaction folded, so a browser that saw them all has nothing to read again. */
    folded: v.optional(v.array(v.object({ id: v.string(), t: v.number() }))),
  })
    .index("by_doc", ["fileId", "doc"])
    .index("by_file", ["fileId"])
    .index("by_packed", ["packed"]),

  /**
   * What the sweep knows about a doc's recent activity: what still needs doing for it. Written only by the sweep and
   * the jobs it starts, never by a browser's save.
   */
  docActivity: defineTable({
    fileId: v.id("files"),
    doc: docName,
    /** Updates appended since the last compaction, and their bytes. */
    pendingUpdates: v.number(),
    pendingBytes: v.number(),
    /** A page whose changes haven't been published into the shell yet: when the first and last arrived. */
    publishFirst: v.optional(v.number()),
    publishLast: v.optional(v.number()),
    publishing: v.optional(v.boolean()),
  })
    .index("by_doc", ["fileId", "doc"])
    .index("by_publish", ["publishing", "publishLast"])
    .index("by_file", ["fileId"]),

  /** Per file: edits not yet in a version (autosave) and the edit report Convex keeps on the file row. */
  fileActivity: defineTable({
    fileId: v.id("files"),
    /** Edits per person since the last version. */
    editors: v.record(v.string(), v.number()),
    firstEditAt: v.optional(v.number()),
    lastEditAt: v.optional(v.number()),
    lastEditBy: v.optional(v.string()),
    /** When the autosave for these edits is due. */
    autosaveAt: v.optional(v.number()),
    /** The content hash of the last version's manifest: an autosave of exactly that is skipped. */
    lastManifestHash: v.optional(v.string()),
  })
    .index("by_file", ["fileId"])
    .index("by_autosave", ["autosaveAt"]),

  /**
   * A file's dashboard thumbnail drawn by the server after agents' edits (thumbnailWork.ts), as an editor's browser
   * draws it after a person's. Booked by the sweep, never by a save.
   */
  thumbnailWork: defineTable({
    fileId: v.id("files"),
    /** The first agent edit not drawn yet, and when the drawing is due (8 s quiet, at most a minute later). */
    queuedAt: v.optional(v.number()),
    dueAt: v.optional(v.number()),
    /** The docs those edits were on: only edits to the first page (or the shell) change the picture. */
    docs: v.array(v.string()),
    /** When the last drawing that worked started; the next is at least a minute after it. */
    lastAt: v.optional(v.number()),
    /** Drawings that failed in a row; after three the file waits for its next edit. */
    failures: v.number(),
    /** Set while a drawing runs (when it started). */
    running: v.optional(v.number()),
  })
    .index("by_file", ["fileId"])
    .index("by_due", ["running", "dueAt"]),

  /** The sweep's place in docUpdates, and the update ids it has seen inside the overlap window. */
  syncSweep: defineTable({
    watermark: v.number(),
    seen: v.array(v.object({ id: v.id("docUpdates"), t: v.number() })),
    /** Where the look back over the overlap stopped, when it had more to read; 0 when it read it all. */
    lookback: v.optional(v.number()),
  }),

  /** One open tab's presence (presence-wire.ts PresenceState), minus its cursor, which goes by batched replay. */
  presenceStates: defineTable({
    fileId: v.id("files"),
    /** The tab's Yjs awareness clientId, as a string. */
    session: v.string(),
    userId: v.string(),
    state: v.any(),
    updatedAt: v.number(),
  })
    .index("by_file", ["fileId"])
    .index("by_session", ["fileId", "session"]),

  /**
   * Every node's page, name and text: which page a node is on (MCP tools that take node ids without a page), and
   * search in file. One row per node, rewritten only when its page, name or text changes (syncWork publish).
   */
  nodeIndex: defineTable({
    fileId: v.id("files"),
    pageId: v.string(),
    nodeId: v.string(),
    name: v.string(),
    text: v.string(),
    /** name and text together, for the search index. */
    haystack: v.string(),
  })
    .index("by_node", ["fileId", "nodeId"])
    .index("by_page", ["fileId", "pageId"])
    .searchIndex("search", { searchField: "haystack", filterFields: ["fileId"] }),

  /** Nodes an MCP move took from one page and hasn't finished putting on another (paged-mcp.ts moveNodes). */
  pendingMoves: defineTable({ fileId: v.id("files"), nodeId: v.string(), fromPage: v.string(), toPage: v.string() })
    .index("by_node", ["fileId", "nodeId"])
    .index("by_file", ["fileId"]),

  /** Idempotency for server-side duplicates across pages: an op id, done once per page. */
  docOnce: defineTable({ fileId: v.id("files"), doc: docName, key: v.string(), result: v.any() }).index("by_key", [
    "fileId",
    "doc",
    "key",
  ]),

  /** An agent's presence in a file while it works: the frames it touched in the last 40 s (mcp/working.ts). */
  agentPresence: defineTable({
    fileId: v.id("files"),
    keyId: v.string(),
    name: v.string(),
    pageId: v.string(),
    nodeIds: v.array(v.string()),
    expiresAt: v.number(),
  })
    .index("by_file", ["fileId"])
    .index("by_key", ["fileId", "keyId"])
    .index("by_expiry", ["expiresAt"]),

  /**
   * Every stored blob by key (blobs.ts, lib/blobStore.ts): versions and page snapshots, uploads, thumbnails, fonts,
   * exports and library versions. The bytes are in Convex file storage (`storageId`) or, with `backend: "r2"`, in the
   * R2 bucket under the same key; this row is the index either way, so prefix deletes and lookups never list a bucket.
   */
  blobs: defineTable({
    key: v.string(),
    backend: v.optional(v.literal("r2")),
    storageId: v.optional(v.id("_storage")),
    size: v.number(),
    contentType: v.optional(v.string()),
    meta: v.record(v.string(), v.string()),
    /** The workspace whose storage this counts against (lib/storage.ts): uploads and team fonts only. */
    chargedTo: v.optional(v.id("teams")),
  })
    .index("by_key", ["key"])
    .index("by_storage", ["storageId"]),

  /** Bytes of uploads and team fonts each paying workspace keeps (lib/storage.ts), against its plan's storage. */
  storageUsage: defineTable({
    teamId: v.id("teams"),
    bytes: v.number(),
  }).index("by_team", ["teamId"]),

  /**
   * Room held for a copy of a file while its images are copied (docClone.ts): taken when the copy is made, drawn
   * down as each image is recorded, released when the copy is done. Counted as used until then, or until it expires.
   */
  storageHolds: defineTable({
    teamId: v.id("teams"),
    fileId: v.id("files"),
    bytes: v.number(),
    expiresAt: v.number(),
  })
    .index("by_team", ["teamId"])
    .index("by_file", ["fileId"]),

  /**
   * An upload the browser was handed a target for (uploads.ts): who may finish it, for which file or team, and what
   * it became. Finishing claims it once; finishing again returns the same result. Expired ones are cleared hourly.
   */
  pendingUploads: defineTable({
    kind: v.union(v.literal("asset"), v.literal("thumbnail"), v.literal("font")),
    fileId: v.optional(v.id("files")),
    teamId: v.optional(v.id("teams")),
    by: v.string(),
    backend: v.union(v.literal("convex"), v.literal("r2")),
    /** R2: where the browser puts the bytes; the server copies them under the serving key once checked. */
    stagingKey: v.optional(v.string()),
    /** Convex storage: the object the browser uploaded, bound to this upload when it is claimed. */
    storageId: v.optional(v.id("_storage")),
    claimedAt: v.optional(v.number()),
    result: v.optional(v.object({ key: v.string(), url: v.string(), fontId: v.optional(v.id("fonts")) })),
    expiresAt: v.number(),
  })
    .index("by_storage", ["storageId"])
    .index("by_expiry", ["expiresAt"]),

  /** Live sync's writes per hour, and whether that hour raised the alarm (usage.ts). */
  usageHours: defineTable({
    hour: v.number(),
    updates: v.number(),
    bytes: v.number(),
    indexWrites: v.number(),
    alerted: v.optional(v.boolean()),
  }).index("by_hour", ["hour"]),
};
