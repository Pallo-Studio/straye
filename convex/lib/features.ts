import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { hasRole, teamKind } from "./access";
import { isLive } from "./invites";
import { billingOn, PLAN_LIMITS, planOf } from "./plans";

// What a client workspace may do, as the controller set it (organisations.setFeatures). Controllers have every
// feature. Pinned controller staff upload fonts in a client workspace whatever its settings, since that is how the
// controller does the work for a client; agents follow the workspace for everyone.

export type Feature = "agents" | "fontUploads";

export const CLIENT_DEFAULTS: Record<Feature, boolean> = { agents: true, fontUploads: true };

export function featureOn(team: Pick<Doc<"teams">, "kind" | "features">, feature: Feature): boolean {
  if (teamKind(team) === "controller") return true;
  return team.features?.[feature] ?? CLIENT_DEFAULTS[feature];
}

const OFF_MESSAGE: Record<Feature, string> = {
  agents: "Agents are off for this workspace. Ask the team that manages this workspace to turn them on.",
  fontUploads: "Font uploads are off for this workspace. Ask the team that manages this workspace to turn them on.",
};

export function featureOff(feature: Feature): never {
  throw new ConvexError({ code: "not_allowed", message: OFF_MESSAGE[feature] });
}

/** Whether this member may use the feature: on for the workspace, or pinned controller staff (except agents). */
export function memberMay(
  team: Pick<Doc<"teams">, "kind" | "features">,
  member: Pick<Doc<"members">, "pinned">,
  feature: Feature,
): boolean {
  if (featureOn(team, feature)) return true;
  return feature !== "agents" && member.pinned === true;
}

export function requireFeature(
  team: Pick<Doc<"teams">, "kind" | "features">,
  member: Pick<Doc<"members">, "pinned">,
  feature: Feature,
): void {
  if (!memberMay(team, member, feature)) featureOff(feature);
}

/** What the app shows and hides for this member. */
export function abilities(team: Doc<"teams">, member: Doc<"members">) {
  const editor = hasRole(member.role, "editor");
  return {
    agents: member.role !== "guest" && featureOn(team, "agents"),
    fontUploads: editor && memberMay(team, member, "fontUploads"),
    /** Making client workspaces (Organisations): the Agency plan, or anywhere billing is off. */
    clientWorkspaces: teamKind(team) === "controller" && PLAN_LIMITS[planOf(team)].clientWorkspaces,
  };
}

type Role = Doc<"members">["role"];

/**
 * Which roles take a seat. A billed workspace pays per editor (lib/plans.ts), so there admins and editors do and
 * viewers are free; a client workspace's seats (set by its controller) and any workspace where billing is off count
 * every member but guests.
 */
export function seatRole(team: Pick<Doc<"teams">, "kind">, role: Role): boolean {
  if (role === "guest") return false;
  if (billingOn() && teamKind(team) !== "client") return role === "admin" || role === "editor";
  return true;
}

/** A member who takes a seat: a seat role, not controller staff placed in the workspace. */
export const takesSeat = (team: Pick<Doc<"teams">, "kind">, member: Pick<Doc<"members">, "role" | "pinned">) =>
  seatRole(team, member.role) && member.pinned !== true;

/** Seats taken by members plus live invites (a sent invite holds its seat). `except` skips one address. */
export async function seatsTaken(
  ctx: QueryCtx,
  team: Pick<Doc<"teams">, "_id" | "kind">,
  except?: string,
): Promise<number> {
  const members = await ctx.db
    .query("members")
    .withIndex("by_team", (q) => q.eq("teamId", team._id))
    .collect();
  const invites = await ctx.db
    .query("invites")
    .withIndex("by_team", (q) => q.eq("teamId", team._id))
    .collect();
  const now = Date.now();
  const emails = new Set(members.map((member) => member.email));
  const seated = members.filter((member) => takesSeat(team, member) && member.email !== except).length;
  const held = invites.filter(
    (invite) =>
      seatRole(team, invite.role) && isLive(invite, now) && invite.email !== except && !emails.has(invite.email),
  ).length;
  return seated + held;
}

/** Refuses one more seat (someone joining as, or becoming, `role`) when the workspace has used all of them. */
export async function requireSeat(ctx: QueryCtx, team: Doc<"teams">, role: Role, except?: string): Promise<void> {
  if (team.seatLimit === undefined || !seatRole(team, role)) return;
  if ((await seatsTaken(ctx, team, except)) >= team.seatLimit) {
    throw new ConvexError({
      code: "invalid",
      message: `${team.name} has used all ${team.seatLimit} of its seats. Ask the team that manages this workspace for more, or remove someone first.`,
    });
  }
}
