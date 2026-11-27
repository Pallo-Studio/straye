import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fileView, views } from "./files";
import { insertInvite, inviteOutcome, type Outcome, sendInvite } from "./invites";
import {
  type Access,
  adminMutation,
  adminQuery,
  editorMutation,
  guestQuery,
  memberQuery,
  publicFunction,
  refuse,
  requireRole,
} from "./lib/access";
import { randomToken, sha256Hex } from "./lib/crypto";
import { recordEvent } from "./lib/events";
import { requireFile, requireFolder } from "./lib/files";
import { folderChain, grantsOpenFile, grantsOpenFolder, liveGrantsFor } from "./lib/grants";
import { isEmail, normalizeEmail } from "./lib/text";
import { grantTarget } from "./schema";

// Guests: people from outside the workspace (a client's reviewers) who see only what was shared with them, a
// project or a file at a time, and comment there. Editors and admins share; the Members page lists guests, promotes
// them to members and removes them. A guest's own dashboard is `shared`: the projects and files open to them.

export const GRANT_DURATIONS_DAYS = [30, 90] as const;

/** A folder (a project) or a file to share; exactly one of the two. */
async function target(ctx: QueryCtx, access: Access, args: { folderId?: Id<"folders">; fileId?: Id<"files"> }) {
  if (args.folderId && args.fileId) refuse("Share a project or a file, not both at once.");
  if (args.folderId) {
    const folder = await requireFolder(ctx, access, args.folderId);
    return { kind: "folder" as const, folder, name: folder.name, grant: { folderId: folder._id } };
  }
  if (args.fileId) {
    const file = await requireFile(ctx, access, args.fileId);
    if (file.isScratchpad) refuse("Your Scratchpad is yours alone.");
    return { kind: "file" as const, file, name: file.name, grant: { fileId: file._id } };
  }
  return refuse("Pick a project or a file to share.");
}

async function guestsOn(ctx: QueryCtx, teamId: Id<"teams">) {
  return (
    await ctx.db
      .query("members")
      .withIndex("by_team_role", (q) => q.eq("teamId", teamId).eq("role", "guest"))
      .collect()
  ).sort((a, b) => a.name.localeCompare(b.name));
}

const expiresFrom = (days: number | undefined, now = Date.now()) =>
  days === undefined ? undefined : now + days * 24 * 60 * 60 * 1000;

// ---- Sharing with guests ----

/** Who the share action is, read with its own identity: an editor or admin of the current workspace. */
export const sharer = internalQuery({
  args: { folderId: v.optional(v.id("folders")), fileId: v.optional(v.id("files")) },
  returns: v.object({
    userId: v.string(),
    name: v.string(),
    teamId: v.id("teams"),
    teamName: v.string(),
    targetName: v.string(),
    grant: grantTarget,
  }),
  handler: async (ctx, args) => {
    const access = await requireRole(ctx, "editor");
    const what = await target(ctx, access, args);
    return {
      userId: access.userId,
      name: access.member.name,
      teamId: access.team._id,
      teamName: access.team.name,
      targetName: what.name,
      grant: what.grant,
    };
  },
});

/**
 * Shares a project or a file with a list of addresses. Someone already a guest here gets the grant at once;
 * someone with no account here is invited as a guest and gets it when they join; a member already sees it.
 * An action because invite tokens must be truly random.
 */
export const share = publicFunction(
  action({
    args: {
      emails: v.array(v.string()),
      folderId: v.optional(v.id("folders")),
      fileId: v.optional(v.id("files")),
      /** How long the access lasts, in days. Absent: until someone removes it. */
      expiresInDays: v.optional(v.number()),
    },
    returns: v.array(inviteOutcome),
    handler: async (ctx, args): Promise<Outcome[]> => {
      const me = await ctx.runQuery(internal.guests.sharer, {
        ...(args.folderId ? { folderId: args.folderId } : {}),
        ...(args.fileId ? { fileId: args.fileId } : {}),
      });
      const emails = [...new Set(args.emails.map(normalizeEmail).filter(Boolean))];
      if (emails.length === 0) refuse("Add at least one email address.");
      if (emails.length > 20) refuse("Share with up to 20 people at a time.");
      if (args.expiresInDays !== undefined && !GRANT_DURATIONS_DAYS.includes(args.expiresInDays as 30 | 90)) {
        refuse("Access can last 30 or 90 days, or until it is removed.");
      }
      const outcomes: Outcome[] = [];
      for (const email of emails) {
        if (!isEmail(email)) {
          outcomes.push({ email, result: "invalid" });
          continue;
        }
        const token = randomToken();
        const tokenHash = await sha256Hex(token);
        const made = await ctx.runMutation(internal.guests.grantOrInvite, {
          teamId: me.teamId,
          email,
          grant: me.grant,
          expiresInDays: args.expiresInDays,
          tokenHash,
          actor: { userId: me.userId, name: me.name },
          targetName: me.targetName,
        });
        if (made.kind === "member") outcomes.push({ email, result: "already_member" });
        else if (made.kind === "granted") outcomes.push({ email, result: "sent" });
        else {
          outcomes.push(
            await sendInvite(
              ctx,
              { inviteId: made.inviteId, email, token, tokenHash },
              { teamName: me.teamName, inviterName: me.name, role: "guest" },
            ),
          );
        }
      }
      return outcomes;
    },
  }),
);

export const grantOrInvite = internalMutation({
  args: {
    teamId: v.id("teams"),
    email: v.string(),
    grant: grantTarget,
    expiresInDays: v.optional(v.number()),
    tokenHash: v.string(),
    actor: v.object({ userId: v.string(), name: v.string() }),
    targetName: v.string(),
  },
  returns: v.union(
    v.object({ kind: v.literal("member") }),
    v.object({ kind: v.literal("granted") }),
    v.object({ kind: v.literal("invited"), inviteId: v.id("invites") }),
  ),
  handler: async (ctx, args) => {
    const members = await ctx.db
      .query("members")
      .withIndex("by_team", (q) => q.eq("teamId", args.teamId))
      .collect();
    const existing = members.find((member) => member.email === args.email);
    const expiresAt = expiresFrom(args.expiresInDays);
    if (existing && existing.role !== "guest") return { kind: "member" as const };
    if (existing) {
      await addGrant(ctx, {
        teamId: args.teamId,
        userId: existing.userId,
        grant: args.grant,
        grantedBy: args.actor.userId,
        expiresAt,
      });
      await recordEvent(ctx, {
        teamId: args.teamId,
        kind: "guest.shared",
        actor: args.actor,
        subject: existing.name,
        detail: args.targetName,
      });
      return { kind: "granted" as const };
    }
    // Invite as a guest. One live invite per address and workspace: a second share before they join replaces the
    // link and carries the newest target (the earlier target is kept on the row's grant only if it is the same).
    const inviteId = await insertInvite(ctx, {
      teamId: args.teamId,
      email: args.email,
      role: "guest",
      tokenHash: args.tokenHash,
      invitedBy: args.actor.userId,
      inviterName: args.actor.name,
    });
    if (!inviteId) return { kind: "member" as const };
    await ctx.db.patch(inviteId, {
      grant: args.grant,
      ...(expiresAt !== undefined ? { grantExpiresAt: expiresAt } : {}),
    });
    return { kind: "invited" as const, inviteId };
  },
});

/** One grant per target per guest: sharing again renews the expiry instead of stacking rows. */
async function addGrant(
  ctx: MutationCtx,
  args: {
    teamId: Id<"teams">;
    userId: string;
    grant: { folderId?: Id<"folders">; fileId?: Id<"files"> };
    grantedBy: string;
    expiresAt: number | undefined;
  },
) {
  const existing = (await liveGrantsFor(ctx, args.userId, args.teamId, 0)).find(
    (grant) => grant.folderId === args.grant.folderId && grant.fileId === args.grant.fileId,
  );
  if (existing) {
    await ctx.db.patch(existing._id, { expiresAt: args.expiresAt, grantedBy: args.grantedBy });
    return existing._id;
  }
  return ctx.db.insert("grants", {
    teamId: args.teamId,
    userId: args.userId,
    ...(args.grant.folderId ? { folderId: args.grant.folderId } : {}),
    ...(args.grant.fileId ? { fileId: args.grant.fileId } : {}),
    grantedBy: args.grantedBy,
    ...(args.expiresAt !== undefined ? { expiresAt: args.expiresAt } : {}),
  });
}

export const guestAccessView = v.object({
  /** The grant row when the guest has one on this very target; null when they see it through a folder above. */
  grantId: v.union(v.null(), v.id("grants")),
  userId: v.string(),
  name: v.string(),
  email: v.string(),
  expiresAt: v.union(v.null(), v.number()),
  /** Set when access comes from a folder above the target, by that folder's name. */
  via: v.union(v.null(), v.string()),
});

/** The guests who can see a project or a file, for the share dialogs. Pending guest invites come along too. */
export const withAccess = memberQuery({
  args: { folderId: v.optional(v.id("folders")), fileId: v.optional(v.id("files")) },
  returns: v.object({
    guests: v.array(guestAccessView),
    invited: v.array(v.object({ inviteId: v.id("invites"), email: v.string(), expiresAt: v.number() })),
  }),
  handler: async (ctx, args) => {
    const what = await target(ctx, ctx.access, args);
    const now = Date.now();
    const guests: (typeof guestAccessView.type)[] = [];
    for (const guest of await guestsOn(ctx, ctx.access.team._id)) {
      const grants = await liveGrantsFor(ctx, guest.userId, ctx.access.team._id, now);
      const direct = grants.find((grant) =>
        what.kind === "folder" ? grant.folderId === what.folder._id : grant.fileId === what.file._id,
      );
      if (direct) {
        guests.push({
          grantId: direct._id,
          userId: guest.userId,
          name: guest.name,
          email: guest.email,
          expiresAt: direct.expiresAt ?? null,
          via: null,
        });
        continue;
      }
      const opens =
        what.kind === "folder"
          ? await grantsOpenFolder(ctx, grants, what.folder._id)
          : await grantsOpenFile(ctx, grants, what.file);
      if (!opens) continue;
      const chain = await folderChain(ctx, what.kind === "folder" ? what.folder.parentId : what.file.folderId);
      const viaId = chain.find((id) => grants.some((grant) => grant.folderId === id));
      const via = viaId ? await ctx.db.get(viaId) : null;
      guests.push({
        grantId: null,
        userId: guest.userId,
        name: guest.name,
        email: guest.email,
        expiresAt: null,
        via: via?.name ?? "a project",
      });
    }
    const invites = await ctx.db
      .query("invites")
      .withIndex("by_team", (q) => q.eq("teamId", ctx.access.team._id))
      .collect();
    const invited = invites
      .filter(
        (invite) =>
          invite.role === "guest" &&
          invite.revokedAt === undefined &&
          invite.acceptedAt === undefined &&
          invite.expiresAt > now &&
          (what.kind === "folder"
            ? invite.grant?.folderId === what.folder._id
            : invite.grant?.fileId === what.file._id),
      )
      .map((invite) => ({ inviteId: invite._id, email: invite.email, expiresAt: invite.expiresAt }));
    return { guests, invited };
  },
});

/** Takes one share back. The guest keeps anything else shared with them. */
export const unshare = editorMutation({
  args: { grantId: v.id("grants") },
  returns: v.null(),
  handler: async (ctx, { grantId }) => {
    const grant = await ctx.db.get(grantId);
    if (!grant || grant.teamId !== ctx.access.team._id) return null;
    const guest = (await guestsOn(ctx, grant.teamId)).find((member) => member.userId === grant.userId);
    const what = grant.folderId
      ? await ctx.db.get(grant.folderId)
      : grant.fileId
        ? await ctx.db.get(grant.fileId)
        : null;
    await ctx.db.delete(grant._id);
    await recordEvent(ctx, {
      teamId: grant.teamId,
      kind: "guest.unshared",
      actor: { userId: ctx.access.userId, name: ctx.access.member.name },
      subject: guest?.name ?? "a guest",
      detail: what?.name ?? undefined,
    });
    return null;
  },
});

// ---- The Members page ----

export const guestView = v.object({
  memberId: v.id("members"),
  userId: v.string(),
  name: v.string(),
  email: v.string(),
  lastSeenAt: v.number(),
  /** What they can see, by name, with when each share ends. */
  access: v.array(
    v.object({
      grantId: v.id("grants"),
      kind: v.union(v.literal("folder"), v.literal("file")),
      name: v.string(),
      expiresAt: v.union(v.null(), v.number()),
    }),
  ),
});

/** Every guest on the workspace and what they see. Admins and editors, who do the sharing. */
export const list = adminQuery({
  args: {},
  returns: v.array(guestView),
  handler: async (ctx) => {
    const out: (typeof guestView.type)[] = [];
    const seen = await ctx.db
      .query("memberSeen")
      .withIndex("by_team", (q) => q.eq("teamId", ctx.access.team._id))
      .collect();
    const seenAt = new Map(seen.map((row) => [row.memberId, row.lastSeenAt]));
    for (const guest of await guestsOn(ctx, ctx.access.team._id)) {
      const access: (typeof guestView.type)["access"] = [];
      for (const grant of await liveGrantsFor(ctx, guest.userId, ctx.access.team._id)) {
        const what = grant.folderId
          ? await ctx.db.get(grant.folderId)
          : grant.fileId
            ? await ctx.db.get(grant.fileId)
            : null;
        if (!what) continue;
        access.push({
          grantId: grant._id,
          kind: grant.folderId ? "folder" : "file",
          name: what.name,
          expiresAt: grant.expiresAt ?? null,
        });
      }
      out.push({
        memberId: guest._id,
        userId: guest.userId,
        name: guest.name,
        email: guest.email,
        lastSeenAt: Math.max(guest.lastSeenAt, seenAt.get(guest._id) ?? 0),
        access,
      });
    }
    return out;
  },
});

/** Removes every grant a guest holds here, when they become a member (members.changeRole) or leave. */
export async function dropGrants(ctx: MutationCtx, userId: string, teamId: Id<"teams">): Promise<void> {
  const rows = await ctx.db
    .query("grants")
    .withIndex("by_user_team", (q) => q.eq("userId", userId).eq("teamId", teamId))
    .collect();
  for (const row of rows) await ctx.db.delete(row._id);
}

/** A grant's end moved or removed, from the Members page. */
export const setExpiry = adminMutation({
  args: { grantId: v.id("grants"), expiresInDays: v.union(v.null(), v.number()) },
  returns: v.null(),
  handler: async (ctx, { grantId, expiresInDays }) => {
    const grant = await ctx.db.get(grantId);
    if (!grant || grant.teamId !== ctx.access.team._id) refuse("That share no longer exists.");
    if (expiresInDays !== null && !GRANT_DURATIONS_DAYS.includes(expiresInDays as 30 | 90)) {
      refuse("Access can last 30 or 90 days, or until it is removed.");
    }
    await ctx.db.patch(grant._id, { expiresAt: expiresInDays === null ? undefined : expiresFrom(expiresInDays) });
    return null;
  },
});

// ---- The guest's own view ----

export const sharedView = v.object({
  projects: v.array(
    v.object({
      _id: v.id("folders"),
      name: v.string(),
      isProject: v.boolean(),
      domain: v.union(v.null(), v.string()),
      imageUrl: v.union(v.null(), v.string()),
      expiresAt: v.union(v.null(), v.number()),
      files: v.array(fileView),
    }),
  ),
  files: v.array(v.object({ file: fileView, expiresAt: v.union(v.null(), v.number()) })),
});

/** What a guest sees on their dashboard: the projects shared with them, each with its live files, and single files. */
export const shared = guestQuery({
  args: {},
  returns: sharedView,
  handler: async (ctx) => {
    const grants = await liveGrantsFor(ctx, ctx.access.userId, ctx.access.team._id);
    const teamFiles = await ctx.db
      .query("files")
      .withIndex("by_team", (q) => q.eq("teamId", ctx.access.team._id))
      .collect();
    const live = teamFiles.filter((file) => !file.isScratchpad && file.archivedAt === undefined);
    const projects: (typeof sharedView.type)["projects"] = [];
    const inProjects = new Set<Id<"files">>();
    for (const grant of grants) {
      if (!grant.folderId) continue;
      const folder = await ctx.db.get(grant.folderId);
      if (!folder) continue;
      const inside: Doc<"files">[] = [];
      for (const file of live) {
        if (file.folderId && (await folderChain(ctx, file.folderId)).includes(folder._id)) inside.push(file);
      }
      for (const file of inside) inProjects.add(file._id);
      projects.push({
        _id: folder._id,
        name: folder.name,
        isProject: folder.isProject ?? false,
        domain: folder.domain ?? null,
        imageUrl: folder.imageStorageId ? await ctx.storage.getUrl(folder.imageStorageId) : null,
        expiresAt: grant.expiresAt ?? null,
        files: await views(
          ctx,
          ctx.access,
          inside.sort((a, b) => b.lastEditedAt - a.lastEditedAt),
        ),
      });
    }
    const files: (typeof sharedView.type)["files"] = [];
    for (const grant of grants) {
      if (!grant.fileId || inProjects.has(grant.fileId)) continue;
      const file = live.find((row) => row._id === grant.fileId);
      if (!file) continue;
      const [view] = await views(ctx, ctx.access, [file]);
      if (view) files.push({ file: view, expiresAt: grant.expiresAt ?? null });
    }
    return { projects: projects.sort((a, b) => a.name.localeCompare(b.name)), files };
  },
});
