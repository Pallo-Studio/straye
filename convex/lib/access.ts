import { ConvexError, v } from "convex/values";
import { customMutation, customQuery } from "convex-helpers/server/customFunctions";
import type { Doc, Id } from "../_generated/dataModel";
import { type MutationCtx, mutation, type QueryCtx, query } from "../_generated/server";
import { authComponent } from "../auth";
import { billedTeam, READ_ONLY_MESSAGE, readOnly } from "./plans";

export type Role = Doc<"members">["role"];

const RANK: Record<Role, number> = { guest: 0, viewer: 1, editor: 2, admin: 3 };

/** Admins and editors change files; viewers and guests don't. */
export const canEdit = (role: Role) => hasRole(role, "editor");

export type Access = {
  userId: string;
  member: Doc<"members">;
  team: Doc<"teams">;
};

export type TeamKind = NonNullable<Doc<"teams">["kind"]>;

/** A team's kind. Teams from before client workspaces have none recorded and were all the controller's own. */
export function teamKind(team: Pick<Doc<"teams">, "kind">): TeamKind {
  return team.kind ?? "controller";
}

/** Paused by the controller, or waiting for its scheduled purge: either way its own members stay out. */
export function isPaused(team: Pick<Doc<"teams">, "suspendedAt" | "deleteAt">): boolean {
  return team.suspendedAt !== undefined || team.deleteAt !== undefined;
}

/** Every workspace the person belongs to, oldest membership first. */
export async function membershipsOf(ctx: QueryCtx, userId: string): Promise<Doc<"members">[]> {
  const rows = await ctx.db
    .query("members")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  return rows.sort((a, b) => a._creationTime - b._creationTime);
}

/** The person's membership in one workspace, or null. */
export async function memberOn(ctx: QueryCtx, userId: string, teamId: Id<"teams">): Promise<Doc<"members"> | null> {
  const rows = await membershipsOf(ctx, userId);
  return rows.find((row) => row.teamId === teamId) ?? null;
}

/** The workspace the person last chose (workspaces.switch), when they still belong to it; else their first. */
export async function currentMembership(ctx: QueryCtx, userId: string): Promise<Doc<"members"> | null> {
  const memberships = await membershipsOf(ctx, userId);
  if (memberships.length === 0) return null;
  const choice = await ctx.db
    .query("workspaceChoices")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();
  return (choice && memberships.find((row) => row.teamId === choice.teamId)) || memberships[0] || null;
}

/** Records the workspace the person works in from now on. */
export async function chooseWorkspace(ctx: MutationCtx, userId: string, teamId: Id<"teams">): Promise<void> {
  const choice = await ctx.db
    .query("workspaceChoices")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();
  if (choice) {
    if (choice.teamId !== teamId) await ctx.db.patch(choice._id, { teamId });
  } else await ctx.db.insert("workspaceChoices", { userId, teamId });
}

/**
 * The signed-in person's membership in their current workspace, or null. Read live on every call, so removing
 * someone or changing their role takes effect on their next request, with no session to revoke. A paused workspace
 * still resolves here (auth.me tells the app to show the paused screen); requireRole is what keeps its members out.
 */
/**
 * The signed-in account, once its address is confirmed (auth.ts emailVerification): every way into a workspace
 * starts here, so an account made without an invite reaches nothing until it confirms.
 */
export async function confirmedUser(ctx: QueryCtx) {
  const user = await authComponent.safeGetAuthUser(ctx);
  return user?.emailVerified ? user : null;
}

export async function getAccess(ctx: QueryCtx): Promise<Access | null> {
  const user = await confirmedUser(ctx);
  if (!user) return null;
  const member = await currentMembership(ctx, user._id);
  if (!member) return null;
  const team = await ctx.db.get(member.teamId);
  if (!team) return null;
  return { userId: user._id, member, team };
}

export function forbidden(message = "Sign in to Straye to continue."): never {
  throw new ConvexError({ code: "forbidden", message });
}

/** A rule the person broke on purpose or by accident; the message is written for them. */
export function refuse(message: string): never {
  throw new ConvexError({ code: "invalid", message });
}

export const PAUSED_CODE = "paused";

/** What a paused workspace's own members get from every call: the app shows the paused screen for this code. */
export function paused(team: Pick<Doc<"teams">, "name">): never {
  throw new ConvexError({
    code: PAUSED_CODE,
    message: `${team.name} is paused. The team that manages it can bring it back.`,
  });
}

/** True when the workspace is paused for this member: pinned controller staff get in regardless. */
export function pausedFor(access: Pick<Access, "member" | "team">): boolean {
  return isPaused(access.team) && !access.member.pinned;
}

export function hasRole(role: Role, min: Role): boolean {
  return RANK[role] >= RANK[min];
}

const ROLE_MESSAGE: Record<Role, string> = {
  guest: "Sign in to Straye to continue.",
  viewer: "Guests only see the files shared with them.",
  editor: "Viewers can open files but not change them.",
  admin: "Only admins can do that.",
};

export async function requireRole(ctx: QueryCtx, min: Role): Promise<Access> {
  const access = await getAccess(ctx);
  if (!access) forbidden();
  if (pausedFor(access)) paused(access.team);
  if (!hasRole(access.member.role, min)) throw new ConvexError({ code: "not_allowed", message: ROLE_MESSAGE[min] });
  // Unpaid past the grace period: it still opens, nothing in it changes. Admins keep their settings (billing,
  // removing people), so they can bring it back.
  if (min === "editor" && readOnly(await billedTeam(ctx, access.team)))
    throw new ConvexError({ code: "read_only", message: READ_ONLY_MESSAGE });
  return access;
}

export const isGuest = (access: Pick<Access, "member">) => access.member.role === "guest";

/**
 * The caller's access to one file's workspace, whichever workspace they are working in: their membership there,
 * refused while it is paused for them. Callers still pass the result through lib/files.ts requireFile, which
 * applies Scratchpads and guest grants. Refuses a file that doesn't exist or isn't on one of their workspaces the
 * same way, so neither can be told apart from outside.
 */
export async function accessForFile(ctx: QueryCtx, fileId: Id<"files">): Promise<Access> {
  const user = await confirmedUser(ctx);
  if (!user) forbidden();
  const file = await ctx.db.get(fileId);
  const member = file ? await memberOn(ctx, user._id, file.teamId) : null;
  const team = file && member ? await ctx.db.get(file.teamId) : null;
  if (!member || !team) refuse("That file no longer exists.");
  const access = { userId: user._id, member, team };
  if (pausedFor(access)) paused(team);
  return access;
}

// ---- Controllers ----

export type Controller = {
  userId: string;
  /** Their admin membership in the controller team. */
  member: Doc<"members">;
  /** The controller team. */
  team: Doc<"teams">;
};

/**
 * The signed-in person's standing as a controller: an admin of a controller team. It follows the workspace they
 * are in: that workspace when it is a controller they run, the controller that manages it when it is a client
 * workspace they run as that controller's admin, else the first controller they run. Every account has a workspace
 * of its own (onboarding.ts), so there are many controllers, each managing only its own clients (managedBy).
 */
export async function getController(ctx: QueryCtx): Promise<Controller | null> {
  const user = await confirmedUser(ctx);
  if (!user) return null;
  const current = await currentMembership(ctx, user._id);
  const here = current ? await ctx.db.get(current.teamId) : null;
  if (here && current && current.role === "admin" && teamKind(here) === "controller")
    return { userId: user._id, member: current, team: here };
  const over = here ? await controllerOver(ctx, user._id, here) : null;
  return over ?? controllerFor(ctx, user._id);
}

/** The caller's standing over one client workspace: an admin of the controller that manages it, or null. */
export async function controllerOver(
  ctx: QueryCtx,
  userId: string,
  team: Pick<Doc<"teams">, "kind" | "managedBy">,
): Promise<Controller | null> {
  if (teamKind(team) !== "client" || !team.managedBy) return null;
  const controllerTeam = await ctx.db.get(team.managedBy);
  const member = controllerTeam ? await memberOn(ctx, userId, controllerTeam._id) : null;
  if (!controllerTeam || !member || member.role !== "admin" || teamKind(controllerTeam) !== "controller") return null;
  return { userId, member, team: controllerTeam };
}

export async function controllerFor(ctx: QueryCtx, userId: string): Promise<Controller | null> {
  for (const member of await membershipsOf(ctx, userId)) {
    if (member.role !== "admin") continue;
    const team = await ctx.db.get(member.teamId);
    if (team && teamKind(team) === "controller") return { userId, member, team };
  }
  return null;
}

export async function requireController(ctx: QueryCtx): Promise<Controller> {
  const controller = await getController(ctx);
  if (!controller) {
    const access = await getAccess(ctx);
    if (!access) forbidden();
    throw new ConvexError({
      code: "not_allowed",
      message: "Only admins of the managing team can manage organisations.",
    });
  }
  return controller;
}

/**
 * Admin access to one workspace, named by id: the caller's own admin membership there, or, for a controller, the
 * workspace itself with the controller's standing. The second is how the Organisations page manages a client
 * workspace's members and invites without the controller joining it: `member` is then their controller-team row
 * (right person, right name, admin), `team` the client workspace. Handlers built on it only read `team._id` and
 * who the caller is, never `member._id`.
 */
export async function orgAccess(ctx: QueryCtx, teamId: Id<"teams">): Promise<Access> {
  const user = await confirmedUser(ctx);
  if (!user) forbidden();
  const team = await ctx.db.get(teamId);
  const own = team ? await memberOn(ctx, user._id, teamId) : null;
  if (team && own) {
    const access = { userId: user._id, member: own, team };
    if (pausedFor(access)) paused(team);
    if (own.role === "admin") return access;
  }
  // Only the controller that manages this client workspace, not any controller.
  const controller = team ? await controllerOver(ctx, user._id, team) : null;
  if (!team || !controller) {
    throw new ConvexError({ code: "not_allowed", message: ROLE_MESSAGE.admin });
  }
  return { userId: user._id, member: controller.member, team };
}

// Every public function outside auth.ts and invites' public entry points is built from one of these, so the
// membership and role check runs before any handler code and puts the caller on ctx.access. Each is tagged, and
// the guard sweep test fails if a module exports a public function without the tag.

export const GUARDED = Symbol.for("straye.guarded");

function tagged<Builder extends (...args: never[]) => object>(builder: Builder): Builder {
  return ((...args: Parameters<Builder>) => Object.assign(builder(...args), { [GUARDED]: true })) as unknown as Builder;
}

const withRole = (min: Role) => ({
  args: {},
  input: async (ctx: QueryCtx) => ({ ctx: { access: await requireRole(ctx, min) }, args: {} }),
});

const withController = {
  args: {},
  input: async (ctx: QueryCtx) => ({ ctx: { controller: await requireController(ctx) }, args: {} }),
};

/**
 * Anyone on the workspace, guests included. For what guests do in the files shared with them: open them, comment,
 * read history, load the fonts and libraries they draw with. Handlers reach files through lib/files.ts
 * requireFile, which limits guests to their grants.
 */
export const guestQuery = tagged(customQuery(query, withRole("guest")));
export const guestMutation = tagged(customMutation(mutation, withRole("guest")));
/** Any member, viewers included; not guests. */
export const memberQuery = tagged(customQuery(query, withRole("viewer")));
/** Any member: personal state like favorites and last seen, which viewers keep too. */
export const memberMutation = tagged(customMutation(mutation, withRole("viewer")));
/** Editors and admins: files and folders. */
export const editorMutation = tagged(customMutation(mutation, withRole("editor")));
/** Admins: members, invites, access keys and team settings. */
export const adminQuery = tagged(customQuery(query, withRole("admin")));
export const adminMutation = tagged(customMutation(mutation, withRole("admin")));
/** Controller admins: client workspaces and everything in them, whichever workspace they're working in. */
export const controllerQuery = tagged(customQuery(query, withController));
export const controllerMutation = tagged(customMutation(mutation, withController));

const withOrgAdmin = {
  args: { teamId: v.optional(v.id("teams")) },
  input: async (ctx: QueryCtx, { teamId }: { teamId?: Id<"teams"> }) => ({
    ctx: { access: teamId ? await orgAccess(ctx, teamId) : await requireRole(ctx, "admin") },
    args: {},
  }),
};

/**
 * Admins of the current workspace, or, given a `teamId`, admins of that workspace and controllers (orgAccess). The
 * Members page passes no teamId; the Organisations page passes the client workspace it is managing.
 */
export const orgAdminQuery = tagged(customQuery(query, withOrgAdmin));
export const orgAdminMutation = tagged(customMutation(mutation, withOrgAdmin));

/** Marks a deliberately public function (it does its own checks) so the guard sweep accepts it. */
export function publicFunction<T extends object>(fn: T): T {
  return Object.assign(fn, { [GUARDED]: true });
}
