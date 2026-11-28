import { v } from "convex/values";
import { agentUserId } from "../src/lib/server/mcp/working";
import { internalQuery } from "./_generated/server";
import { refuse } from "./lib/access";
import { requireFile } from "./lib/files";
import { keyAccess } from "./lib/keys";
import { readOnly } from "./lib/plans";

// What the local MCP server (`straye mcp`, packages/cli) may do with one file, checked against its access key every
// time, like every call on the cloud path (convex/mcp.ts). Read by the /mcp/local route (lib/mcpLocalHttp.ts).

export const access = internalQuery({
  args: { hash: v.string(), fileId: v.string() },
  returns: v.object({ fileId: v.id("files"), by: v.string(), write: v.boolean(), keyId: v.string() }),
  handler: async (ctx, { hash, fileId }) => {
    const key = await keyAccess(ctx, hash);
    const id = ctx.db.normalizeId("files", fileId);
    if (!id) refuse(`File not found: "${fileId}".`);
    const file = await requireFile(ctx, key, id);
    return {
      fileId: file._id,
      keyId: key.agent.id,
      // Changes are credited to the agent, as on the cloud path.
      by: agentUserId(key.agent.id),
      // A viewer's agent reads; so does everyone's in a workspace read only for an unpaid bill.
      write: key.role !== "viewer" && !readOnly(key.team),
    };
  },
});
