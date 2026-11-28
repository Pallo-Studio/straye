import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { assertPerfSeedAllowed } from "./lib/perfGuard";
import { seedShell } from "./lib/seed";
import { normalizeEmail } from "./lib/text";

// The database side of the perf suite's seeding (perfSeed.ts). Internal, and only on a local deployment
// (lib/perfGuard.ts).

/** The controller team (the one /setup makes) and the seeded admin's membership on it. */
export const memberOf = internalQuery({
  args: { email: v.string() },
  returns: v.union(v.null(), v.object({ teamId: v.id("teams"), userId: v.string() })),
  handler: async (ctx, { email }) => {
    assertPerfSeedAllowed();
    const address = normalizeEmail(email);
    const team = await ctx.db
      .query("teams")
      .withIndex("by_kind", (q) => q.eq("kind", "controller"))
      .first();
    if (!team) return null;
    const member = (
      await ctx.db
        .query("members")
        .withIndex("by_team", (q) => q.eq("teamId", team._id))
        .collect()
    ).find((row) => row.email === address);
    return member ? { teamId: team._id, userId: member.userId } : null;
  },
});

/** The team's live (not archived) files with these names, so a rerun finds what an earlier run made. */
export const filesNamed = internalQuery({
  args: { teamId: v.id("teams"), names: v.array(v.string()) },
  returns: v.array(v.object({ fileId: v.id("files"), name: v.string(), hasThumbnail: v.boolean() })),
  handler: async (ctx, { teamId, names }) => {
    assertPerfSeedAllowed();
    const wanted = new Set(names);
    const files = await ctx.db
      .query("files")
      .withIndex("by_team", (q) => q.eq("teamId", teamId))
      .collect();
    return files
      .filter((file) => wanted.has(file.name) && file.archivedAt === undefined && !file.isScratchpad)
      .map((file) => ({ fileId: file._id, name: file.name, hasThumbnail: !!file.thumbnailKey }));
  },
});

/**
 * A file at the top of the team's Files. `shell` writes the usual one-page shell (an empty file); without it the
 * seeding action writes the shell and pages itself.
 */
export const createFile = internalMutation({
  args: { teamId: v.id("teams"), userId: v.string(), name: v.string(), shell: v.boolean() },
  returns: v.id("files"),
  handler: async (ctx, { teamId, userId, name, shell }) => {
    assertPerfSeedAllowed();
    const now = Date.now();
    const fileId = await ctx.db.insert("files", {
      teamId,
      name,
      createdBy: userId,
      lastEditedAt: now,
      isScratchpad: false,
      // Team access, so the file needs no share link to open, like any file made from the dashboard.
    });
    if (shell) await seedShell(ctx, fileId);
    return fileId;
  },
});

/** Puts aside a file an interrupted run left half written, so the next run makes it again under the same name. */
export const archive = internalMutation({
  args: { fileId: v.id("files"), userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { fileId, userId }) => {
    assertPerfSeedAllowed();
    await ctx.db.patch(fileId, { archivedAt: Date.now(), archivedBy: userId });
    return null;
  },
});
