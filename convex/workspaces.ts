import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { authComponent } from "./auth";
import {
  chooseWorkspace,
  controllerFor,
  currentMembership,
  forbidden,
  isPaused,
  memberOn,
  membershipsOf,
  publicFunction,
  refuse,
  teamKind,
} from "./lib/access";
import { recordEvent } from "./lib/events";
import { pendingInvitesFor } from "./onboarding";
import { role, teamKind as teamKindValidator } from "./schema";

// The workspace switcher. An account belongs to any number of workspaces (one member row each) and works in one at
// a time, remembered in workspaceChoices. Every other query reads that choice through lib/access.ts getAccess, so
// switching re-runs them all for the new workspace; the URLs stay the same.

export const workspaceView = v.object({
  teamId: v.id("teams"),
  name: v.string(),
  role,
  kind: teamKindValidator,
  /** Paused by the controller, or waiting to be deleted. Its own members can't get in; pinned controller staff can. */
  paused: v.boolean(),
  pinned: v.boolean(),
  current: v.boolean(),
});

/** The signed-in person's workspaces, their invites to others, and whether they are a controller. */
export const mine = publicFunction(
  query({
    args: {},
    returns: v.object({
      workspaces: v.array(workspaceView),
      invites: v.array(
        v.object({
          inviteId: v.id("invites"),
          teamId: v.id("teams"),
          teamName: v.string(),
          role,
          inviterName: v.union(v.null(), v.string()),
        }),
      ),
      controller: v.boolean(),
    }),
    handler: async (ctx) => {
      const user = await authComponent.safeGetAuthUser(ctx);
      if (!user) return { workspaces: [], invites: [], controller: false };
      const current = await currentMembership(ctx, user._id);
      const workspaces: (typeof workspaceView.type)[] = [];
      for (const member of await membershipsOf(ctx, user._id)) {
        const team = await ctx.db.get(member.teamId);
        if (!team) continue;
        workspaces.push({
          teamId: team._id,
          name: team.name,
          role: member.role,
          kind: teamKind(team),
          paused: isPaused(team),
          pinned: member.pinned === true,
          current: current?._id === member._id,
        });
      }
      return {
        workspaces,
        invites: user.emailVerified ? await pendingInvitesFor(ctx, user._id, user.email) : [],
        controller: (await controllerFor(ctx, user._id)) !== null,
      };
    },
  }),
);

/** Works in another of the person's workspaces from now on. */
export const switchTo = publicFunction(
  mutation({
    args: { teamId: v.id("teams") },
    returns: v.null(),
    handler: async (ctx, { teamId }) => {
      const user = await authComponent.safeGetAuthUser(ctx);
      if (!user) forbidden();
      const member = await memberOn(ctx, user._id, teamId);
      if (!member || !(await ctx.db.get(teamId))) refuse("You're not on that workspace.");
      await chooseWorkspace(ctx, user._id, teamId);
      return null;
    },
  }),
);

/**
 * Opening a file's link switches to the file's workspace when the person belongs to it. The editor route calls
 * this as it opens, so a link from another workspace works without a switch by hand. Returns the file's workspace,
 * or null when the person can't open the file from any of theirs (the editor then shows it as missing).
 */
export const switchToFile = publicFunction(
  mutation({
    args: { fileId: v.id("files") },
    returns: v.union(v.null(), v.id("teams")),
    handler: async (ctx, { fileId }): Promise<Id<"teams"> | null> => {
      const user = await authComponent.safeGetAuthUser(ctx);
      if (!user) forbidden();
      const file = await ctx.db.get(fileId);
      if (!file) return null;
      if (file.isScratchpad && file.ownerId !== user._id) return null;
      const member = await memberOn(ctx, user._id, file.teamId);
      if (!member) return null;
      await chooseWorkspace(ctx, user._id, file.teamId);
      return file.teamId;
    },
  }),
);

/**
 * Leaves a client workspace the person was placed in as controller staff. Ordinary members are removed by an
 * admin instead (members.remove), and nobody leaves their own controller team here.
 */
export const leave = publicFunction(
  mutation({
    args: { teamId: v.id("teams") },
    returns: v.null(),
    handler: async (ctx, { teamId }) => {
      const user = await authComponent.safeGetAuthUser(ctx);
      if (!user) forbidden();
      const member = await memberOn(ctx, user._id, teamId);
      if (!member) refuse("You're not on that workspace.");
      if (!member.pinned) refuse("Ask an admin of the workspace to remove you.");
      await ctx.db.delete(member._id);
      for (const row of await ctx.db
        .query("memberSeen")
        .withIndex("by_member", (q) => q.eq("memberId", member._id))
        .collect())
        await ctx.db.delete(row._id);
      await recordEvent(ctx, { teamId, kind: "org.left", actor: { userId: user._id, name: member.name } });
      const next = await currentMembership(ctx, user._id);
      if (next) await chooseWorkspace(ctx, user._id, next.teamId);
      return null;
    },
  }),
);
