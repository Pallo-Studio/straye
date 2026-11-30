import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { recordOpen } from "./files";
import { teamFontList } from "./fonts";
import { memberMutation, refuse } from "./lib/access";
import { cleanFileName, requireFile, visibleFile } from "./lib/files";
import { type KeyAccess, keyAccess, keyAccessRecording, requireKeyRole, utcDay } from "./lib/keys";
import { limitOrThrow, spendMcpCall } from "./lib/limits";
import { peopleOf } from "./lib/people";
import { billedTeam, readOnly } from "./lib/plans";
import { seedShell } from "./lib/seed";
import { holdRoomForCopies } from "./lib/storage";
import { role } from "./schema";

// The file and team data of the MCP server (<CONVEX_SITE_URL>/mcp, lib/mcpHttp.ts). Every MCP request comes with an
// access key or an OAuth access token ("sign in with your Straye account"); the /mcp HTTP action and the tool call's
// Node action (mcpTools.ts) call these through lib/mcpOps.ts. Each function takes the bearer's SHA-256 and resolves
// it afresh (convex/lib/keys.ts), so a revoked key or connection stops working on its very next call. Node, page and
// token tools run on the live docs instead (docOps.ts).

const identity = v.object({
  kind: v.union(v.literal("key"), v.literal("oauth")),
  /** The agent's id: the access key's, or the OAuth grant's. Its edits carry `agent:<keyId>`. */
  keyId: v.string(),
  /** The agent's name: the key's, or "Claude Code for Tamsin". */
  keyName: v.string(),
  clientName: v.union(v.null(), v.string()),
  userId: v.string(),
  userName: v.string(),
  teamId: v.id("teams"),
  teamName: v.string(),
  role,
});

async function identityOf(ctx: QueryCtx, access: KeyAccess) {
  const billed = await billedTeam(ctx, access.team);
  return {
    kind: access.agent.kind,
    keyId: access.agent.id,
    keyName: access.agent.name,
    clientName: access.agent.clientName,
    userId: access.userId,
    userName: access.member.name,
    teamId: access.team._id,
    teamName: access.team.name,
    // An unpaid workspace past its grace period is read only for agents too (lib/plans.ts readOnly).
    role: access.role !== "viewer" && readOnly(billed) ? ("viewer" as const) : access.role,
  };
}

/**
 * Who a key or token acts as. Called on every MCP request (initialize also names the client for the agent
 * indicator). An OAuth connection's first request records its grant.
 */
export const identify = internalMutation({
  args: { hash: v.string(), clientName: v.optional(v.string()) },
  returns: identity,
  handler: async (ctx, { hash, clientName }) => {
    const access = await keyAccessRecording(ctx, hash);
    const name = clientName?.trim().slice(0, 60);
    if (access.key && name && name !== access.key.clientName) {
      await ctx.db.patch(access.key._id, { clientName: name });
      access.agent.clientName = name;
    }
    return identityOf(ctx, access);
  },
});

/** Every tool call: checks the key or token, then counts the call and stamps the agent's last use. */
export const begin = internalMutation({
  args: {
    hash: v.string(),
    tool: v.string(),
    /** A call the local server (`straye mcp`) runs on the person's own machine: counted, but free of the weekly cap. */
    local: v.optional(v.boolean()),
  },
  returns: identity,
  handler: async (ctx, { hash, local }) => {
    const access = await keyAccessRecording(ctx, hash);
    // A runaway agent loop stops at the burst limit; the workspace's plan sets how many calls a week it gets.
    // Refused calls aren't counted below (the mutation rolls back).
    await limitOrThrow(ctx, "mcpBurst", access.key?._id ?? access.grant?._id ?? access.team._id);
    // Local calls run their doc work on the person's machine and cost the service a read and a write, so the weekly
    // allowance (sized for the cloud path) doesn't apply to them.
    if (!local) await spendMcpCall(ctx, await billedTeam(ctx, access.team));
    const now = Date.now();
    const day = utcDay(now);
    if (access.key) {
      const keyId = access.key._id;
      await ctx.db.patch(keyId, { lastUsedAt: now, callCount: (access.key.callCount ?? 0) + 1 });
      const usage = await ctx.db
        .query("mcpUsage")
        .withIndex("by_key_day", (q) => q.eq("keyId", keyId).eq("day", day))
        .first();
      if (usage) await ctx.db.patch(usage._id, { count: usage.count + 1 });
      else await ctx.db.insert("mcpUsage", { teamId: access.team._id, keyId, day, count: 1 });
    } else if (access.grant) {
      const grantId = access.grant._id;
      await ctx.db.patch(grantId, { lastUsedAt: now, callCount: (access.grant.callCount ?? 0) + 1 });
      const usage = await ctx.db
        .query("mcpUsage")
        .withIndex("by_grant_day", (q) => q.eq("grantId", grantId).eq("day", day))
        .first();
      if (usage) await ctx.db.patch(usage._id, { count: usage.count + 1 });
      else await ctx.db.insert("mcpUsage", { teamId: access.team._id, grantId, day, count: 1 });
    }
    return identityOf(ctx, access);
  },
});

// ---- Files ----

const fileSummary = v.object({
  id: v.string(),
  name: v.string(),
  updatedAt: v.number(),
  createdAt: v.number(),
});

const focusView = v.union(
  v.null(),
  v.object({ fileId: v.string(), pageId: v.union(v.null(), v.string()), selection: v.array(v.string()) }),
);

async function focusOf(ctx: QueryCtx, userId: string) {
  return ctx.db
    .query("editorFocus")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
}

const touchedAt = (file: Doc<"files">) => Math.max(file.lastOpenedAt ?? 0, file.lastEditedAt);

/** list_files: the file the person is looking at first, then the team's files by last touch. */
export const listFiles = internalQuery({
  args: { hash: v.string(), limit: v.optional(v.number()) },
  returns: v.object({
    teamId: v.string(),
    teamName: v.string(),
    files: v.array(v.object({ ...fileSummary.fields, open: v.optional(v.boolean()), active: v.optional(v.boolean()) })),
    count: v.number(),
  }),
  handler: async (ctx, { hash, limit }) => {
    const access = await keyAccess(ctx, hash);
    const all = await ctx.db
      .query("files")
      .withIndex("by_team", (q) => q.eq("teamId", access.team._id))
      .collect();
    const focus = await focusOf(ctx, access.userId);
    const files = all
      .filter((file) => file.archivedAt === undefined && (!file.isScratchpad || file.ownerId === access.userId))
      .sort((a, b) => {
        const aOpen = focus?.fileId === a._id ? 1 : 0;
        const bOpen = focus?.fileId === b._id ? 1 : 0;
        return bOpen - aOpen || touchedAt(b) - touchedAt(a);
      });
    const take = Math.min(Math.max(Math.floor(limit ?? 50), 1), 200);
    return {
      teamId: access.team._id,
      teamName: access.team.name,
      files: files.slice(0, take).map((file) => ({
        id: file._id,
        name: file.name,
        updatedAt: touchedAt(file),
        createdAt: file._creationTime,
        ...(focus?.fileId === file._id ? { open: true, active: true } : {}),
      })),
      count: files.length,
    };
  },
});

function fileIdFrom(ctx: QueryCtx, raw: string): Id<"files"> {
  const id = ctx.db.normalizeId("files", raw);
  if (!id) refuse(`File not found: "${raw}".`);
  return id;
}

/** One file the key may see, with where its owner is looking in it (null when they're elsewhere). */
export const file = internalQuery({
  args: { hash: v.string(), fileId: v.optional(v.string()) },
  returns: v.object({ ...fileSummary.fields, focus: focusView }),
  handler: async (ctx, { hash, fileId }) => {
    const access = await keyAccess(ctx, hash);
    const focus = await focusOf(ctx, access.userId);
    let row: Doc<"files"> | null;
    if (fileId) row = await visibleFile(ctx, access, fileIdFrom(ctx, fileId));
    else {
      if (!focus) refuse("No file is open in Straye right now. Pass a fileId, or call list_files to find one.");
      row = await visibleFile(ctx, access, focus.fileId);
    }
    if (!row)
      refuse(`File not found: "${fileId ?? focus?.fileId}". It may have been deleted, or it is not yours to see.`);
    const here = focus && focus.fileId === row._id;
    return {
      id: row._id,
      name: row.name,
      updatedAt: touchedAt(row),
      createdAt: row._creationTime,
      focus: here ? { fileId: row._id, pageId: focus.pageId ?? null, selection: focus.selection } : null,
    };
  },
});

/** open_file: the file moves to the top of Recents, like opening it in the app. */
export const openFile = internalMutation({
  args: { hash: v.string(), fileId: v.string() },
  returns: v.null(),
  handler: async (ctx, { hash, fileId }) => {
    const access = await keyAccess(ctx, hash);
    const row = await requireFile(ctx, access, fileIdFrom(ctx, fileId));
    const now = Date.now();
    await ctx.db.patch(row._id, { lastOpenedAt: now });
    await recordOpen(ctx, access, row._id, now);
    return null;
  },
});

/** create_file. A clone's docs and images are copied from the original once this row exists (docClone.ts). */
export const createFile = internalMutation({
  args: { hash: v.string(), name: v.optional(v.string()), cloneFileId: v.optional(v.string()) },
  returns: v.object({
    id: v.string(),
    name: v.string(),
    clonedFrom: v.union(v.null(), v.string()),
  }),
  handler: async (ctx, { hash, name, cloneFileId }) => {
    const access = await keyAccess(ctx, hash);
    await requireKeyRole(ctx, access, "editor");
    const source = cloneFileId ? await requireFile(ctx, access, fileIdFrom(ctx, cloneFileId)) : null;
    const now = Date.now();
    const finalName = name?.trim() ? cleanFileName(name) : source ? cleanFileName(`${source.name} copy`) : "Untitled";
    const id = await ctx.db.insert("files", {
      teamId: access.team._id,
      name: finalName,
      folderId: source && !source.isScratchpad ? source.folderId : undefined,
      createdBy: access.userId,
      lastEditedAt: now,
      lastOpenedAt: now,
      isScratchpad: false,
      thumbnailKey: source?.thumbnailKey,
    });
    if (source) await holdRoomForCopies(ctx, [{ id, from: source._id }], access.team);
    // A clone's docs are copied from the original; a new file starts with its first page.
    if (source) await ctx.scheduler.runAfter(0, internal.docClone.cloneFile, { from: source._id, to: id });
    else await seedShell(ctx, id);
    // Recents are per person and read from opens: without a row, a file an agent made never showed up in its
    // owner's Recents, only under Files.
    await recordOpen(ctx, access, id, now);
    return {
      id,
      name: finalName,
      clonedFrom: source?._id ?? null,
    };
  },
});

// ---- Team fonts ----

const teamFont = v.object({
  family: v.string(),
  weight: v.number(),
  style: v.union(v.literal("normal"), v.literal("italic")),
  url: v.string(),
});

const fontRefs = (fonts: Awaited<ReturnType<typeof teamFontList>>) =>
  fonts.map(({ family, weight, style, url }) => ({ family, weight, style, url }));

/** The key's team's uploaded fonts, for get_font_family_info. */
export const teamFonts = internalQuery({
  args: { hash: v.string() },
  returns: v.array(teamFont),
  handler: async (ctx, { hash }) => {
    const access = await keyAccess(ctx, hash);
    return fontRefs(await teamFontList(ctx, access.team._id));
  },
});

/**
 * The fonts a file's team uploaded, for the render page screenshots and exports are drawn from. No key: the MCP
 * tool call (or the thumbnail drawer) asks only once it has checked the file.
 */
export const fileFonts = internalQuery({
  args: { fileId: v.string() },
  returns: v.array(teamFont),
  handler: async (ctx, { fileId }) => {
    const id = ctx.db.normalizeId("files", fileId);
    const file = id ? await ctx.db.get(id) : null;
    return file ? fontRefs(await teamFontList(ctx, file.teamId)) : [];
  },
});

// ---- Where the person is looking, reported by the editor ----

/** The editor calls this when a file gains focus, the page changes or the selection changes (debounced). */
export const focus = memberMutation({
  args: { fileId: v.id("files"), pageId: v.optional(v.string()), selection: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, { fileId, pageId, selection }) => {
    const row = await visibleFile(ctx, ctx.access, fileId);
    if (!row) return null;
    const trimmed = selection.slice(0, 500);
    const existing = await focusOf(ctx, ctx.access.userId);
    const next = { teamId: ctx.access.team._id, fileId, pageId, selection: trimmed, at: Date.now() };
    if (existing) await ctx.db.patch(existing._id, next);
    else await ctx.db.insert("editorFocus", { userId: ctx.access.userId, ...next });
    return null;
  },
});

// ---- Comments ----
// The four comment tools on the comment tables (convex/comments.ts), in fixed result shapes. The docs hold
// the pages, so the MCP tool passes the page order in (for the default "page" sort) and fills in `pageName` and
// `node` afterwards; they leave here as null. A thread pinned to a spot on the page rather than a node reads as
// pinned to the page root, `root_node_<pageId>`, so every thread has a node. Agents act as `agent:<accessKeyId>` or
// `agent:<agentGrantId>`, which version history and the comment panel show as the agent's name
// (convex/lib/people.ts).

const PREVIEW_SUFFIX = "... [truncated]";

type Thread = { thread: Doc<"commentThreads">; messages: Doc<"comments">[] };
type Names = (userId: string) => Promise<string | null>;

const statusOf = (thread: Doc<"commentThreads">) => (thread.resolvedAt === undefined ? "open" : "resolved");
const pinOf = (thread: Doc<"commentThreads">) => thread.nodeId ?? `root_node_${thread.pageId}`;
const createdOf = (row: { _creationTime: number }) => Math.round(row._creationTime);
const updatedOf = (message: Doc<"comments">) => Math.round(message.editedAt ?? message._creationTime);
// A new thread's activity is stamped a moment before the row's own creation time; never read as older than itself.
const threadUpdatedOf = (thread: Doc<"commentThreads">) =>
  Math.round(Math.max(thread.lastActivityAt, thread._creationTime));

/** Threads with at least one comment (deleting the first comment deletes the thread, so there are no empty ones). */
async function threadsOf(ctx: QueryCtx, fileId: Id<"files">): Promise<Thread[]> {
  const rows = await ctx.db
    .query("commentThreads")
    .withIndex("by_file", (q) => q.eq("fileId", fileId))
    .collect();
  const threads: Thread[] = [];
  for (const thread of rows) {
    const messages = await ctx.db
      .query("comments")
      .withIndex("by_thread", (q) => q.eq("threadId", thread._id))
      .collect();
    if (messages.length) threads.push({ thread, messages });
  }
  return threads;
}

async function namesFor(ctx: QueryCtx, teamId: Id<"teams">): Promise<Names> {
  const who = await peopleOf(ctx, teamId);
  return async (userId) => (await who(userId)).name || null;
}

async function threadIn(ctx: QueryCtx, fileId: Id<"files">, raw: string): Promise<Thread> {
  const id = ctx.db.normalizeId("commentThreads", raw);
  const thread = id ? await ctx.db.get(id) : null;
  const messages =
    thread?.fileId === fileId
      ? await ctx.db
          .query("comments")
          .withIndex("by_thread", (q) => q.eq("threadId", thread._id))
          .collect()
      : [];
  if (!thread || !messages.length)
    throw new ConvexError({ code: "not_found", message: `Comment thread not found: ${raw}` });
  return { thread, messages };
}

/** A message preview: at most `length` characters, the cut marked, never splitting a surrogate pair. */
function preview(body: string, length: number): { text: string; truncated: boolean } {
  if (body.length <= length) return { text: body, truncated: false };
  let cut = body.slice(0, Math.max(0, length - PREVIEW_SUFFIX.length));
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return { text: `${cut}${PREVIEW_SUFFIX}`, truncated: true };
}

const int = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(Math.max(Math.floor(value), min), max) : fallback;
const str = (value: unknown) => (typeof value === "string" && value ? value : undefined);

export const listCommentThreads = internalQuery({
  args: {
    hash: v.string(),
    fileId: v.string(),
    // The tool's arguments, checked here the way the tool's schema describes them.
    query: v.any(),
    pageOrder: v.optional(v.array(v.string())),
  },
  returns: v.object({
    commentThreads: v.array(v.any()),
    count: v.number(),
    offset: v.number(),
    truncated: v.optional(v.boolean()),
    truncatedMessage: v.optional(v.string()),
  }),
  handler: async (ctx, { hash, fileId, query, pageOrder = [] }) => {
    const access = await keyAccess(ctx, hash);
    const file = await requireFile(ctx, access, fileIdFrom(ctx, fileId));
    const args = (query && typeof query === "object" ? query : {}) as Record<string, unknown>;
    const me = (id: string | undefined) => (id === "current-user" ? access.userId : id);
    const status = args.status === "resolved" || args.status === "all" ? args.status : "open";
    const limit = int(args.limit, 50, 1, 200);
    const offset = int(args.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const previewLength = int(args.previewLength, 240, 20, 1000);
    let pageId = str(args.pageId);
    if (!pageId && args.currentPageOnly === true) {
      // The page the key's owner is looking at, or the page the file opens on when they're elsewhere.
      const focus = await focusOf(ctx, access.userId);
      pageId = (focus?.fileId === file._id ? focus.pageId : undefined) ?? pageOrder[0];
    }
    const nodeId = str(args.nodeId);
    const participant = me(str(args.participantUserId));
    const starter = me(str(args.threadAuthorUserId));
    const search = str(args.search)?.trim().toLocaleLowerCase();
    const firstOnly = args.searchScope === "first-message";
    const name = await namesFor(ctx, file.teamId);

    const matches: Thread[] = [];
    for (const entry of await threadsOf(ctx, file._id)) {
      const { thread, messages } = entry;
      if (pageId && thread.pageId !== pageId) continue;
      if (nodeId && pinOf(thread) !== nodeId) continue;
      if (starter && thread.createdBy !== starter) continue;
      if (participant && !messages.some((message) => message.authorId === participant)) continue;
      if (status !== "all" && statusOf(thread) !== status) continue;
      if (search) {
        const first = messages[0] as Doc<"comments">;
        const lines = firstOnly
          ? [await name(first.authorId), first.body]
          : [
              await name(thread.createdBy),
              ...(await Promise.all(messages.map((message) => name(message.authorId)))),
              ...messages.map((message) => message.body),
            ];
        if (!lines.filter(Boolean).join("\n").toLocaleLowerCase().includes(search)) continue;
      }
      matches.push(entry);
    }

    const direction = args.sortDirection === "desc" ? -1 : 1;
    const sortField = args.sortField === "createdAt" || args.sortField === "updatedAt" ? args.sortField : "page";
    const pageIndex = (id: string) => {
      const index = pageOrder.indexOf(id);
      return index === -1 ? Number.MAX_SAFE_INTEGER : index;
    };
    matches.sort((a, b) =>
      sortField === "page"
        ? (pageIndex(a.thread.pageId) - pageIndex(b.thread.pageId)) * direction ||
          a.thread._creationTime - b.thread._creationTime
        : sortField === "createdAt"
          ? (a.thread._creationTime - b.thread._creationTime) * direction
          : (threadUpdatedOf(a.thread) - threadUpdatedOf(b.thread)) * direction,
    );

    const page = matches.slice(offset, offset + limit);
    const commentThreads = await Promise.all(
      page.map(async ({ thread, messages }) => {
        const first = messages[0] as Doc<"comments">;
        const cut = preview(first.body, previewLength);
        return {
          commentThreadId: thread._id,
          pageId: thread.pageId,
          pageName: null,
          nodeId: pinOf(thread),
          node: null,
          status: statusOf(thread),
          createdAt: createdOf(thread),
          updatedAt: threadUpdatedOf(thread),
          messageCount: messages.length,
          replyCount: Math.max(0, messages.length - 1),
          authorUserId: thread.createdBy,
          authorDisplayName: await name(thread.createdBy),
          firstMessagePreview: {
            messageId: first._id,
            authorUserId: first.authorId,
            authorDisplayName: await name(first.authorId),
            text: cut.text,
            truncated: cut.truncated,
            createdAt: createdOf(first),
            updatedAt: updatedOf(first),
          },
        };
      }),
    );
    const truncated = offset + page.length < matches.length;
    return {
      commentThreads,
      count: matches.length,
      offset,
      ...(truncated
        ? {
            truncated: true,
            truncatedMessage: `Showing ${page.length} of ${matches.length} matching comment threads. Increase offset to see more.`,
          }
        : {}),
    };
  },
});

export const getCommentThread = internalQuery({
  args: { hash: v.string(), fileId: v.string(), commentThreadId: v.string() },
  returns: v.any(),
  handler: async (ctx, { hash, fileId, commentThreadId }) => {
    const access = await keyAccess(ctx, hash);
    const file = await requireFile(ctx, access, fileIdFrom(ctx, fileId));
    const { thread, messages } = await threadIn(ctx, file._id, commentThreadId);
    const name = await namesFor(ctx, file.teamId);
    return {
      commentThreadId: thread._id,
      pageId: thread.pageId,
      pageName: null,
      nodeId: pinOf(thread),
      node: null,
      status: statusOf(thread),
      xOffset: thread.offset.x,
      yOffset: thread.offset.y,
      createdAt: createdOf(thread),
      updatedAt: threadUpdatedOf(thread),
      authorUserId: thread.createdBy,
      authorDisplayName: await name(thread.createdBy),
      messageCount: messages.length,
      replyCount: Math.max(0, messages.length - 1),
      messages: await Promise.all(
        messages.map(async (message) => ({
          messageId: message._id,
          authorUserId: message.authorId,
          authorDisplayName: await name(message.authorId),
          text: message.body,
          mentions: message.mentions,
          // Straye comments have no reactions or attachments; the fields stay so the result shape stays fixed.
          reactions: [],
          attachments: [],
          createdAt: createdOf(message),
          updatedAt: updatedOf(message),
        })),
      ),
    };
  },
});

export const listCommentThreadAuthors = internalQuery({
  args: { hash: v.string(), fileId: v.string(), pageId: v.optional(v.string()) },
  returns: v.object({
    authors: v.array(
      v.object({
        userId: v.string(),
        displayName: v.union(v.null(), v.string()),
        threadsStarted: v.number(),
        messageCount: v.number(),
        lastActivityAt: v.number(),
      }),
    ),
    count: v.number(),
  }),
  handler: async (ctx, { hash, fileId, pageId }) => {
    const access = await keyAccess(ctx, hash);
    const file = await requireFile(ctx, access, fileIdFrom(ctx, fileId));
    type Tally = { userId: string; threadsStarted: number; messageCount: number; lastActivityAt: number };
    const tally = new Map<string, Tally>();
    const entry = (userId: string) => {
      const row = tally.get(userId) ?? { userId, threadsStarted: 0, messageCount: 0, lastActivityAt: 0 };
      tally.set(userId, row);
      return row;
    };
    for (const { thread, messages } of await threadsOf(ctx, file._id)) {
      if (pageId && thread.pageId !== pageId) continue;
      const starter = entry(thread.createdBy);
      starter.threadsStarted++;
      starter.lastActivityAt = Math.max(starter.lastActivityAt, createdOf(thread));
      for (const message of messages) {
        const author = entry(message.authorId);
        author.messageCount++;
        author.lastActivityAt = Math.max(author.lastActivityAt, updatedOf(message));
      }
    }
    const name = await namesFor(ctx, file.teamId);
    const authors = await Promise.all(
      [...tally.values()]
        .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
        .map(async (row) => ({
          userId: row.userId,
          displayName: await name(row.userId),
          threadsStarted: row.threadsStarted,
          messageCount: row.messageCount,
          lastActivityAt: row.lastActivityAt,
        })),
    );
    return { authors, count: authors.length };
  },
});

/** Resolves or reopens a thread as the agent, like the resolve button: the thread's activity names the agent. */
export const setCommentThreadStatus = internalMutation({
  args: { hash: v.string(), fileId: v.string(), commentThreadId: v.string(), status: v.string() },
  returns: v.object({ commentThreadId: v.string(), status: v.string() }),
  handler: async (ctx, { hash, fileId, commentThreadId, status }) => {
    const access = await keyAccess(ctx, hash);
    await requireKeyRole(ctx, access, "editor");
    if (status !== "open" && status !== "resolved")
      throw new ConvexError({ code: "invalid", message: `Invalid status "${status}". Use "open" or "resolved".` });
    const file = await requireFile(ctx, access, fileIdFrom(ctx, fileId));
    const { thread } = await threadIn(ctx, file._id, commentThreadId);
    if (statusOf(thread) !== status) {
      const agent = `agent:${access.agent.id}`;
      const now = Date.now();
      await ctx.db.patch(thread._id, {
        ...(status === "resolved"
          ? { resolvedAt: now, resolvedBy: agent }
          : { resolvedAt: undefined, resolvedBy: undefined }),
        lastActivityAt: now,
        lastActivityBy: agent,
      });
    }
    return { commentThreadId: thread._id, status };
  },
});
