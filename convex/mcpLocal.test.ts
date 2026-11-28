import { CanvasDoc, ShellDoc } from "@straye/doc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { envForTests, setup, type T, team } from "./test.setup";

// POST /mcp/local: what the local MCP server (packages/cli) reads and writes, checked against its key each time.

beforeEach(() => {
  for (const [name, value] of Object.entries({ ...envForTests, INTERNAL_API_SECRET: "internal" }))
    vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const people = { "tamsin@straye.dev": "admin", "soren@straye.dev": "editor", "maya@fieldnote.app": "viewer" } as const;

async function local(t: T, key: string | null, body: Record<string, unknown>) {
  const response = await t.fetch("/mcp/local", {
    method: "POST",
    headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: response.status,
    body: (await response.json()) as { ok: boolean; result?: unknown; error?: string },
  };
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

async function setupFile() {
  const t = setup();
  const { users } = await team(t, people);
  const keyOf = async (email: keyof typeof people) =>
    (await users[email].as.action(api.accessKeys.create, { name: "Laptop" })).secret;
  const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Brand" });
  return { t, users, keyOf, fileId };
}

describe("the local MCP server's route", () => {
  it("refuses a request without a working key", async () => {
    const { t, fileId } = await setupFile();
    expect((await local(t, null, { type: "read", fileId, doc: "shell" })).status).toBe(401);
    expect((await local(t, "pk_not_a_key", { type: "read", fileId, doc: "shell" })).status).toBe(401);
  });

  it("reads a doc, takes back what the tool changed, and credits it to the agent", async () => {
    const { t, keyOf, fileId } = await setupFile();
    const key = await keyOf("soren@straye.dev");
    const shell = await local(t, key, { type: "read", fileId, doc: "shell" });
    expect(shell.body.ok).toBe(true);
    const shellDoc = new Y.Doc();
    Y.applyUpdate(shellDoc, Buffer.from((shell.body.result as { state: string }).state, "base64"));
    const pageId = new ShellDoc(shellDoc).pages()[0]?.id as string;
    const pageRead = await local(t, key, { type: "read", fileId, doc: pageId });
    const pageDoc = new Y.Doc();
    Y.applyUpdate(pageDoc, Buffer.from((pageRead.body.result as { state: string }).state, "base64"));
    const made: Uint8Array[] = [];
    pageDoc.on("update", (update: Uint8Array) => made.push(update));
    const page = new CanvasDoc(pageDoc, { shell: new ShellDoc(shellDoc), pageId });
    const id = page.createArtboard(pageId, { name: "Made locally" });
    expect(await local(t, key, { type: "push", fileId, doc: pageId, update: b64(Y.mergeUpdates(made)) })).toMatchObject(
      {
        status: 200,
        body: { ok: true, result: { pushed: true } },
      },
    );
    const again = await local(t, key, { type: "read", fileId, doc: pageId });
    const check = new Y.Doc();
    Y.applyUpdate(check, Buffer.from((again.body.result as { state: string }).state, "base64"));
    expect(new CanvasDoc(check, { shell: new ShellDoc(shellDoc), pageId }).node(id)?.name).toBe("Made locally");
    const rows = await t.run((ctx) => ctx.db.query("docUpdates").collect());
    expect(rows.some((row) => row.doc === pageId && row.by.startsWith("agent:"))).toBe(true);
  });

  it("lets a viewer's agent read but not write, and nobody write a workspace gone read only", async () => {
    const { t, keyOf, fileId } = await setupFile();
    const viewer = await keyOf("maya@fieldnote.app");
    expect((await local(t, viewer, { type: "read", fileId, doc: "shell" })).body.ok).toBe(true);
    const refused = await local(t, viewer, { type: "push", fileId, doc: "shell", update: b64(new Uint8Array([0, 0])) });
    expect(refused.body).toMatchObject({ ok: false, error: expect.stringMatching(/not change/) });
    vi.stubEnv("CREEM_API_KEY", "creem_test_x");
    vi.stubEnv("CREEM_WEBHOOK_SECRET", "secret");
    const editor = await keyOf("soren@straye.dev");
    const teamId = await t.run(async (ctx) => (await ctx.db.get(fileId as Id<"files">))?.teamId as Id<"teams">);
    await t.run((ctx) =>
      ctx.db.patch(teamId, {
        plan: "pro",
        billing: {
          customerId: "c",
          subscriptionId: "s",
          status: "past_due",
          interval: "month",
          seats: 3,
          updatedAt: 0,
          pastDueSince: 1,
          readOnlySince: 2,
        },
      }),
    );
    const readOnly = await local(t, editor, {
      type: "push",
      fileId,
      doc: "shell",
      update: b64(new Uint8Array([0, 0])),
    });
    expect(readOnly.body.ok).toBe(false);
  });

  it("counts local calls without spending the weekly allowance meant for the cloud", async () => {
    vi.stubEnv("CREEM_API_KEY", "creem_test_x");
    vi.stubEnv("CREEM_WEBHOOK_SECRET", "secret");
    const { t, keyOf, fileId } = await setupFile();
    const key = await keyOf("soren@straye.dev");
    const teamId = await t.run(async (ctx) => (await ctx.db.get(fileId as Id<"files">))?.teamId as Id<"teams">);
    // The Free workspace has used all 250 of its cloud calls this week.
    await t.run(async (ctx) => {
      const { rateLimiter } = await import("./lib/limits");
      await rateLimiter.limit(ctx, "mcpWeek", {
        key: teamId,
        count: 250,
        config: { kind: "token bucket", rate: 250, period: 7 * 24 * 3_600_000, capacity: 250 },
      });
    });
    const { sha256Hex } = await import("./lib/crypto");
    const { internal } = await import("./_generated/api");
    await expect(
      t.mutation(internal.mcp.begin, { hash: await sha256Hex(key), tool: "get_basic_info" }),
    ).rejects.toThrow(/used its 250 agent calls/);
    const begun = await local(t, key, { type: "op", op: "begin", args: { tool: "get_basic_info" } });
    expect(begun.body.ok).toBe(true);
    const usage = await t.run((ctx) => ctx.db.query("mcpUsage").collect());
    expect(usage.reduce((sum, row) => sum + row.count, 0)).toBe(1);
  });

  it("never reads an export by its key: those are signed links", async () => {
    const { t, keyOf } = await setupFile();
    const key = await keyOf("soren@straye.dev");
    const read = await local(t, key, { type: "readAsset", url: "https://api.straye.test/assets/exports/x/y.png" });
    expect(read.body).toEqual({ ok: true, result: null });
  });
});
