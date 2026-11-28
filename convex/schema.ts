import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { syncTables } from "./syncSchema";

// Users live in the Better Auth component; everything here refers to them by their auth user id (a string).

/**
 * Admins run the workspace, editors change files, viewers open every file. A guest is someone from outside
 * (a client's reviewer) who sees only what was shared with them (`grants`): they comment, export and read history
 * there, and nothing else. Guests never see members' addresses, hold no Scratchpad and can't connect agents.
 */
export const plan = v.union(v.literal("free"), v.literal("pro"), v.literal("agency"));

/** A workspace's subscription, as its Creem webhooks describe it. */
export const billingState = v.object({
  customerId: v.string(),
  subscriptionId: v.string(),
  /** Creem's subscription status: active, trialing, past_due, unpaid, scheduled_cancel, canceled, expired, paused. */
  status: v.string(),
  interval: v.union(v.literal("month"), v.literal("year")),
  /** Editor seats paid for (the subscription item's units). */
  seats: v.number(),
  periodEnd: v.optional(v.number()),
  /** Set when it will end at periodEnd (scheduled cancel). */
  cancelAt: v.optional(v.number()),
  /** The first failed payment of the current run; cleared by the next payment. */
  pastDueSince: v.optional(v.number()),
  /** Set by the dunning job 14 days after pastDueSince: the workspace is read only until it pays. */
  readOnlySince: v.optional(v.number()),
  /** Creem's updated_at of the subscription state applied last: an older event arriving late is skipped. */
  updatedAt: v.number(),
});

export const role = v.union(v.literal("admin"), v.literal("editor"), v.literal("viewer"), v.literal("guest"));

/** What a guest invite opens once accepted: a project (folder) and everything in it, or one file. */
export const grantTarget = v.object({
  folderId: v.optional(v.id("folders")),
  fileId: v.optional(v.id("files")),
});
export const fileAccess = v.union(v.literal("link"), v.literal("team"));

/**
 * The last attempt to get an invite link to its person. `copied` means an admin took the link to pass on by hand,
 * so no email carries the current link. `messageId` is the Email Service id, for tracing a send that never arrived.
 */
export const inviteDelivery = v.object({
  status: v.union(v.literal("sent"), v.literal("failed"), v.literal("not_configured"), v.literal("copied")),
  at: v.number(),
  messageId: v.optional(v.string()),
  reason: v.optional(v.string()),
});

/**
 * What kind of workspace a team is. The controller team is the "controller": its admins create client workspaces,
 * enter them, pause them and delete them (convex/organisations.ts). A "client" workspace belongs to another
 * company and is managed by the controller. Absent on teams from before client workspaces existed, which were all
 * the controller's own: lib/access.ts teamKind reads that as "controller".
 */
export const teamKind = v.union(v.literal("controller"), v.literal("client"));

/** What a controller or admin did, for the activity list on the Organisations page (convex/events.ts). */
export const eventKind = v.union(
  v.literal("org.created"),
  v.literal("org.renamed"),
  v.literal("org.paused"),
  v.literal("org.resumed"),
  v.literal("org.delete_scheduled"),
  v.literal("org.delete_cancelled"),
  v.literal("org.deleted"),
  v.literal("org.entered"),
  v.literal("org.left"),
  v.literal("member.joined"),
  v.literal("member.role_changed"),
  v.literal("member.removed"),
  v.literal("invite.sent"),
  v.literal("invite.revoked"),
  v.literal("guest.shared"),
  v.literal("guest.unshared"),
  v.literal("file.moved"),
  v.literal("file.copied"),
);

export default defineSchema({
  teams: defineTable({
    name: v.string(),
    /** Default access for new files: anyone with the link, or team members only. */
    defaultFileAccess: fileAccess,
    /** Controller or client workspace. Absent: controller (see teamKind). */
    kind: v.optional(teamKind),
    /** The controller team that made this client workspace. Only on client workspaces. */
    managedBy: v.optional(v.id("teams")),
    createdBy: v.optional(v.string()),
    /** Paused by the controller: its members land on a "paused" screen, pinned controller staff still get in. */
    suspendedAt: v.optional(v.number()),
    /** When the scheduled purge runs (organisations.ts). Set by "Delete", cleared by "Cancel deletion". */
    deleteAt: v.optional(v.number()),
    /**
     * What the controller turned on or off for a client workspace (lib/features.ts). A missing entry takes the
     * client default: agents and font uploads on. Controllers have everything on.
     */
    features: v.optional(
      v.object({
        agents: v.optional(v.boolean()),
        fontUploads: v.optional(v.boolean()),
      }),
    ),
    /**
     * Most members (not guests, not controller staff) the workspace may have. Absent: no limit. A client workspace's
     * is set by its controller; a billed workspace's follows its plan (convex/billing.ts).
     */
    seatLimit: v.optional(v.number()),
    /** The plan it pays for (lib/plans.ts). Absent: Free. Only read where billing is on. */
    plan: v.optional(plan),
    /** Its Creem subscription, as the last webhook left it (convex/billing.ts). Absent: never subscribed. */
    billing: v.optional(billingState),
  })
    .index("by_kind", ["kind"])
    .index("by_manager", ["managedBy"])
    .index("by_subscription", ["billing.subscriptionId"])
    .index("by_customer", ["billing.customerId"])
    .index("by_past_due", ["billing.pastDueSince"]),

  /** Creem webhook events already applied, by event id: a delivery repeated by Creem is answered and skipped. */
  billingEvents: defineTable({
    eventId: v.string(),
    type: v.string(),
    teamId: v.optional(v.id("teams")),
    receivedAt: v.number(),
  }).index("by_event", ["eventId"]),

  /**
   * A controller library or font family a client workspace may use, read only. The client sees it next to its own
   * (libraries.list, fonts.list) and its files can read the library through the Worker (libraries.readable).
   */
  teamShares: defineTable({
    fromTeamId: v.id("teams"),
    toTeamId: v.id("teams"),
    libraryFileId: v.optional(v.id("files")),
    fontFamily: v.optional(v.string()),
    sharedBy: v.string(),
  })
    .index("by_to", ["toTeamId"])
    .index("by_from", ["fromTeamId"])
    .index("by_library", ["libraryFileId"]),

  members: defineTable({
    teamId: v.id("teams"),
    userId: v.string(),
    // Copied from the auth user at join time, so member lists need no cross-component reads.
    email: v.string(),
    name: v.string(),
    role,
    lastSeenAt: v.number(),
    /**
     * Controller staff placed in a client workspace by the controller. A client admin can't remove or demote them,
     * and they get in while the workspace is paused. Absent on everyone else.
     */
    pinned: v.optional(v.boolean()),
  })
    .index("by_user", ["userId"])
    .index("by_team", ["teamId"])
    .index("by_team_role", ["teamId", "role"]),

  /**
   * What a guest can see in a workspace: a folder (a project, with every file in it and below it, now and later)
   * or one file. A guest with no live grant sees nothing. Grants past `expiresAt` count as gone.
   */
  grants: defineTable({
    teamId: v.id("teams"),
    userId: v.string(),
    folderId: v.optional(v.id("folders")),
    fileId: v.optional(v.id("files")),
    grantedBy: v.string(),
    expiresAt: v.optional(v.number()),
  })
    .index("by_user_team", ["userId", "teamId"])
    .index("by_team", ["teamId"])
    .index("by_folder", ["folderId"])
    .index("by_file", ["fileId"]),

  /** The workspace each person is working in, of the ones they belong to. Absent: their first membership. */
  workspaceChoices: defineTable({
    userId: v.string(),
    teamId: v.id("teams"),
  }).index("by_user", ["userId"]),

  /**
   * What controllers and admins did to workspaces and their people, for the activity list. `teamId` is the
   * workspace acted on; `actorId` who did it (their name copied, so the list survives their leaving).
   */
  events: defineTable({
    teamId: v.id("teams"),
    kind: eventKind,
    actorId: v.string(),
    actorName: v.string(),
    /** Who or what it was done to: a member's or invitee's name or address, a new team name. */
    subject: v.optional(v.string()),
    /** One more detail: the new role, the purge date. */
    detail: v.optional(v.string()),
    at: v.number(),
  })
    .index("by_team_at", ["teamId", "at"])
    .index("by_at", ["at"]),

  // "Last seen" for the Members table, apart from the member row: every query checks the caller's member row, so a
  // heartbeat written there re-ran every live query in the app each time it beat. members.lastSeenAt is the value
  // from before this table, read when someone has no row here yet.
  memberSeen: defineTable({
    teamId: v.id("teams"),
    memberId: v.id("members"),
    lastSeenAt: v.number(),
  })
    .index("by_member", ["memberId"])
    .index("by_team", ["teamId"]),

  invites: defineTable({
    teamId: v.id("teams"),
    email: v.string(),
    role,
    /** SHA-256 of the token in the link. The token itself is never stored. */
    tokenHash: v.string(),
    expiresAt: v.number(),
    /** Absent for the bootstrap invite an allowlisted admin issues to themself. */
    invitedBy: v.optional(v.string()),
    inviterName: v.optional(v.string()),
    /** Guest invites: what the guest will see, granted when they join. Absent on member invites. */
    grant: v.optional(grantTarget),
    /** Guest invites: when the grant should end, when the inviter set an end. */
    grantExpiresAt: v.optional(v.number()),
    /** When the current link was issued. Says nothing about whether an email went out: `delivery` does. */
    sentAt: v.number(),
    /** What happened to the current link. Absent on invites made before delivery was recorded. */
    delivery: v.optional(inviteDelivery),
    revokedAt: v.optional(v.number()),
    acceptedAt: v.optional(v.number()),
  })
    .index("by_token", ["tokenHash"])
    .index("by_email", ["email"])
    .index("by_team", ["teamId"]),

  folders: defineTable({
    teamId: v.id("teams"),
    name: v.string(),
    isProject: v.optional(v.boolean()),
    domain: v.optional(v.string()),
    imageStorageId: v.optional(v.id("_storage")),
    searchText: v.optional(v.string()),
    parentId: v.optional(v.id("folders")),
    createdBy: v.string(),
  })
    .index("by_team", ["teamId"])
    .index("by_team_parent", ["teamId", "parentId"])
    .index("by_team_project", ["teamId", "isProject"])
    .index("by_team_project_name", ["teamId", "isProject", "name"])
    .searchIndex("search_project_text", { searchField: "searchText", filterFields: ["teamId", "isProject"] }),

  files: defineTable({
    teamId: v.id("teams"),
    name: v.string(),
    folderId: v.optional(v.id("folders")),
    createdBy: v.string(),
    /** When the file's sync room last saw an edit (throttled), or when it was created. */
    lastEditedAt: v.number(),
    /** Who made that edit. Absent until the first edit. */
    lastEditedBy: v.optional(v.string()),
    /** Set when someone opens the file. */
    lastOpenedAt: v.optional(v.number()),
    archivedAt: v.optional(v.number()),
    archivedBy: v.optional(v.string()),
    isScratchpad: v.boolean(),
    /** The person a Scratchpad belongs to. Only set on Scratchpads. */
    ownerId: v.optional(v.string()),
    /** Blob key of the dashboard card's picture of the first page (thumbnails/<fileId>/), served at assetUrl(key). */
    thumbnailKey: v.optional(v.string()),
    /** When that picture was drawn. Absent on files whose thumbnail predates it. */
    thumbnailAt: v.optional(v.number()),
    /** The picture's format (lib/thumbnails.ts). Absent: 1, the first artboard alone, which is redrawn. */
    thumbnailFormat: v.optional(v.number()),
    /** Who can open the file by its link. Absent: the team's default (Scratchpads: team only). */
    access: v.optional(fileAccess),
    /** The random part of the file's share link, /f/<slug>. Made the first time someone asks for the link. */
    shareSlug: v.optional(v.string()),
  })
    .index("by_team", ["teamId"])
    .index("by_team_folder", ["teamId", "folderId"])
    .index("by_owner", ["ownerId"])
    .index("by_thumbnail", ["thumbnailKey"])
    .index("by_share_slug", ["shareSlug"]),

  /** Recents, which are per person: when each person last opened each file (or made it). */
  opens: defineTable({
    userId: v.string(),
    teamId: v.id("teams"),
    fileId: v.id("files"),
    openedAt: v.number(),
  })
    .index("by_user_team_opened", ["userId", "teamId", "openedAt"])
    .index("by_user_file", ["userId", "fileId"])
    .index("by_file", ["fileId"]),

  favorites: defineTable({
    userId: v.string(),
    fileId: v.id("files"),
  })
    .index("by_user", ["userId"])
    .index("by_user_file", ["userId", "fileId"])
    .index("by_file", ["fileId"]),

  /**
   * The icon library's picks per person (src/editor/icon-library): icons inserted lately, newest first, and their
   * favourites, each as "<set>:<name>" ("lucide:arrow-right").
   */
  iconPreferences: defineTable({
    userId: v.string(),
    recents: v.array(v.string()),
    favorites: v.array(v.string()),
  }).index("by_user", ["userId"]),

  /** Version history: each version's manifest is a blob (snapshots/<fileId>/..., lib/blobStore.ts), recorded here. */
  versions: defineTable({
    fileId: v.id("files"),
    teamId: v.id("teams"),
    /** Blob key of the manifest JSON, read through http.ts GET /docs/version. */
    key: v.string(),
    createdAt: v.number(),
    /** Who changed the file since the version before, most edits first. */
    createdBy: v.array(v.string()),
    /** How many changes (Yjs updates) this version covers. */
    edits: v.number(),
    /** Set for versions someone named; autosaves have none until renamed. */
    name: v.optional(v.string()),
    namedBy: v.optional(v.string()),
    bytes: v.optional(v.number()),
  }).index("by_file", ["fileId", "createdAt"]),

  /**
   * A comment thread, pinned to a node on a page: the pin sits at `offset` from the node's top left (world units),
   * so it moves with the node. `x` and `y` are where it was placed on the page, for when the node is gone.
   */
  commentThreads: defineTable({
    fileId: v.id("files"),
    teamId: v.id("teams"),
    pageId: v.string(),
    nodeId: v.optional(v.string()),
    offset: v.object({ x: v.number(), y: v.number() }),
    x: v.number(),
    y: v.number(),
    createdBy: v.string(),
    lastActivityAt: v.number(),
    lastActivityBy: v.string(),
    replyCount: v.number(),
    resolvedAt: v.optional(v.number()),
    resolvedBy: v.optional(v.string()),
  }).index("by_file", ["fileId", "lastActivityAt"]),

  comments: defineTable({
    threadId: v.id("commentThreads"),
    fileId: v.id("files"),
    authorId: v.string(),
    body: v.string(),
    /** Team members @mentioned in the body. */
    mentions: v.array(v.string()),
    editedAt: v.optional(v.number()),
  }).index("by_thread", ["threadId"]),

  /** When someone last read a thread. A thread with activity since, by someone else, is unread for them. */
  commentReads: defineTable({
    userId: v.string(),
    threadId: v.id("commentThreads"),
    fileId: v.id("files"),
    readAt: v.number(),
  })
    .index("by_user_thread", ["userId", "threadId"])
    .index("by_user_file", ["userId", "fileId"])
    .index("by_thread", ["threadId"]),

  /**
   * What a deleted file left outside Convex (R2 objects), until the Worker confirms it is
   * gone. Kept after success as a record; retried with backoff, and replayable when the gateway was unreachable.
   */
  /** An @mention waiting to be emailed. Mentions for one person within a short window go out as one email. */
  mentionNotices: defineTable({
    userId: v.string(),
    fileId: v.id("files"),
    threadId: v.id("commentThreads"),
    commentId: v.id("comments"),
    authorId: v.string(),
    sentAt: v.optional(v.number()),
  })
    .index("by_user_sent", ["userId", "sentAt"])
    .index("by_comment", ["commentId"])
    .index("by_file", ["fileId"]),

  purges: defineTable({
    /** The deleted file, or for a "teamFonts" purge the deleted team whose uploaded fonts go. */
    fileId: v.string(),
    kind: v.optional(v.literal("teamFonts")),
    status: v.union(v.literal("pending"), v.literal("done"), v.literal("waiting"), v.literal("failed")),
    attempts: v.number(),
    lastError: v.optional(v.string()),
    /** What the purge removed: stored blobs (`room` is always false since the docs moved into Convex). */
    removed: v.optional(v.object({ objects: v.number(), room: v.boolean() })),
    doneAt: v.optional(v.number()),
  })
    .index("by_file", ["fileId"])
    .index("by_status", ["status"]),

  /** Team font uploads: one row per weight and style of a family, the file itself a blob under `key`. */
  fonts: defineTable({
    teamId: v.id("teams"),
    family: v.string(),
    weight: v.number(),
    style: v.union(v.literal("normal"), v.literal("italic")),
    /** Blob key, fonts/<teamId>/<random>.<ext>, served at assetUrl(key) (lib/assets.ts). */
    key: v.string(),
    format: v.union(v.literal("woff2"), v.literal("woff"), v.literal("ttf"), v.literal("otf")),
    fileName: v.string(),
    size: v.number(),
    uploadedBy: v.string(),
  })
    .index("by_team", ["teamId"])
    .index("by_team_face", ["teamId", "family", "weight", "style"]),

  accessKeys: defineTable({
    teamId: v.id("teams"),
    name: v.string(),
    /** SHA-256 of the full key. The key is shown once, at creation, and never stored. */
    hash: v.string(),
    prefix: v.string(),
    last4: v.string(),
    lastUsedAt: v.optional(v.number()),
    createdBy: v.string(),
    revokedAt: v.optional(v.number()),
    /**
     * The creator's role when the key was made. A key never does more than this, nor more than its creator can
     * today, so demoting someone narrows their keys too. Absent on keys made before roles were recorded.
     */
    role: v.optional(role),
    /** MCP tool calls made with the key, ever. */
    callCount: v.optional(v.number()),
    /** The MCP client that last connected with the key ("claude-code"), for the agent's name on the canvas. */
    clientName: v.optional(v.string()),
  })
    .index("by_team", ["teamId"])
    .index("by_hash", ["hash"]),

  /**
   * An MCP client someone connected by signing in with their Straye account (OAuth), on one team. The tokens live
   * in the Better Auth component (oauthAccessToken, oauthRefreshToken, oauthConsent); this row is the agent the
   * team sees: its name on the canvas and in history (`agent:<grantId>`), its usage, and revocation. Made on the
   * client's first MCP request. Revoked rows stay, so history keeps naming the agent.
   */
  agentGrants: defineTable({
    teamId: v.id("teams"),
    userId: v.string(),
    /** The OAuth client_id the client registered. */
    clientId: v.string(),
    /** The name the client registered with ("Claude Code (straye)"). */
    clientName: v.string(),
    /** How the agent shows up: "Claude Code for Tamsin". */
    name: v.string(),
    lastUsedAt: v.optional(v.number()),
    callCount: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
  })
    .index("by_team", ["teamId"])
    .index("by_user", ["userId"])
    .index("by_client_user", ["clientId", "userId"]),

  /** MCP tool calls per agent (an access key or an OAuth grant) per UTC day, for "Tool calls this week". */
  mcpUsage: defineTable({
    teamId: v.id("teams"),
    keyId: v.optional(v.id("accessKeys")),
    grantId: v.optional(v.id("agentGrants")),
    /** "2026-09-30", UTC. */
    day: v.string(),
    count: v.number(),
  })
    .index("by_team_day", ["teamId", "day"])
    .index("by_key_day", ["keyId", "day"])
    .index("by_grant_day", ["grantId", "day"]),

  /**
   * The file each person is looking at, reported by the editor when it gains focus, changes page or changes the
   * selection. MCP tools that take no fileId ("the file the user is looking at") and get_selection read it.
   */
  editorFocus: defineTable({
    userId: v.string(),
    teamId: v.id("teams"),
    fileId: v.id("files"),
    pageId: v.optional(v.string()),
    selection: v.array(v.string()),
    at: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_file", ["fileId"]),

  /**
   * A file published as a team library (components and tokens), one row per file, pointing at its latest version.
   * Files that use it keep their own copy in their doc (packages/doc components.ts) and compare versions with this.
   */
  libraries: defineTable({
    fileId: v.id("files"),
    teamId: v.id("teams"),
    version: v.number(),
    /** Blob key of the latest version's JSON (libraries/<fileId>/...), read through libraries.latest. */
    key: v.string(),
    publishedAt: v.number(),
    publishedBy: v.string(),
    componentCount: v.number(),
    tokenCount: v.number(),
    /** What changed, as the publisher wrote it. */
    note: v.optional(v.string()),
  })
    .index("by_team", ["teamId"])
    .index("by_file", ["fileId"]),

  /** Every published version of a library, newest last. */
  libraryVersions: defineTable({
    fileId: v.id("files"),
    teamId: v.id("teams"),
    version: v.number(),
    key: v.string(),
    publishedAt: v.number(),
    publishedBy: v.string(),
    componentCount: v.number(),
    tokenCount: v.number(),
    note: v.optional(v.string()),
  }).index("by_file", ["fileId", "version"]),

  // Live documents, presence and per-file sync state (syncSchema.ts).
  ...syncTables,
});
