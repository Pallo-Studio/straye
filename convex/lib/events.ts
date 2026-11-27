import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export type EventKind = Doc<"events">["kind"];

export type Actor = { userId: string; name: string };

/** Records what a controller or admin did, for the activity list on the Organisations page. */
export async function recordEvent(
  ctx: MutationCtx,
  event: { teamId: Id<"teams">; kind: EventKind; actor: Actor; subject?: string; detail?: string },
): Promise<void> {
  await ctx.db.insert("events", {
    teamId: event.teamId,
    kind: event.kind,
    actorId: event.actor.userId,
    actorName: event.actor.name,
    ...(event.subject !== undefined ? { subject: event.subject } : {}),
    ...(event.detail !== undefined ? { detail: event.detail } : {}),
    at: Date.now(),
  });
}
