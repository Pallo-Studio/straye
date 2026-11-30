import { v } from "convex/values";
import { agentUserId } from "../src/lib/server/mcp/working";
import { internalMutation, internalQuery } from "./_generated/server";
import { refuse } from "./lib/access";
import { requireFile } from "./lib/files";
import { keyAccess } from "./lib/keys";
import { limitOrThrow, spendMcpCall } from "./lib/limits";
import { billedTeam, readOnly } from "./lib/plans";

// What the local MCP server (`straye mcp`, packages/cli) may do with one file, checked against its access key every
// time, like every call on the cloud path (convex/mcp.ts). Read by the /mcp/local route (lib/mcpLocalHttp.ts).

export const access = internalQuery({
  args: { hash: v.string(), fileId: v.string() },
  returns: v.object({
    fileId: v.id("files"),
    by: v.string(),
    write: v.boolean(),
    keyId: v.string(),
    agentName: v.string(),
  }),
  handler: async (ctx, { hash, fileId }) => {
    const key = await keyAccess(ctx, hash);
    const id = ctx.db.normalizeId("files", fileId);
    if (!id) refuse(`File not found: "${fileId}".`);
    const file = await requireFile(ctx, key, id);
    return {
      fileId: file._id,
      keyId: key.agent.id,
      agentName: key.agent.name,
      // Changes are credited to the agent, as on the cloud path.
      by: agentUserId(key.agent.id),
      // A viewer's agent reads; so does everyone's in a workspace read only for an unpaid bill.
      write: key.role !== "viewer" && !readOnly(await billedTeam(ctx, key.team)),
    };
  },
});

/**
 * Work the local server asks the service to do in the cloud (a doc op in a Node action, a stored image) is charged
 * like a cloud call: the burst limit and, on Free, the weekly allowance. Local doc work, which the service only reads
 * and writes for, isn't (convex/mcp.ts begin with local).
 */
export const chargeCloud = internalMutation({
  args: { hash: v.string() },
  returns: v.null(),
  handler: async (ctx, { hash }) => {
    const key = await keyAccess(ctx, hash);
    await limitOrThrow(ctx, "mcpBurst", key.agent.id);
    await spendMcpCall(ctx, await billedTeam(ctx, key.team));
    return null;
  },
});

/**
 * The largest stored doc of a file, in bytes (its compacted snapshot), or 0 for an id that isn't a file. Cloud tool
 * calls on a file with a doc this big run in the Node action, which has the memory to open it (lib/mcpCloud.ts).
 */
export const largestDoc = internalQuery({
  args: { fileId: v.string() },
  returns: v.number(),
  handler: async (ctx, { fileId }) => {
    const id = ctx.db.normalizeId("files", fileId);
    if (!id) return 0;
    let largest = 0;
    const heads = ctx.db.query("docHeads").withIndex("by_file", (q) => q.eq("fileId", id));
    for await (const head of heads) largest = Math.max(largest, head.bytes);
    return largest;
  },
});
