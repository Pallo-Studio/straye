import { describe, expect, it } from "vitest";
import { ToolError } from "./mcp/results";
import { type DocOp, pagedHost, storeDataUrls } from "./paged-host";

// The MCP server's host for a file's docs in Convex: data: URL images are stored with the file first, and every
// operation is one docOps op, run in the tool call's own action.

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const ASSET = "https://example.convex.site/assets/assets/file1/0123456789abcdef01234567.png";

describe("data: URL images", () => {
  it("are swapped for their stored URL wherever they are in a call's arguments, each stored once", async () => {
    const stored: string[] = [];
    const store = async (dataUrl: string) => {
      stored.push(dataUrl);
      return ASSET;
    };
    const args = {
      html: `<img src="${PNG}"><div style="background-image: url('${PNG}')"></div>`,
      updates: [{ nodeIds: ["a"], styles: { backgroundImage: `url(${PNG})`, width: 10 } }],
    };
    expect(await storeDataUrls(args, store)).toEqual({
      html: `<img src="${ASSET}"><div style="background-image: url('${ASSET}')"></div>`,
      updates: [{ nodeIds: ["a"], styles: { backgroundImage: `url(${ASSET})`, width: 10 } }],
    });
    expect(stored).toEqual([PNG]);
  });

  it("are stored as the agent before a page tool reaches the docs", async () => {
    const stores: [string, string][] = [];
    const sent: { fileId: string; op: string; args: Record<string, unknown> }[] = [];
    const docOp: DocOp = async <T>(fileId: string, op: string, args: Record<string, unknown>) => {
      sent.push({ fileId, op, args });
      return { header: null, touched: [] } as T;
    };
    const host = pagedHost(docOp, "file1", undefined, async (fileId, keyId) => {
      stores.push([fileId, keyId]);
      return ASSET;
    });
    await host.page("p1").mcp({
      tool: "write_html",
      args: { html: `<img src="${PNG}">` },
      file: { id: "file1", name: "F" },
      focus: null,
      origin: "https://app.test",
      agent: { keyId: "k1", name: "Agent" },
    });
    expect(stores).toEqual([["file1", "k1"]]);
    expect(sent[0]).toMatchObject({ fileId: "file1", op: "pageMcp", args: { pageId: "p1" } });
    expect(((sent[0] as (typeof sent)[number]).args.call as { args: { html: string } }).args.html).toBe(
      `<img src="${ASSET}">`,
    );
  });
});

describe("doc operations", () => {
  it("pass refusals through as ToolErrors", async () => {
    const host = pagedHost(async () => {
      throw new ToolError("Node not found: x");
    }, "f");
    await expect(host.page("p").takeForMove("x")).rejects.toBeInstanceOf(ToolError);
  });

  it("hand back node pages and pending moves as maps", async () => {
    const answers: unknown[] = [{ n1: "p1" }, [{ nodeId: "n1", from: "p1", to: "p2" }]];
    const host = pagedHost(async <T>() => answers.shift() as T, "f");
    expect(await host.shell.locate(["n1"])).toEqual(new Map([["n1", "p1"]]));
    expect(await host.shell.pendingMoves(["n1"])).toEqual(new Map([["n1", { from: "p1", to: "p2" }]]));
  });
});
