import { v } from "convex/values";
import { adminMutation, memberQuery, refuse, teamKind } from "./lib/access";
import { deleteTeamForGood } from "./lib/teams";
import { cleanName } from "./lib/text";
import { fileAccess, teamKind as teamKindValidator } from "./schema";

export const get = memberQuery({
  args: {},
  returns: v.object({
    _id: v.id("teams"),
    name: v.string(),
    defaultFileAccess: fileAccess,
    kind: teamKindValidator,
    /** The name of the controller that manages this client workspace ("Managed by Acme Studio"), or null. */
    managedBy: v.union(v.null(), v.string()),
  }),
  handler: async (ctx) => {
    const { _id, name, defaultFileAccess } = ctx.access.team;
    const controller = ctx.access.team.managedBy ? await ctx.db.get(ctx.access.team.managedBy) : null;
    return { _id, name, defaultFileAccess, kind: teamKind(ctx.access.team), managedBy: controller?.name ?? null };
  },
});

export const update = adminMutation({
  args: { name: v.optional(v.string()), defaultFileAccess: v.optional(fileAccess) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const patch: { name?: string; defaultFileAccess?: "link" | "team" } = {};
    if (args.name !== undefined) {
      const name = cleanName(args.name, 60);
      if (!name) refuse("Give the team a name.");
      patch.name = name;
    }
    if (args.defaultFileAccess !== undefined) patch.defaultFileAccess = args.defaultFileAccess;
    await ctx.db.patch(ctx.access.team._id, patch);
    return null;
  },
});

/**
 * Removes the team and everything in it. The typed name is checked here too, not only in the dialog, so a stray
 * call can't wipe the team. Accounts survive; they land on the "no team" screen. Client workspaces are deleted by
 * the controller instead (organisations.scheduleDelete), with a grace period.
 */
export const remove = adminMutation({
  args: { confirmName: v.string() },
  returns: v.null(),
  handler: async (ctx, { confirmName }) => {
    const team = ctx.access.team;
    if (teamKind(team) === "client") refuse("The managing team deletes organisations, from its Organisations page.");
    if (confirmName.trim() !== team.name) refuse("Type the team name exactly to delete it.");
    await deleteTeamForGood(ctx, team);
    return null;
  },
});
