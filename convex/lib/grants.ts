import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

// What a guest can see (schema.ts grants): folders, with everything in them and below them, and single files.

export function isLiveGrant(grant: Pick<Doc<"grants">, "expiresAt">, now = Date.now()): boolean {
  return grant.expiresAt === undefined || grant.expiresAt > now;
}

/** A guest's live grants in one workspace. */
export async function liveGrantsFor(
  ctx: QueryCtx,
  userId: string,
  teamId: Id<"teams">,
  now = Date.now(),
): Promise<Doc<"grants">[]> {
  const rows = await ctx.db
    .query("grants")
    .withIndex("by_user_team", (q) => q.eq("userId", userId).eq("teamId", teamId))
    .collect();
  return rows.filter((grant) => isLiveGrant(grant, now));
}

/** The folder and every folder above it, nearest first. Stops on a loop or a missing parent. */
export async function folderChain(ctx: QueryCtx, folderId: Id<"folders"> | undefined): Promise<Id<"folders">[]> {
  const chain: Id<"folders">[] = [];
  let next = folderId;
  while (next && chain.length < 50 && !chain.includes(next)) {
    chain.push(next);
    const folder = await ctx.db.get(next);
    next = folder?.parentId;
  }
  return chain;
}

/** Whether a set of grants opens a file: granted itself, or inside a granted folder at any depth. */
export async function grantsOpenFile(ctx: QueryCtx, grants: Doc<"grants">[], file: Doc<"files">): Promise<boolean> {
  if (grants.some((grant) => grant.fileId === file._id)) return true;
  const folders = new Set(grants.flatMap((grant) => (grant.folderId ? [grant.folderId] : [])));
  if (folders.size === 0 || !file.folderId) return false;
  return (await folderChain(ctx, file.folderId)).some((id) => folders.has(id));
}

/** Whether a set of grants opens a folder: granted itself, or inside a granted folder. */
export async function grantsOpenFolder(
  ctx: QueryCtx,
  grants: Doc<"grants">[],
  folderId: Id<"folders">,
): Promise<boolean> {
  const folders = new Set(grants.flatMap((grant) => (grant.folderId ? [grant.folderId] : [])));
  if (folders.size === 0) return false;
  return (await folderChain(ctx, folderId)).some((id) => folders.has(id));
}
