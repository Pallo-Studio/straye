import { CanvasDoc, ShellDoc } from "@straye/doc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { api, internal } from "./_generated/api";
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

describe("the local server against review findings", () => {
  async function fixture() {
    const t = setup();
    const { users, teamId } = await team(t, { "soren@straye.dev": "editor", "maya@fieldnote.app": "viewer" });
    const fileId = await users["soren@straye.dev"].as.mutation(api.files.create, { name: "Review" });
    const key = async (email: "soren@straye.dev" | "maya@fieldnote.app") =>
      (await users[email].as.action(api.accessKeys.create, { name: "Review" })).secret;
    const request = async (secret: string, body: Record<string, unknown>) => {
      const answer = await local(t, secret, body);
      if (!answer.body.ok) throw new Error(answer.body.error);
      return answer.body.result as never;
    };
    const call = (tool: string, args: Record<string, unknown>) => ({
      tool,
      args,
      file: { id: fileId, name: "Review" },
      focus: null,
      origin: "https://app.straye.test",
      agent: { keyId: "forged-agent", name: "Review" },
    });
    const hostFor = async (secret: string) => {
      const { localHost } = await import("../packages/cli/src/host");
      const host = localHost(
        { url: "https://api.straye.test", key: secret, request: (body) => request(secret, body) },
        "https://app.straye.test",
      );
      const identity = await request(secret, { type: "op", op: "identify", args: {} });
      return { host, identity, ctx: { host, identity, hash: "", origin: "https://app.straye.test" } };
    };
    return { t, teamId: teamId as Id<"teams">, fileId, key, request, call, hostFor };
  }

  it("refuses shell and page tools through docOp: they run locally, and a viewer can't write through it", async () => {
    const { t, fileId, key, call } = await fixture();
    const viewer = await key("maya@fieldnote.app");
    const write = {
      type: "docOp",
      fileId,
      op: "shellMcp",
      args: { call: call("create_page", { name: "Viewer wrote this" }) },
    };
    expect((await local(t, viewer, write)).body.ok).toBe(false);
    const moved = await local(t, viewer, { type: "docOp", fileId, op: "releaseMove", args: { pageId: "p", ids: [] } });
    expect(moved.body).toMatchObject({ ok: false, error: expect.stringMatching(/not change/) });
  });

  it("charges cloud doc work like a cloud call, and refuses it past the weekly allowance", async () => {
    vi.stubEnv("CREEM_API_KEY", "creem_test_x");
    vi.stubEnv("CREEM_WEBHOOK_SECRET", "secret");
    const { t, teamId, fileId, key } = await fixture();
    const secret = await key("soren@straye.dev");
    await t.run(async (ctx) => {
      const { rateLimiter } = await import("./lib/limits");
      await rateLimiter.limit(ctx, "mcpWeek", {
        key: teamId,
        count: 250,
        config: { kind: "token bucket", rate: 250, period: 7 * 24 * 3_600_000, capacity: 250 },
      });
    });
    // Routing a node to its page is bookkeeping and stays free; a render page runs in the cloud and is charged.
    expect((await local(t, secret, { type: "docOp", fileId, op: "locate", args: { nodeIds: ["x"] } })).body.ok).toBe(
      true,
    );
    const refused = await local(t, secret, {
      type: "docOp",
      fileId,
      op: "renderHtml",
      args: { pageId: "p", nodeIds: [] },
    });
    expect(refused.body).toMatchObject({ ok: false, error: expect.stringMatching(/250 agent calls/) });
    const local1 = await local(t, secret, { type: "docOp", fileId, op: "pageMcp", args: {} });
    expect(local1.body).toMatchObject({ ok: false, error: expect.stringMatching(/runs on your machine/) });
  });

  it("finds a layer made on another page at once: the page is published before the tool answers", async () => {
    const { fileId, key, hostFor } = await fixture();
    const { host, ctx } = await hostFor(await key("soren@straye.dev"));
    const { callTool } = await import("../src/lib/server/mcp/tools");
    await callTool(ctx, "create_page", { fileId, name: "Second" });
    const outline = await host.docOp<{ pages: { id: string }[] }>(fileId, "outline", {});
    const pageId = outline.pages[1]?.id;
    const made = await callTool(ctx, "create_artboard", {
      fileId,
      pageId,
      name: "Second page board",
      styles: { width: "400px", height: "300px" },
    });
    const texts = made.content.filter((block) => block.type === "text") as { text: string }[];
    const nodeId = (JSON.parse(texts.at(-1)?.text ?? "{}") as { id: string }).id;
    const answer = await callTool(ctx, "get_node_info", { fileId, nodeId });
    expect(answer.isError).not.toBe(true);
  });

  it("outlines text in an uploaded font with that font's own bytes", async () => {
    const { t, teamId, fileId, key, request, hostFor } = await fixture();
    const secret = await key("soren@straye.dev");
    const { readFileSync } = await import("node:fs");
    const fontBytes = readFileSync("node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2");
    const fontKey = `fonts/${teamId}/bbbbbbbbbbbbbbbbbbbbbbbb.woff2`;
    const { storeBlob } = await import("./test.setup");
    await storeBlob(t, fontKey, fontBytes, "font/woff2");
    const { identity, ctx } = await hostFor(secret);
    await t.mutation(internal.fonts.register, {
      teamId,
      userId: (identity as { userId: string }).userId,
      family: "Review Custom",
      weight: 400,
      style: "normal",
      key: fontKey,
      format: "woff2",
      fileName: "custom.woff2",
      size: fontBytes.length,
    });
    const state = await request(secret, { type: "read", fileId, doc: "shell" });
    const shellDoc = new Y.Doc();
    Y.applyUpdate(shellDoc, Buffer.from((state as { state: string }).state, "base64"));
    const shell = new ShellDoc(shellDoc);
    const pageId = shell.pages()[0]?.id as string;
    const ydoc = new Y.Doc();
    const page = new CanvasDoc(ydoc, { shell, pageId });
    const nodeId = page.createNode(
      {
        type: "text",
        name: "Custom font text",
        text: "Hi",
        styles: { fontFamily: "Review Custom", fontSize: 40, position: "absolute" },
      },
      { parentId: null, pageId },
    );
    await request(secret, { type: "push", fileId, doc: pageId, update: b64(Y.encodeStateAsUpdate(ydoc)) });
    // The font file comes from the service's public asset route.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes(`/assets/${fontKey}`) ? new Response(fontBytes) : new Response("", { status: 404 }),
      ),
    );
    const { callTool } = await import("../src/lib/server/mcp/tools");
    const answer = await callTool(ctx, "boolean_nodes", { fileId, nodeIds: [nodeId], operation: "flatten" });
    vi.unstubAllGlobals();
    expect(answer.isError).not.toBe(true);
  });

  it("lets a viewer's agent read a page that owes a token rename", async () => {
    const { fileId, key, request, call, hostFor } = await fixture();
    const editor = await hostFor(await key("soren@straye.dev"));
    await editor.host.docOp(fileId, "shellMcp", {
      call: call("create_tokens", { tokens: [{ name: "brand", type: "color", value: "#ff0000" }] }),
    });
    await editor.host.docOp(fileId, "shellMcp", {
      call: call("set_tokens", { tokens: [{ name: "brand", newName: "primary" }] }),
    });
    const viewerKey = await key("maya@fieldnote.app");
    const state = await request(viewerKey, { type: "read", fileId, doc: "shell" });
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, Buffer.from((state as { state: string }).state, "base64"));
    expect(new ShellDoc(ydoc).renames()).toHaveLength(1);
    const viewer = await hostFor(viewerKey);
    const { callTool } = await import("../src/lib/server/mcp/tools");
    const answer = await callTool(viewer.ctx, "get_basic_info", { fileId });
    expect(answer.isError).not.toBe(true);
  });
});
