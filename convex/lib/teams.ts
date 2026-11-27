import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { revokeOAuth } from "../agentGrants";
import { deleteFileForGood, purgeTeamFonts } from "../purge";

/**
 * Removes a team and everything in it: files (with their R2 objects and rooms, through purges), fonts, folders,
 * members, invites, access keys, agents, usage, events and the people's workspace choices. Accounts survive.
 * Shared by "Delete team" in team settings and the controller's scheduled purge of a client workspace.
 */
export async function deleteTeamForGood(ctx: MutationCtx, team: Doc<"teams">): Promise<void> {
  const byTeam = (table: "members" | "invites" | "folders" | "accessKeys" | "fonts") =>
    ctx.db
      .query(table)
      .withIndex("by_team", (q) => q.eq("teamId", team._id))
      .collect();
  const files = await ctx.db
    .query("files")
    .withIndex("by_team", (q) => q.eq("teamId", team._id))
    .collect();
  for (const file of files) await deleteFileForGood(ctx, file);
  // Uploaded fonts are the team's, not any file's: their R2 files go in a purge of their own.
  if ((await byTeam("fonts")).length) await purgeTeamFonts(ctx, team._id);
  const members = await ctx.db
    .query("members")
    .withIndex("by_team", (q) => q.eq("teamId", team._id))
    .collect();
  for (const member of members) {
    const choice = await ctx.db
      .query("workspaceChoices")
      .withIndex("by_user", (q) => q.eq("userId", member.userId))
      .unique();
    if (choice?.teamId === team._id) await ctx.db.delete(choice._id);
    for (const row of await ctx.db
      .query("memberSeen")
      .withIndex("by_member", (q) => q.eq("memberId", member._id))
      .collect())
      await ctx.db.delete(row._id);
  }
  for (const table of ["members", "invites", "folders", "accessKeys", "fonts"] as const) {
    for (const row of await byTeam(table)) {
      if ("imageStorageId" in row && row.imageStorageId) await ctx.storage.delete(row.imageStorageId);
      await ctx.db.delete(row._id);
    }
  }
  for (const row of await ctx.db
    .query("events")
    .withIndex("by_team_at", (q) => q.eq("teamId", team._id))
    .collect())
    await ctx.db.delete(row._id);
  // What a controller shared into it, or (for a controller) out of it.
  const sharesIn = await ctx.db
    .query("teamShares")
    .withIndex("by_to", (q) => q.eq("toTeamId", team._id))
    .collect();
  const sharesOut = await ctx.db
    .query("teamShares")
    .withIndex("by_from", (q) => q.eq("fromTeamId", team._id))
    .collect();
  for (const row of [...sharesIn, ...sharesOut]) await ctx.db.delete(row._id);
  const usage = await ctx.db
    .query("mcpUsage")
    .withIndex("by_team_day", (q) => q.eq("teamId", team._id))
    .collect();
  for (const row of usage) await ctx.db.delete(row._id);
  // Every agent connected by signing in: tokens and consents in the auth component, then the grants themselves.
  await revokeOAuth(ctx, { teamId: team._id });
  const grants = await ctx.db
    .query("agentGrants")
    .withIndex("by_team", (q) => q.eq("teamId", team._id))
    .collect();
  for (const grant of grants) await ctx.db.delete(grant._id);
  await ctx.db.delete(team._id);
}
