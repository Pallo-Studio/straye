import { BatchedReplay } from "@convex-dev/batched-replay";
import { Presence } from "@convex-dev/presence";
import { ConvexError, v } from "convex/values";
import { sanitizePresence } from "../src/lib/sync/presence-wire";
import { components } from "./_generated/api";
import { internalMutation, mutation, query } from "./_generated/server";
import { publicFunction } from "./lib/access";
import { syncAccess } from "./lib/syncAccess";

// Who is in a file and where they are looking (src/lib/sync/convex-presence.ts). Each open tab is one member of
// the file's presence room, keyed `<userId>|<tab>`, carrying its awareness state (name, colour, selection, page,
// viewport) as the room data. Cursors move too often for that, so they go through batched replay: about four
// writes a second per person moving, replayed smoothly by everyone watching.

const presence = new Presence(components.presence);
const cursors = new BatchedReplay<{ x: number; y: number } | null>(components.batchedReplay, { retentionMs: 60_000 });

/** A tab's key in the file's room: the pass's user, so nobody speaks for anyone else, plus the tab's own id. */
function memberKey(userId: string, tab: string): string {
  if (!/^[\w-]{1,40}$/.test(tab)) throw new ConvexError({ code: "invalid", message: "That isn't a tab id." });
  return `${userId}|${tab}`;
}

/** Presence states are small; anything bigger is a mistake or abuse (presence-wire.ts caps the same). */
const MAX_STATE_BYTES = 16_384;

/** Keeps this tab in the room. Call about every 10 s; a tab that stops is shown as gone shortly after. */
export const heartbeat = publicFunction(
  mutation({
    args: { pass: v.string(), tab: v.string(), interval: v.number() },
    returns: v.object({ roomToken: v.string(), sessionToken: v.string() }),
    handler: async (ctx, { pass, tab, interval }) => {
      const access = await syncAccess(ctx, pass);
      return await presence.heartbeat(
        ctx,
        access.fileId,
        memberKey(access.claims.userId, tab),
        tab,
        Math.min(Math.max(interval, 5_000), 60_000),
      );
    },
  }),
);

/** Replaces this tab's presence state (everything but the cursor). */
export const setState = publicFunction(
  mutation({
    args: { pass: v.string(), tab: v.string(), state: v.any() },
    returns: v.null(),
    handler: async (ctx, { pass, tab, state }) => {
      const access = await syncAccess(ctx, pass);
      if (JSON.stringify(state ?? null).length > MAX_STATE_BYTES)
        throw new ConvexError({ code: "invalid", message: "That presence state is too big." });
      // The name, id and colour come from the pass, never the browser (presence-wire.ts sanitizePresence).
      const clean = sanitizePresence(state, { id: access.claims.userId, name: access.claims.name, kind: "person" });
      await presence.updateRoomUser(ctx, access.fileId, memberKey(access.claims.userId, tab), {
        state: clean,
        user: { id: access.claims.userId, name: access.claims.name },
        // The room this state belongs to: `list` shows it only to passes for this file.
        fileId: access.fileId,
      });
      return null;
    },
  }),
);

/** Leaves at once (a closed tab), instead of waiting for the heartbeat to lapse. */
export const leave = publicFunction(
  mutation({
    args: { pass: v.string(), sessionToken: v.string() },
    returns: v.null(),
    handler: async (ctx, { pass, sessionToken }) => {
      await syncAccess(ctx, pass);
      await presence.disconnect(ctx, sessionToken);
      return null;
    },
  }),
);

/** Everyone online in the file with their states, and the agents working in it. */
export const list = publicFunction(
  query({
    args: { pass: v.string(), roomToken: v.string() },
    returns: v.object({
      members: v.array(v.object({ key: v.string(), userId: v.string(), name: v.string(), state: v.any() })),
      agents: v.array(
        v.object({ keyId: v.string(), name: v.string(), pageId: v.string(), nodeIds: v.array(v.string()) }),
      ),
    }),
    handler: async (ctx, { pass, roomToken }) => {
      const access = await syncAccess(ctx, pass);
      const listed = await presence.list(ctx, roomToken, 200);
      const members = listed
        .filter((member) => member.online)
        .flatMap((member) => {
          const data = member.data as
            | { state?: unknown; user?: { id: string; name: string }; fileId?: string }
            | undefined;
          // A room token for another file shows nobody: only states set for the pass's own file are returned.
          if (!data?.user || data.fileId !== access.fileId || !member.userId.startsWith(`${data.user.id}|`)) return [];
          return [{ key: member.userId, userId: data.user.id, name: data.user.name, state: data.state ?? null }];
        });
      const agents = await ctx.db
        .query("agentPresence")
        .withIndex("by_file", (q) => q.eq("fileId", access.fileId))
        .take(50);
      return {
        members,
        agents: agents.map((agent) => ({
          keyId: agent.keyId,
          name: agent.name,
          pageId: agent.pageId,
          nodeIds: agent.nodeIds,
        })),
      };
    },
  }),
);

const sample = v.object({ t: v.number(), v: v.union(v.null(), v.object({ x: v.number(), y: v.number() })) });

/** One batch of this tab's cursor samples (batched replay's Sender sends about every 250 ms while it moves). */
export const moveCursor = publicFunction(
  mutation({
    args: { pass: v.string(), tab: v.string(), samples: v.array(sample), duration: v.number() },
    returns: v.null(),
    handler: async (ctx, { pass, tab, samples, duration }) => {
      const access = await syncAccess(ctx, pass);
      if (samples.length > 400) throw new ConvexError({ code: "invalid", message: "Too many cursor samples." });
      await cursors.append(ctx, {
        room: access.fileId,
        stream: memberKey(access.claims.userId, tab),
        samples,
        duration,
      });
      return null;
    },
  }),
);

/** The latest cursor batches of everyone moving in the file, for batched replay's Player. */
export const cursorBatches = publicFunction(
  query({
    args: { pass: v.string() },
    returns: v.array(v.object({ stream: v.string(), batches: v.array(v.any()) })),
    handler: async (ctx, { pass }) => {
      const access = await syncAccess(ctx, pass);
      const { streams } = await cursors.streams(ctx, { room: access.fileId });
      const out = [];
      for (const { stream } of streams.slice(0, 50)) {
        out.push({ stream, batches: await cursors.latest(ctx, { room: access.fileId, stream, count: 3 }) });
      }
      return out;
    },
  }),
);

/** Drops agents whose working indicators ran out (every minute, crons.ts). */
export const expireAgents = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const stale = await ctx.db
      .query("agentPresence")
      .withIndex("by_expiry", (q) => q.lt("expiresAt", Date.now()))
      .take(200);
    for (const row of stale) await ctx.db.delete(row._id);
    return null;
  },
});
