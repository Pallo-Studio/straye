import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { inviteOutcome, type Outcome, sendInvite } from "./invites";
import {
  type Controller,
  chooseWorkspace,
  controllerMutation,
  controllerQuery,
  memberOn,
  publicFunction,
  refuse,
  requireController,
  teamKind,
} from "./lib/access";
import { randomToken, sha256Hex } from "./lib/crypto";
import { recordEvent } from "./lib/events";
import { featureOn, seatsTaken } from "./lib/features";
import { ensureScratchpad } from "./lib/files";
import { isLive } from "./lib/invites";
import { PLAN_LIMITS, planOf } from "./lib/plans";
import { deleteTeamForGood } from "./lib/teams";
import { cleanName, isEmail, normalizeEmail } from "./lib/text";
import { listMembers, memberView } from "./members";
import { eventKind, role } from "./schema";

// Client workspaces, run by the controller (the controller's admins, lib/access.ts getController). Each is a team like
// the controller's own, with kind "client": its people see only it, the controller sees them all here, enters any of them
// as a pinned admin, pauses them and deletes them after a grace period.

export const DELETE_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
const WEEK_DAYS = 7;

const actorOf = (controller: Controller) => ({ userId: controller.userId, name: controller.member.name });

/** One of this controller's own client workspaces; any other (another controller's) reads as gone. */
async function clientTeam(ctx: QueryCtx, controller: Controller, teamId: Id<"teams">): Promise<Doc<"teams">> {
  const team = await ctx.db.get(teamId);
  if (!team || teamKind(team) !== "client" || team.managedBy !== controller.team._id)
    refuse("That organisation no longer exists.");
  return team;
}

const dayKey = (at: number) => new Date(at).toISOString().slice(0, 10);

export const organisationView = v.object({
  _id: v.id("teams"),
  name: v.string(),
  createdAt: v.number(),
  status: v.union(v.literal("active"), v.literal("paused"), v.literal("deleting")),
  suspendedAt: v.union(v.null(), v.number()),
  deleteAt: v.union(v.null(), v.number()),
  members: v.number(),
  /** People from outside who see only what was shared with them. */
  guests: v.number(),
  pendingInvites: v.number(),
  files: v.number(),
  /** MCP tool calls in the last seven days. */
  calls: v.number(),
  /** When anyone on it was last seen, or null when nobody has been. */
  lastActiveAt: v.union(v.null(), v.number()),
  /** The caller's own membership there, when they have entered it. */
  myRole: v.union(v.null(), role),
  /** The client's admins, by name, for the row. */
  admins: v.array(v.string()),
});

async function view(ctx: QueryCtx, controller: Controller, team: Doc<"teams">): Promise<typeof organisationView.type> {
  const members = await ctx.db
    .query("members")
    .withIndex("by_team", (q) => q.eq("teamId", team._id))
    .collect();
  const seen = await ctx.db
    .query("memberSeen")
    .withIndex("by_team", (q) => q.eq("teamId", team._id))
    .collect();
  const invites = await ctx.db
    .query("invites")
    .withIndex("by_team", (q) => q.eq("teamId", team._id))
    .collect();
  const files = await ctx.db
    .query("files")
    .withIndex("by_team", (q) => q.eq("teamId", team._id))
    .collect();
  const now = Date.now();
  let calls = 0;
  for (let back = 0; back < WEEK_DAYS; back += 1) {
    const day = dayKey(now - back * 24 * 60 * 60 * 1000);
    const rows = await ctx.db
      .query("mcpUsage")
      .withIndex("by_team_day", (q) => q.eq("teamId", team._id).eq("day", day))
      .collect();
    for (const row of rows) calls += row.count;
  }
  const lastActiveAt = Math.max(0, ...members.map((m) => m.lastSeenAt), ...seen.map((s) => s.lastSeenAt));
  const mine = members.find((m) => m.userId === controller.userId);
  return {
    _id: team._id,
    name: team.name,
    createdAt: team._creationTime,
    status: team.deleteAt !== undefined ? "deleting" : team.suspendedAt !== undefined ? "paused" : "active",
    suspendedAt: team.suspendedAt ?? null,
    deleteAt: team.deleteAt ?? null,
    members: members.filter((m) => !m.pinned && m.role !== "guest").length,
    guests: members.filter((m) => m.role === "guest").length,
    pendingInvites: invites.filter((invite) => isLive(invite, now)).length,
    files: files.filter((file) => !file.isScratchpad && file.archivedAt === undefined).length,
    calls,
    lastActiveAt: lastActiveAt || null,
    myRole: mine?.role ?? null,
    admins: members
      .filter((m) => m.role === "admin" && !m.pinned)
      .map((m) => m.name)
      .sort(),
  };
}

export const list = controllerQuery({
  args: {},
  returns: v.array(organisationView),
  handler: async (ctx) => {
    const teams = await ctx.db
      .query("teams")
      .withIndex("by_manager", (q) => q.eq("managedBy", ctx.controller.team._id))
      .collect();
    const views = await Promise.all(teams.map((team) => view(ctx, ctx.controller, team)));
    return views.sort((a, b) => a.name.localeCompare(b.name));
  },
});

export const get = controllerQuery({
  args: { teamId: v.id("teams") },
  returns: organisationView,
  handler: async (ctx, { teamId }) => view(ctx, ctx.controller, await clientTeam(ctx, ctx.controller, teamId)),
});

// ---- Lifecycle ----

/**
 * Makes a client workspace and, when an address is given, invites its first admin. An action because invite
 * tokens must be truly random. When the email doesn't go out the link comes back to pass on by hand.
 */
export const create = publicFunction(
  action({
    args: { name: v.string(), adminEmail: v.optional(v.string()) },
    returns: v.object({ teamId: v.id("teams"), invite: v.union(v.null(), inviteOutcome) }),
    handler: async (ctx, args): Promise<{ teamId: Id<"teams">; invite: Outcome | null }> => {
      const email = args.adminEmail ? normalizeEmail(args.adminEmail) : "";
      if (email && !isEmail(email)) refuse("That email address doesn't look right.");
      const made = await ctx.runMutation(internal.organisations.insert, { name: args.name });
      if (!email) return { teamId: made.teamId, invite: null };
      const token = randomToken();
      const tokenHash = await sha256Hex(token);
      const inviteId = await ctx.runMutation(internal.invites.insert, {
        teamId: made.teamId,
        email,
        role: "admin",
        tokenHash,
        invitedBy: made.actor.userId,
        inviterName: made.actor.name,
      });
      if (!inviteId) return { teamId: made.teamId, invite: { email, result: "already_member" } };
      const invite = await sendInvite(
        ctx,
        { inviteId, email, token, tokenHash },
        { teamName: made.name, inviterName: made.actor.name, role: "admin" },
      );
      return { teamId: made.teamId, invite };
    },
  }),
);

export const insert = internalMutation({
  args: { name: v.string() },
  returns: v.object({
    teamId: v.id("teams"),
    name: v.string(),
    actor: v.object({ userId: v.string(), name: v.string() }),
  }),
  handler: async (ctx, args) => {
    const controller = await requireController(ctx);
    if (!PLAN_LIMITS[planOf(controller.team)].clientWorkspaces)
      refuse("Client workspaces come with the Agency plan. Upgrade in Settings, Billing.");
    const name = cleanName(args.name, 60);
    if (!name) refuse("Give the organisation a name.");
    const teamId = await ctx.db.insert("teams", {
      name,
      defaultFileAccess: "team",
      kind: "client",
      managedBy: controller.team._id,
      createdBy: controller.userId,
    });
    const actor = actorOf(controller);
    await recordEvent(ctx, { teamId, kind: "org.created", actor, subject: name });
    return { teamId, name, actor };
  },
});

export const rename = controllerMutation({
  args: { teamId: v.id("teams"), name: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const team = await clientTeam(ctx, ctx.controller, args.teamId);
    const name = cleanName(args.name, 60);
    if (!name) refuse("Give the organisation a name.");
    if (name === team.name) return null;
    await ctx.db.patch(team._id, { name });
    await recordEvent(ctx, {
      teamId: team._id,
      kind: "org.renamed",
      actor: actorOf(ctx.controller),
      subject: name,
      detail: team.name,
    });
    return null;
  },
});

export const pause = controllerMutation({
  args: { teamId: v.id("teams") },
  returns: v.null(),
  handler: async (ctx, { teamId }) => {
    const team = await clientTeam(ctx, ctx.controller, teamId);
    if (team.suspendedAt !== undefined) return null;
    await ctx.db.patch(team._id, { suspendedAt: Date.now() });
    await recordEvent(ctx, { teamId, kind: "org.paused", actor: actorOf(ctx.controller) });
    return null;
  },
});

export const resume = controllerMutation({
  args: { teamId: v.id("teams") },
  returns: v.null(),
  handler: async (ctx, { teamId }) => {
    const team = await clientTeam(ctx, ctx.controller, teamId);
    if (team.suspendedAt === undefined) return null;
    await ctx.db.patch(team._id, { suspendedAt: undefined });
    await recordEvent(ctx, { teamId, kind: "org.resumed", actor: actorOf(ctx.controller) });
    return null;
  },
});

/**
 * Deletes the workspace after a grace period: its members are kept out from now, everything stays until the purge
 * runs, and "Cancel deletion" brings it back untouched. The purge checks the date it was scheduled for, so a
 * cancelled and rescheduled deletion runs once, at the later date.
 */
export const scheduleDelete = controllerMutation({
  args: { teamId: v.id("teams"), confirmName: v.string() },
  returns: v.number(),
  handler: async (ctx, { teamId, confirmName }) => {
    const team = await clientTeam(ctx, ctx.controller, teamId);
    if (confirmName.trim() !== team.name) refuse("Type the organisation's name exactly to delete it.");
    if (team.deleteAt !== undefined) return team.deleteAt;
    const deleteAt = Date.now() + DELETE_GRACE_MS;
    await ctx.db.patch(team._id, { deleteAt });
    await ctx.scheduler.runAt(deleteAt, internal.organisations.purge, { teamId, deleteAt });
    await recordEvent(ctx, {
      teamId,
      kind: "org.delete_scheduled",
      actor: actorOf(ctx.controller),
      detail: new Date(deleteAt).toISOString(),
    });
    return deleteAt;
  },
});

export const cancelDelete = controllerMutation({
  args: { teamId: v.id("teams") },
  returns: v.null(),
  handler: async (ctx, { teamId }) => {
    const team = await clientTeam(ctx, ctx.controller, teamId);
    if (team.deleteAt === undefined) return null;
    await ctx.db.patch(team._id, { deleteAt: undefined });
    await recordEvent(ctx, { teamId, kind: "org.delete_cancelled", actor: actorOf(ctx.controller) });
    return null;
  },
});

/** The scheduled purge. Does nothing when the deletion was cancelled or moved. */
export const purge = internalMutation({
  args: { teamId: v.id("teams"), deleteAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { teamId, deleteAt }) => {
    const team = await ctx.db.get(teamId);
    if (!team || team.deleteAt !== deleteAt) return null;
    const name = team.name;
    const managedBy = team.managedBy;
    await deleteTeamForGood(ctx, team);
    // The workspace's own events went with it; the controller keeps a record on its own team.
    if (managedBy) {
      await recordEvent(ctx, {
        teamId: managedBy,
        kind: "org.deleted",
        actor: { userId: "system", name: "Straye" },
        subject: name,
      });
    }
    return null;
  },
});

// ---- Being in a client workspace ----

/** Places the controller in the workspace as a pinned admin and switches them to it. Idempotent. */
export async function enterAs(
  ctx: MutationCtx,
  controller: Controller,
  team: Doc<"teams">,
  options: { switchTo?: boolean } = {},
): Promise<void> {
  const existing = await memberOn(ctx, controller.userId, team._id);
  if (existing) {
    if (!existing.pinned || existing.role !== "admin")
      await ctx.db.patch(existing._id, { pinned: true, role: "admin" });
  } else {
    await ctx.db.insert("members", {
      teamId: team._id,
      userId: controller.userId,
      email: controller.member.email,
      name: controller.member.name,
      role: "admin",
      lastSeenAt: Date.now(),
      pinned: true,
    });
    await recordEvent(ctx, { teamId: team._id, kind: "org.entered", actor: actorOf(controller) });
  }
  await ensureScratchpad(ctx, team._id, controller.userId);
  if (options.switchTo !== false) await chooseWorkspace(ctx, controller.userId, team._id);
}

export const enter = controllerMutation({
  args: { teamId: v.id("teams") },
  returns: v.null(),
  handler: async (ctx, { teamId }) => {
    await enterAs(ctx, ctx.controller, await clientTeam(ctx, ctx.controller, teamId));
    return null;
  },
});

// ---- Activity ----

export const eventView = v.object({
  _id: v.id("events"),
  teamId: v.id("teams"),
  teamName: v.string(),
  kind: eventKind,
  actorName: v.string(),
  subject: v.union(v.null(), v.string()),
  detail: v.union(v.null(), v.string()),
  at: v.number(),
});

const ACTIVITY = 60;

/** What happened lately, across every workspace or in one. */
export const activity = controllerQuery({
  args: { teamId: v.optional(v.id("teams")) },
  returns: v.array(eventView),
  handler: async (ctx, { teamId }) => {
    const rows = teamId
      ? await ctx.db
          .query("events")
          .withIndex("by_team_at", (q) => q.eq("teamId", teamId))
          .order("desc")
          .take(ACTIVITY)
      : await ctx.db.query("events").withIndex("by_at").order("desc").take(ACTIVITY);
    const names = new Map<Id<"teams">, string>();
    const out: (typeof eventView.type)[] = [];
    for (const row of rows) {
      if (!names.has(row.teamId)) names.set(row.teamId, (await ctx.db.get(row.teamId))?.name ?? "Deleted organisation");
      out.push({
        _id: row._id,
        teamId: row.teamId,
        teamName: names.get(row.teamId) ?? "",
        kind: row.kind,
        actorName: row.actorName,
        subject: row.subject ?? null,
        detail: row.detail ?? null,
        at: row.at,
      });
    }
    return out;
  },
});

// ---- A client workspace's people, managed from here ----

/** The members and pending invites of a client workspace, for the controller managing it. */
export const members = controllerQuery({
  args: { teamId: v.id("teams") },
  returns: v.array(memberView),
  handler: async (ctx, { teamId }) => {
    const team = await clientTeam(ctx, ctx.controller, teamId);
    return listMembers(ctx, { userId: ctx.controller.userId, member: ctx.controller.member, team });
  },
});

// ---- What a client workspace may do ----

export const settingsView = v.object({
  agents: v.boolean(),
  fontUploads: v.boolean(),
  seatLimit: v.union(v.null(), v.number()),
  seatsTaken: v.number(),
  /** The controller's libraries and font families, each marked when shared into this workspace. */
  libraries: v.array(v.object({ fileId: v.id("files"), name: v.string(), shared: v.boolean() })),
  fontFamilies: v.array(v.object({ family: v.string(), shared: v.boolean() })),
});

export const settings = controllerQuery({
  args: { teamId: v.id("teams") },
  returns: settingsView,
  handler: async (ctx, { teamId }) => {
    const team = await clientTeam(ctx, ctx.controller, teamId);
    const from = ctx.controller.team._id;
    const shares = await ctx.db
      .query("teamShares")
      .withIndex("by_to", (q) => q.eq("toTeamId", team._id))
      .collect();
    const sharedLibraries = new Set(shares.flatMap((share) => (share.libraryFileId ? [share.libraryFileId] : [])));
    const sharedFamilies = new Set(shares.flatMap((share) => (share.fontFamily ? [share.fontFamily] : [])));
    const libraries = [];
    for (const row of await ctx.db
      .query("libraries")
      .withIndex("by_team", (q) => q.eq("teamId", from))
      .collect()) {
      const file = await ctx.db.get(row.fileId);
      if (!file || file.isScratchpad) continue;
      libraries.push({ fileId: file._id, name: file.name, shared: sharedLibraries.has(file._id) });
    }
    const families = [
      ...new Set(
        (
          await ctx.db
            .query("fonts")
            .withIndex("by_team", (q) => q.eq("teamId", from))
            .collect()
        ).map((row) => row.family),
      ),
    ].sort((a, b) => a.localeCompare(b));
    return {
      agents: featureOn(team, "agents"),
      fontUploads: featureOn(team, "fontUploads"),
      seatLimit: team.seatLimit ?? null,
      seatsTaken: await seatsTaken(ctx, team),
      libraries: libraries.sort((a, b) => a.name.localeCompare(b.name)),
      fontFamilies: families.map((family) => ({ family, shared: sharedFamilies.has(family) })),
    };
  },
});

const MAX_SEATS = 1000;

/** Turns features on or off and sets the seat limit (null removes it). Only what is passed changes. */
export const setFeatures = controllerMutation({
  args: {
    teamId: v.id("teams"),
    agents: v.optional(v.boolean()),
    fontUploads: v.optional(v.boolean()),
    seatLimit: v.optional(v.union(v.null(), v.number())),
  },
  returns: v.null(),
  handler: async (ctx, { teamId, seatLimit, ...flags }) => {
    const team = await clientTeam(ctx, ctx.controller, teamId);
    const features = { ...team.features };
    for (const [key, value] of Object.entries(flags) as [keyof typeof features, boolean | undefined][]) {
      if (value !== undefined) features[key] = value;
    }
    const patch: { features: typeof features; seatLimit?: number | undefined } = { features };
    if (seatLimit !== undefined) {
      if (seatLimit !== null && (!Number.isInteger(seatLimit) || seatLimit < 1 || seatLimit > MAX_SEATS)) {
        refuse(`A seat limit is a whole number from 1 to ${MAX_SEATS}.`);
      }
      patch.seatLimit = seatLimit ?? undefined;
    }
    await ctx.db.patch(team._id, patch);
    return null;
  },
});

/** Shares a controller library or font family into a client workspace, or stops sharing it. */
export const setShare = controllerMutation({
  args: {
    teamId: v.id("teams"),
    libraryFileId: v.optional(v.id("files")),
    fontFamily: v.optional(v.string()),
    shared: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, { teamId, libraryFileId, fontFamily, shared }) => {
    const team = await clientTeam(ctx, ctx.controller, teamId);
    const from = ctx.controller.team._id;
    if (!libraryFileId === !fontFamily) refuse("Share a library or a font family.");
    if (libraryFileId) {
      const row = await ctx.db
        .query("libraries")
        .withIndex("by_file", (q) => q.eq("fileId", libraryFileId))
        .unique();
      if (!row || row.teamId !== from) refuse("That library isn't shared from the managing team any more.");
    }
    if (fontFamily) {
      const face = await ctx.db
        .query("fonts")
        .withIndex("by_team_face", (q) => q.eq("teamId", from).eq("family", fontFamily))
        .first();
      if (!face) refuse("That font family isn't shared from the managing team any more.");
    }
    const existing = (
      await ctx.db
        .query("teamShares")
        .withIndex("by_to", (q) => q.eq("toTeamId", team._id))
        .collect()
    ).filter((share) => (libraryFileId ? share.libraryFileId === libraryFileId : share.fontFamily === fontFamily));
    if (shared && existing.length === 0) {
      await ctx.db.insert("teamShares", {
        fromTeamId: from,
        toTeamId: team._id,
        ...(libraryFileId ? { libraryFileId } : {}),
        ...(fontFamily ? { fontFamily } : {}),
        sharedBy: ctx.controller.userId,
      });
    }
    if (!shared) for (const share of existing) await ctx.db.delete(share._id);
    return null;
  },
});
