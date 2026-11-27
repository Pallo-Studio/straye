import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { effectiveAccess } from "../sharing";
import { canEdit, type RoomClaims, verifyRoomToken } from "./roomToken";

// Live sync is reached with the room pass (lib/roomToken.ts), not a Convex identity: link visitors have none, and a
// pass carries the role the person had when it was signed. Every sync query and mutation checks the pass, then the
// things that can change under a pass that is still valid: the file being deleted and, for link visitors, the link
// being turned off. A query re-runs when the file row changes, so a visitor is cut off the moment sharing goes off.

export type SyncAccess = { claims: RoomClaims; fileId: Id<"files">; file: Doc<"files"> };

/** The doc names a file has: its shell, or one of its pages (a page id). */
export const SHELL = "shell";
const DOC_NAME = /^[\w-]{1,64}$/;

export function checkDocName(doc: string): string {
  if (!DOC_NAME.test(doc)) throw new ConvexError({ code: "invalid", message: "That isn't a page of this file." });
  return doc;
}

/** Thrown for a pass that is expired or forged; the browser fetches a fresh one and tries again. */
export const PASS_EXPIRED = "Your pass to this file expired. Reload to get a new one.";

export async function syncAccess(ctx: QueryCtx, pass: string): Promise<SyncAccess> {
  const secret = process.env.ROOM_TOKEN_SECRET?.trim() ?? "";
  if (!secret) throw new ConvexError({ code: "misconfigured", message: "Live sync isn't set up on this deployment." });
  const claims = await verifyRoomToken(pass, secret);
  if (!claims) throw new ConvexError({ code: "pass_expired", message: PASS_EXPIRED });
  const fileId = ctx.db.normalizeId("files", claims.fileId);
  const file = fileId ? await ctx.db.get(fileId) : null;
  if (!fileId || !file) throw new ConvexError({ code: "not_allowed", message: "This file no longer exists." });
  if (claims.userId.startsWith("anon:")) {
    const team = await ctx.db.get(file.teamId);
    if (!team || effectiveAccess(file, team) !== "link")
      throw new ConvexError({ code: "not_allowed", message: "This file isn't shared by link any more." });
  }
  return { claims, fileId, file };
}

export const mayWrite = (access: SyncAccess) => canEdit(access.claims.role);
