import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolError } from "./mcp/results";
import { docOp, pagedHost, storeDataUrls } from "./paged-host";

// The Worker's host for the MCP server on a file's docs in Convex: data: URL images are stored in R2 first, and
// every operation goes to POST /docs/op.

const PNG = "data:image/png;base64,iVBORw0KGgo=";

afterEach(() => vi.restoreAllMocks());

describe("data: URL images", () => {
  it("are swapped for their stored URL wherever they are in a call's arguments, each stored once", async () => {
    const stored: string[] = [];
    const store = async (dataUrl: string) => {
      stored.push(dataUrl);
      return `/api/assets/assets/f/${stored.length}.png`;
    };
    const args = {
      html: `<img src="${PNG}"><div style="background-image: url('${PNG}')"></div>`,
      updates: [{ nodeIds: ["a"], styles: { backgroundImage: `url(${PNG})`, width: 10 } }],
    };
    expect(await storeDataUrls(args, store)).toEqual({
      html: `<img src="/api/assets/assets/f/1.png"><div style="background-image: url('/api/assets/assets/f/1.png')"></div>`,
      updates: [{ nodeIds: ["a"], styles: { backgroundImage: "url(/api/assets/assets/f/1.png)", width: 10 } }],
    });
    expect(stored).toEqual([PNG]);
  });

  it("go to R2 before a page tool reaches Convex", async () => {
    const puts: string[] = [];
    const bucket = {
      put: async (key: string) => {
        puts.push(key);
        return null as unknown as R2Object;
      },
    };
    const sent: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true, result: { header: null, touched: [] } });
    });
    const host = pagedHost(
      { CONVEX_SITE_URL: "https://convex.test", INTERNAL_API_SECRET: "s", FILES: bucket },
      "file1",
    );
    await host.page("p1").mcp({
      tool: "write_html",
      args: { html: `<img src="${PNG}">` },
      file: { id: "file1", name: "F" },
      focus: null,
      origin: "https://app.test",
      agent: { keyId: "k1", name: "Agent" },
    });
    expect(puts).toEqual([expect.stringMatching(/^assets\/file1\/[a-f0-9]{24}\.png$/)]);
    const body = sent[0] as { fileId: string; op: string; args: { pageId: string; call: { args: { html: string } } } };
    expect(body).toMatchObject({ fileId: "file1", op: "pageMcp", args: { pageId: "p1" } });
    expect(body.args.call.args.html).toBe(`<img src="/api/assets/${puts[0]}">`);
  });
});

describe("doc operations", () => {
  it("turn Convex's tool refusals into ToolErrors and anything else into errors", async () => {
    const env = { CONVEX_SITE_URL: "https://convex.test/", INTERNAL_API_SECRET: "s" };
    const fetch = vi.spyOn(globalThis, "fetch");
    fetch.mockResolvedValueOnce(Response.json({ ok: false, code: "tool", error: "Node not found: x" }));
    await expect(docOp(env, "f", "takeForMove", {})).rejects.toBeInstanceOf(ToolError);
    fetch.mockResolvedValueOnce(Response.json({ ok: false, code: "internal", error: "boom" }));
    await expect(docOp(env, "f", "outline", {})).rejects.toThrow("boom");
    fetch.mockResolvedValueOnce(new Response("no", { status: 401 }));
    await expect(docOp(env, "f", "outline", {})).rejects.toThrow(/401/);
    expect(fetch.mock.calls[0]?.[0]).toBe("https://convex.test/docs/op");
    const headers = fetch.mock.calls[0]?.[1]?.headers as Record<string, string> | undefined;
    expect(headers?.Authorization).toBe("Bearer s");
  });

  it("hand back node pages and pending moves as maps", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ ok: true, result: { n1: "p1" } }))
      .mockResolvedValueOnce(Response.json({ ok: true, result: [{ nodeId: "n1", from: "p1", to: "p2" }] }));
    const host = pagedHost({ CONVEX_SITE_URL: "https://convex.test", INTERNAL_API_SECRET: "s" }, "f");
    expect(await host.shell.locate(["n1"])).toEqual(new Map([["n1", "p1"]]));
    expect(await host.shell.pendingMoves(["n1"])).toEqual(new Map([["n1", { from: "p1", to: "p2" }]]));
  });
});
