import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { renderImages, renderPdf, screenshot } from "../mcp/browser";
import { ToolError } from "../mcp/results";
import {
  type CloudflareCall,
  cloudflareRenderer,
  cloudflareUrl,
  DONE_ID,
  pageProgram,
  readMark,
  sendCloudflare,
} from "./cloudflare";
import { expression, NO_RENDERER, nameShim, rendererConfig } from "./page";

// The renderer behind screenshots, exports and server-drawn thumbnails: which backend the env picks, and the
// requests the Cloudflare Browser Rendering REST backend makes (with fetch mocked; there is no account to call).

const CONFIG = { accountId: "acc 1", token: "tok", apiBase: "https://api.cloudflare.com/client/v4" };

describe("choosing a renderer", () => {
  it("takes a self-hosted Chromium first, then Cloudflare, else none", () => {
    expect(
      rendererConfig({ CHROMIUM_URL: "http://chromium:9222/", CF_ACCOUNT_ID: "a", CF_BROWSER_RENDERING_TOKEN: "t" }),
    ).toEqual({ kind: "chromium", url: "http://chromium:9222" });
    expect(rendererConfig({ CF_ACCOUNT_ID: " a ", CF_BROWSER_RENDERING_TOKEN: "t" })).toEqual({
      kind: "cloudflare",
      accountId: "a",
      token: "t",
      apiBase: "https://api.cloudflare.com/client/v4",
    });
    // Half a Cloudflare setup is no renderer.
    expect(rendererConfig({ CF_ACCOUNT_ID: "a" })).toBeNull();
    expect(rendererConfig({})).toBeNull();
  });

  it("says what to set up when there is none", async () => {
    const failed = await screenshot({ renderer: null }, "<html></html>", "n1", 1).catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(ToolError);
    expect((failed as Error).message).toBe(NO_RENDERER);
  });
});

describe("the Cloudflare REST backend", () => {
  it("posts JSON to the account's browser-rendering endpoint with the token, and hands back the bytes", async () => {
    const fetcher = vi.fn(
      async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "image/png" } }),
    ) as unknown as typeof fetch;
    const call: CloudflareCall = { action: "screenshot", body: { html: "<p>hi</p>" } };
    const answer = await sendCloudflare(CONFIG, call, fetcher);
    expect(answer).toEqual({ ok: true, bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" });
    const [url, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.cloudflare.com/client/v4/accounts/acc%201/browser-rendering/screenshot");
    expect(cloudflareUrl(CONFIG, "pdf")).toMatch(/\/browser-rendering\/pdf$/);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ Authorization: "Bearer tok", "Content-Type": "application/json" });
    expect(JSON.parse(String(init.body))).toEqual({ html: "<p>hi</p>" });
  });

  it("marks rate limits and server errors transient, with Retry-After, and anything else final", async () => {
    const limited = await sendCloudflare(CONFIG, { action: "pdf", body: {} }, (async () =>
      Response.json(
        { success: false, errors: [{ code: 2001, message: "Rate limit exceeded" }] },
        { status: 429, headers: { "Retry-After": "3" } },
      )) as unknown as typeof fetch);
    expect(limited).toEqual({
      ok: false,
      status: 429,
      error: "Browser Rendering answered 429: Rate limit exceeded",
      transient: true,
      retryAfterMs: 3000,
    });
    const down = await sendCloudflare(
      CONFIG,
      { action: "pdf", body: {} },
      (async () => new Response("bad gateway", { status: 502 })) as unknown as typeof fetch,
    );
    expect(down).toMatchObject({ ok: false, transient: true });
    const refused = await sendCloudflare(CONFIG, { action: "pdf", body: {} }, (async () =>
      Response.json(
        { success: false, errors: [{ message: "Invalid html" }] },
        { status: 400 },
      )) as unknown as typeof fetch);
    expect(refused).toMatchObject({
      ok: false,
      status: 400,
      transient: false,
      error: expect.stringMatching(/Invalid html/),
    });
    const offline = await sendCloudflare(CONFIG, { action: "pdf", body: {} }, (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch);
    expect(offline).toMatchObject({ ok: false, transient: true });
  });

  it("sends the page's HTML, viewport and replayed scripts with each call, and reads values back from content", async () => {
    const calls: CloudflareCall[] = [];
    const renderer = cloudflareRenderer(async (call) => {
      calls.push(call);
      if (call.action === "content") {
        const mark = `<div id="${DONE_ID}" style="display: none;" data-out="${encodeURIComponent(JSON.stringify({ width: 10 }))}"></div>`;
        return {
          ok: true,
          bytes: new TextEncoder().encode(
            JSON.stringify({ success: true, result: `<html><body>${mark}</body></html>` }),
          ),
          contentType: "application/json",
        };
      }
      return { ok: true, bytes: new Uint8Array([9]), contentType: "image/jpeg" };
    });
    expect(renderer).toMatchObject({ kind: "cloudflare", live: false });
    const page = await renderer.newPage();
    await page.setViewport({ width: 800, height: 600, deviceScaleFactor: 2 });
    await page.setContent("<html><body><div data-node-id='n1'></div></body></html>");
    await page.run((color: string) => {
      document.body.style.background = color;
    }, "red");
    const read = await page.evaluate<{ width: number }>(() => ({ width: 10 }));
    expect(read).toEqual({ width: 10 });
    const bytes = await page.screenshot({ type: "jpeg", quality: 92, clip: { x: 1, y: 2, width: 3, height: 4 } });
    expect(bytes).toEqual(new Uint8Array([9]));
    await page.pdf({ preferCSSPageSize: true, printBackground: true, timeout: 12_000 });

    const [content, shot, pdf] = calls;
    expect(content?.action).toBe("content");
    expect(shot).toMatchObject({
      action: "screenshot",
      body: {
        html: "<html><body><div data-node-id='n1'></div></body></html>",
        viewport: { width: 800, height: 600, deviceScaleFactor: 2 },
        gotoOptions: { waitUntil: "networkidle0", timeout: 30_000 },
        waitForSelector: { selector: `#${DONE_ID}`, timeout: 30_000 },
        screenshotOptions: {
          type: "jpeg",
          quality: 92,
          clip: { x: 1, y: 2, width: 3, height: 4 },
          captureBeyondViewport: true,
        },
      },
    });
    // The page's scripts go with every call, in order; a read goes only with its own.
    const script = (call: CloudflareCall | undefined) =>
      ((call as CloudflareCall).body.addScriptTag as { content: string }[])[0]?.content ?? "";
    expect(script(shot)).toContain("document.body.style.background = color");
    expect(script(shot)).toContain('("red")');
    expect(script(content)).toContain("data-out");
    expect(script(shot)).not.toContain("data-out");
    expect(pdf).toMatchObject({
      action: "pdf",
      body: { pdfOptions: { preferCSSPageSize: true, printBackground: true, timeout: 12_000 } },
    });
    // PNG takes no quality: the API refuses it with a 400.
    await page.screenshot({ type: "png", quality: 80 });
    const last = calls.at(-1) as CloudflareCall;
    expect((last.body.screenshotOptions as Record<string, unknown>).quality).toBeUndefined();
  });

  it("reads a page's answer, or its error, from the done mark", () => {
    expect(readMark(`<div id="${DONE_ID}" data-out="${encodeURIComponent('{"a":1}')}"></div>`)).toEqual({ a: 1 });
    expect(() => readMark(`<div id="${DONE_ID}" data-error="${encodeURIComponent("boom")}"></div>`)).toThrow("boom");
    expect(() => readMark("<html></html>")).toThrow(/never finished/);
    expect(pageProgram([], "1")).toContain("document.fonts.ready");
  });

  it("replays the Rive embed draw in the screenshot call, after the runtime it needs", async () => {
    const origin = "https://cf-embeds.example.test";
    vi.stubEnv("SITE_URL", origin);
    const runtime = readFileSync(new URL("../../../../node_modules/@rive-app/canvas/rive.js", import.meta.url), "utf8");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(runtime)),
    );
    try {
      const calls: CloudflareCall[] = [];
      const placed = { rect: { x: 0, y: 0, width: 100, height: 100 }, imagesPending: false };
      const renderer = cloudflareRenderer(async (call) => {
        calls.push(call);
        if (call.action === "content") {
          const mark = `<div id="${DONE_ID}" data-out="${encodeURIComponent(JSON.stringify(placed))}"></div>`;
          return {
            ok: true,
            bytes: new TextEncoder().encode(JSON.stringify({ success: true, result: mark })),
            contentType: "application/json",
          };
        }
        return { ok: true, bytes: new Uint8Array([9]), contentType: "image/jpeg" };
      });
      const html = `<html><body><div data-node-id="n1"><canvas data-embed-layer data-rive='{"asset":"x.riv"}'></canvas></div></body></html>`;
      await screenshot({ renderer }, html, "n1", 1);
      const shot = calls.find((call) => call.action === "screenshot") as CloudflareCall;
      const script = (shot.body.addScriptTag as { content: string }[])[0]?.content ?? "";
      const install = script.indexOf(runtime.slice(0, 200));
      const draw = script.indexOf("canvas[data-embed-layer][data-rive]");
      expect(install).toBeGreaterThan(-1);
      expect(draw).toBeGreaterThan(install);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe("the Rive runtime in Cloudflare calls", () => {
  it("rides along once per call, however many times the embeds are drawn", async () => {
    vi.stubEnv("SITE_URL", "https://cf-embeds-once.example.test");
    const runtime = readFileSync(new URL("../../../../node_modules/@rive-app/canvas/rive.js", import.meta.url), "utf8");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(runtime)),
    );
    try {
      const calls: CloudflareCall[] = [];
      const placed = { rect: { x: 0, y: 0, width: 100, height: 100 }, imagesPending: false };
      const renderer = cloudflareRenderer(async (call) => {
        calls.push(call);
        if (call.action === "content") {
          const mark = `<div id="${DONE_ID}" data-out="${encodeURIComponent(JSON.stringify(placed))}"></div>`;
          return {
            ok: true,
            bytes: new TextEncoder().encode(JSON.stringify({ success: true, result: mark })),
            contentType: "application/json",
          };
        }
        return { ok: true, bytes: new Uint8Array([9]), contentType: "image/png" };
      });
      const html = `<html><body><div data-node-id="n1"><canvas data-embed-layer data-rive='{"asset":"x.riv"}'></canvas></div></body></html>`;
      // Two items past 2x redraw the embeds at their own density; a PDF draws them again as pictures to print.
      const items = [
        { nodeId: "n1", format: "png", scale: "3x" },
        { nodeId: "n1", format: "webp", scale: "4x" },
      ];
      await renderImages({ renderer }, [{ html, items }]);
      await renderPdf({ renderer }, html, ["n1"]);
      const acting = calls.filter((call) => call.action !== "content");
      expect(acting.map((call) => call.action)).toEqual(["screenshot", "screenshot", "pdf"]);
      const count = (script: string, part: string) => script.split(part).length - 1;
      const scripts = acting.map((call) => (call.body.addScriptTag as { content: string }[])[0]?.content ?? "");
      expect(scripts.map((script) => count(script, runtime.slice(0, 200)))).toEqual([1, 1, 1]);
      // The draws themselves are all still there, after the runtime.
      expect(scripts.map((script) => count(script, "canvas[data-embed-layer][data-rive]"))).toEqual([2, 3, 2]);
      for (const script of scripts)
        expect(script.indexOf(runtime.slice(0, 200))).toBeLessThan(script.indexOf("canvas[data-embed-layer]"));
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe("page scripts from bundled code", () => {
  it("give the page a no-op keep-names helper under whatever name the bundler gave it", () => {
    // As a minifying bundler with keepNames writes a function: its inner functions wrapped in a renamed helper.
    const source = 'function(e){let t=c(n=>n*2,"double"),r=c(function(){return 1},"one");return c(this,"x"),t(e)+r()}';
    const shim = nameShim(source);
    expect(shim).toContain('"c"');
    expect(shim).toContain('"__name"');
    // eslint-disable-next-line no-new-func
    const run = new Function(`${shim} return (${source})(4);`);
    expect(run()).toBe(9);
    expect(expression((a: number) => a + 1, [1])).toMatch(/^\(\(\) => \{ for \(const name of .*\(1\); \}\)\(\)$/s);
  });
});
