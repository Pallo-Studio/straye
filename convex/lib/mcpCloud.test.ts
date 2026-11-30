import { CanvasDoc } from "@straye/doc";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { envForTests, setup } from "../test.setup";
import { hostIO } from "./mcpLocalHttp";

// The cloud MCP server's tool calls in the default runtime (lib/mcpCloud.ts): what it keeps in memory for a call,
// and which files it leaves to the Node action.

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
});
afterEach(() => vi.unstubAllEnvs());

/** A store of docs behind the queries loadDoc makes, counting reads per doc. */
function fakeStore(docs: Record<string, Uint8Array>) {
  const reads: Record<string, number> = {};
  const ctx = {
    async runQuery(fn: unknown, args: { doc: string }) {
      switch (getFunctionName(fn as never)) {
        case "mcpLocal:access":
          return { fileId: "file", write: true, by: "agent:key", keyId: "key", agentName: "Test" };
        case "docStore:readHead":
          reads[args.doc] = (reads[args.doc] ?? 0) + 1;
          return { gen: 1, chunks: 1, upTo: 0 };
        case "docStore:readChunk":
          return (docs[args.doc] as Uint8Array).slice().buffer;
        case "docStore:readUpdates":
          return { gen: 1, updates: [], more: false };
        default:
          throw new Error(`unexpected ${getFunctionName(fn as never)}`);
      }
    },
  } as unknown as ActionCtx;
  return { ctx, reads };
}

const docState = () => {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  doc.ensurePage();
  return Y.encodeStateAsUpdate(doc.ydoc);
};

describe("a cloud tool call's docs", () => {
  it("keeps the shell for the whole call and only the latest page, so walking a big file holds one page", async () => {
    const { ctx, reads } = fakeStore({ shell: docState(), p1: docState(), p2: docState() });
    const io = hostIO(ctx, "hash", "cloud");
    const read = (doc: string) => io.readDoc?.("file", doc);
    await read("shell");
    await read("p1");
    await read("p1");
    await read("shell");
    await read("p2");
    // p1 was let go when p2 was read, so it comes from the store again; the shell never does.
    await read("p1");
    expect(reads).toEqual({ shell: 1, p1: 2, p2: 1 });
  });
});

describe("which files run in the Node action", () => {
  it("measures a file by its largest stored doc", async () => {
    const t = setup();
    const fileId = await t.run(async (ctx) => {
      const teamId = await ctx.db.insert("teams", { name: "Team", defaultFileAccess: "team" });
      const id = await ctx.db.insert("files", {
        teamId,
        name: "Big",
        createdBy: "user",
        lastEditedAt: 0,
        isScratchpad: false,
      });
      for (const [doc, bytes] of [
        ["shell", 4_000],
        ["page", 3 * 1024 * 1024],
      ] as const)
        await ctx.db.insert("docHeads", { fileId: id, doc, gen: 1, chunks: 3, bytes, upTo: 0 });
      return id;
    });
    const { LARGEST_DOC_HERE } = await import("./mcpCloud");
    const largest = await t.query(internal.mcpLocal.largestDoc, { fileId });
    expect(largest).toBe(3 * 1024 * 1024);
    expect(largest > LARGEST_DOC_HERE).toBe(true);
    expect(await t.query(internal.mcpLocal.largestDoc, { fileId: "not-a-file" })).toBe(0);
  });
});
