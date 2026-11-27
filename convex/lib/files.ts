import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Access } from "./access";
import { isGuest, refuse } from "./access";
import { grantsOpenFile, liveGrantsFor } from "./grants";
import { seedShell } from "./seed";

export const SCRATCHPAD_NAME = "Scratchpad";

/** Every member has exactly one Scratchpad. Idempotent, so it doubles as a repair for older accounts. */
export async function ensureScratchpad(ctx: MutationCtx, teamId: Id<"teams">, userId: string): Promise<Id<"files">> {
  const existing = await ctx.db
    .query("files")
    .withIndex("by_owner", (q) => q.eq("ownerId", userId))
    .collect();
  const mine = existing.find((file) => file.isScratchpad && file.teamId === teamId);
  if (mine) return mine._id;
  const fileId = await ctx.db.insert("files", {
    teamId,
    name: SCRATCHPAD_NAME,
    createdBy: userId,
    lastEditedAt: Date.now(),
    isScratchpad: true,
    ownerId: userId,
  });
  await seedShell(ctx, fileId);
  return fileId;
}

/**
 * A file the caller may see: a team file, or their own Scratchpad. Someone else's Scratchpad reads as missing,
 * the same as a file from another team. A guest sees only files shared with them (lib/grants.ts), and never an
 * archived one.
 */
export async function visibleFile(ctx: QueryCtx, access: Access, fileId: Id<"files">): Promise<Doc<"files"> | null> {
  const file = await ctx.db.get(fileId);
  if (!file || file.teamId !== access.team._id) return null;
  if (file.isScratchpad && file.ownerId !== access.userId) return null;
  if (isGuest(access)) {
    if (file.isScratchpad || file.archivedAt !== undefined) return null;
    const grants = await liveGrantsFor(ctx, access.userId, access.team._id);
    if (!(await grantsOpenFile(ctx, grants, file))) return null;
  }
  return file;
}

export async function requireFile(ctx: QueryCtx, access: Access, fileId: Id<"files">): Promise<Doc<"files">> {
  const file = await visibleFile(ctx, access, fileId);
  if (!file) refuse("That file no longer exists.");
  return file;
}

/** Scratchpads are permanent: no rename, move, archive, delete or duplicate-into-folder. */
export function assertNotScratchpad(file: Doc<"files">, action: string): void {
  if (file.isScratchpad) refuse(`Your Scratchpad can't be ${action}.`);
}

export async function requireFolder(ctx: QueryCtx, access: Access, folderId: Id<"folders">): Promise<Doc<"folders">> {
  const folder = await ctx.db.get(folderId);
  if (!folder || folder.teamId !== access.team._id) refuse("That folder no longer exists.");
  return folder;
}

export function cleanFileName(name: string): string {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!clean) refuse("Give it a name.");
  return clean;
}
