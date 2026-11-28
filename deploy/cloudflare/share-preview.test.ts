import { afterEach, describe, expect, it, vi } from "vitest";
import { type Env, handleShare } from "./share-preview";

const SHELL = `<!doctype html>
<html lang="en">
  <head>
    <title>Straye</title>
    <!-- og:tags -->
  </head>
  <body><div id="app"></div></body>
</html>`;

const env = (): Env & { asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    CONVEX_URL: "https://convex.test",
    ASSETS: {
      fetch: async (request: Request) => {
        asked.push(new URL(request.url).pathname);
        return new Response(SHELL, { headers: { "Content-Type": "text/html", ETag: '"shell"' } });
      },
    },
  };
};

function convexAnswers(value: unknown) {
  const calls: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return Response.json({ status: "success", value });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("share link previews", () => {
  it("writes the file's name, team and thumbnail into the shell's head", async () => {
    const calls = convexAnswers({
      name: 'Launch "deck" <v2>',
      teamName: "Fieldnote",
      thumbnailUrl: "https://assets.straye.dev/thumbnails/f1/a.webp",
    });
    const bindings = env();
    const response = await handleShare(new Request("https://app.straye.dev/f/abc123XYZ"), bindings);
    const html = await response.text();
    expect(bindings.asked).toEqual(["/"]);
    expect(calls).toEqual([
      {
        url: "https://convex.test/api/query",
        body: { path: "sharing:preview", args: { slug: "abc123XYZ" }, format: "json" },
      },
    ]);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=60");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(response.headers.get("ETag")).toBeNull();
    expect(html).toContain("<title>Launch &quot;deck&quot; &lt;v2&gt; | Straye</title>");
    expect(html).toContain('<meta property="og:title" content="Launch &quot;deck&quot; &lt;v2&gt;" />');
    expect(html).toContain(
      '<meta property="og:description" content="Launch &quot;deck&quot; &lt;v2&gt;, a file from Fieldnote on Straye." />',
    );
    expect(html).toContain('<meta property="og:url" content="https://app.straye.dev/f/abc123XYZ" />');
    expect(html).toContain('<meta property="og:image" content="https://assets.straye.dev/thumbnails/f1/a.webp" />');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(html).toContain('<div id="app"></div>');
    expect(html).not.toContain("<!-- og:tags -->");
  });

  it("serves the plain shell for a file that isn't shared by link", async () => {
    convexAnswers(null);
    const response = await handleShare(new Request("https://app.straye.dev/f/private1"), env());
    expect(await response.text()).toBe(SHELL);
    expect(response.headers.get("Cache-Control")).toBe("no-cache");
  });

  it("serves the plain shell when Convex doesn't answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    const response = await handleShare(new Request("https://app.straye.dev/f/abc123XYZ"), env());
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(SHELL);
  });

  it("never asks Convex for a path that isn't a share link", async () => {
    const calls = convexAnswers({ name: "x", teamName: "y", thumbnailUrl: null });
    const response = await handleShare(new Request("https://app.straye.dev/f/a/b"), env());
    expect(await response.text()).toBe(SHELL);
    expect(calls).toEqual([]);
  });
});
