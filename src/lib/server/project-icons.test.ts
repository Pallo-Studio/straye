import { describe, expect, it, vi } from "vitest";
import { declaredIcons, discoverProjectIcon, handleProjectIcon, publicAddress } from "./project-icons";

const rendifyIcon =
  "https://cdn.prod.website-files.com/68375db910b9a797ab8ff5c3/6845f612d0535f5827e8134d_Rendify%20-%20Favicon.svg";
const html = (body: string) => new Response(body, { headers: { "Content-Type": "text/html" } });
function network(page: (url: string) => Response, address = "104.21.21.10") {
  return vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "cloudflare-dns.com")
      return Response.json({
        Status: 0,
        Answer: url.searchParams.get("type") === "A" ? [{ type: 1, data: address }] : [],
      });
    return page(url.href);
  });
}

describe("declared project icons", () => {
  it("reads Rendify's actual Webflow shortcut icon instead of Google's globe", () => {
    expect(
      declaredIcons(`<link href="${rendifyIcon}" rel="shortcut icon" type="image/svg+xml">`, "https://www.rendify.co/"),
    ).toEqual([rendifyIcon]);
  });
  it("resolves base paths and HTML entities, preferring ordinary icons over touch icons", () => {
    const source =
      '<base href="/brand/"><link rel="apple-touch-icon" href="touch.png"><link HREF="icon.svg?a=1&amp;b=2" REL="ICON">';
    expect(declaredIcons(source, "https://acme.com/about")).toEqual([
      "https://acme.com/brand/icon.svg?a=1&b=2",
      "https://acme.com/brand/touch.png",
    ]);
  });
  it("ignores comments, scripts, dangerous protocols and private names", () => {
    const source =
      '<!-- <link rel="icon" href="fake.svg"> --><script>const x = \'<link rel="icon" href="fake.svg">\'</script><link rel="icon" href="javascript:alert(1)"><link rel="icon" href="https://127.0.0.1/icon"><link rel="icon" href="/real.svg">';
    expect(declaredIcons(source, "https://acme.com")).toEqual(["https://acme.com/real.svg"]);
  });
});

describe("icon discovery requests", () => {
  it("allows the browser to try later declared icons when the first image fails", async () => {
    const fetcher = network(() => html('<link rel="icon" href="/broken.svg"><link rel="icon" href="/valid.png">'));
    expect(await discoverProjectIcon("acme.com", fetcher, 1)).toBe("https://acme.com/valid.png");
    const result = await handleProjectIcon(
      new Request("https://studio.test/api/project-icon?domain=acme.com&candidate=1"),
      { fetcher },
    );
    expect(result.headers.get("Location")).toContain("/valid.png");
    expect(publicAddress("2001::1")).toBe(false);
    expect(publicAddress("2001:0000::1")).toBe(false);
  });
  it("follows a homepage redirect and discovers the CDN icon with no user credentials", async () => {
    const fetcher = network((url) =>
      url === "https://rendify.co/"
        ? new Response(null, { status: 301, headers: { Location: "https://www.rendify.co/" } })
        : html(`<head><link rel="shortcut icon" href="${rendifyIcon}"></head>`),
    );
    expect(await discoverProjectIcon("rendify.co", fetcher)).toBe(rendifyIcon);
    expect(fetcher).toHaveBeenCalledWith(
      "https://www.rendify.co/",
      expect.objectContaining({ redirect: "manual", credentials: "omit", signal: expect.any(AbortSignal) }),
    );
  });
  it("rejects private DNS addresses before fetching the website", async () => {
    const fetcher = network(() => {
      throw new Error("Must not fetch origin");
    }, "10.0.0.5");
    await expect(discoverProjectIcon("acme.com", fetcher)).rejects.toThrow(/Public website/);
    expect(fetcher.mock.calls.every(([url]) => String(url).startsWith("https://cloudflare-dns.com/"))).toBe(true);
  });
  it("validates every redirect and bounds redirect loops", async () => {
    const privateRedirect = network(
      () => new Response(null, { status: 302, headers: { Location: "https://127.0.0.1/" } }),
    );
    await expect(discoverProjectIcon("acme.com", privateRedirect)).rejects.toThrow();
    expect(privateRedirect.mock.calls.filter(([url]) => !String(url).includes("cloudflare-dns.com"))).toHaveLength(1);
    const loop = network(() => new Response(null, { status: 302, headers: { Location: "/" } }));
    expect(await discoverProjectIcon("acme.com", loop)).toBeNull();
    expect(loop.mock.calls.filter(([url]) => !String(url).includes("cloudflare-dns.com"))).toHaveLength(5);
  });
  it("bounds HTML while allowing a large body after a small head", async () => {
    const largeHead = network(() => html(" ".repeat(128 * 1024 + 1)));
    await expect(discoverProjectIcon("acme.com", largeHead)).rejects.toThrow(/too large/);
    const largeBody = network(() => html(`<head><link rel="icon" href="/icon.svg"></head>${" ".repeat(200_000)}`));
    expect(await discoverProjectIcon("acme.com", largeBody)).toBe("https://acme.com/icon.svg");
  });
  it("fails cleanly for absent declarations and failed requests", async () => {
    expect(
      await discoverProjectIcon(
        "acme.com",
        network(() => html("<head></head>")),
      ),
    ).toBeNull();
    const response = await handleProjectIcon(new Request("https://studio.test/api/project-icon?domain=acme.com"), {
      fetcher: vi.fn().mockRejectedValue(new DOMException("Timed out", "TimeoutError")),
    });
    expect(response.status).toBe(404);
  });
  it("caches discovery independently of refresh parameters and picks up changed declarations after expiry", async () => {
    let icon = "/first.svg";
    const fetcher = network(() => html(`<link rel="icon" href="${icon}">`));
    const entries = new Map<string, Response>();
    const cache = {
      match: async (key: string) => entries.get(key)?.clone(),
      put: async (key: string, response: Response) => {
        entries.set(key, response.clone());
      },
    } as unknown as Cache;
    const request = (revision: number) =>
      new Request(`https://studio.test/api/project-icon?domain=acme.com&refresh=${revision}`);
    const first = await handleProjectIcon(request(1), { fetcher, cache });
    expect(first.status).toBe(302);
    expect(first.headers.get("Location")).toContain("https://acme.com/first.svg");
    expect(first.headers.get("Cache-Control")).toBe("private, max-age=300");
    const calls = fetcher.mock.calls.length;
    icon = "/updated.svg";
    await handleProjectIcon(request(2), { fetcher, cache });
    expect(fetcher).toHaveBeenCalledTimes(calls);
    expect([...entries.values()][0]?.headers.get("Cache-Control")).toBe("public, max-age=300");
    entries.clear();
    const updated = await handleProjectIcon(request(3), { fetcher, cache });
    expect(updated.headers.get("Location")).toContain("/updated.svg");
  });
  it.each(["", "http://localhost", "https://169.254.169.254", "https://user:pass@acme.com"])(
    "rejects invalid domains %s without network requests",
    async (domain) => {
      const fetcher = vi.fn();
      expect(
        (
          await handleProjectIcon(
            new Request(`https://studio.test/api/project-icon?domain=${encodeURIComponent(domain)}`),
            { fetcher },
          )
        ).status,
      ).toBe(400);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
});

describe("public address guard", () => {
  it.each([
    "127.0.0.1",
    "10.1.1.1",
    "169.254.169.254",
    "192.168.1.1",
    "172.16.0.1",
    "100.64.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "fe80::1",
    "2001:db8::1",
    "2002:7f00:1::",
  ])("blocks %s", (address) => expect(publicAddress(address)).toBe(false));
  it.each(["8.8.8.8", "104.21.21.10", "2606:4700:4700::1111"])("accepts %s", (address) =>
    expect(publicAddress(address)).toBe(true),
  );
});
