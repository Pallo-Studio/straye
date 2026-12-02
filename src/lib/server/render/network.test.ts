import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { mayLoad, onTrustedHost, privateAddress, publicFetch, trustedHosts } from "./network";

const resolveTo = (addresses: string[]) => async () => addresses;

describe("what a render page may load", () => {
  const trusted = trustedHosts(["http://127.0.0.1:3213", "https://assets.straye.dev"]);

  it("allows the deployment's own origins even inside its network, fonts, and data and blob URLs", async () => {
    expect(await mayLoad("http://127.0.0.1:3213/assets/assets/f/a.png", trusted, resolveTo([]))).toBe(true);
    expect(await mayLoad("https://assets.straye.dev/x.png", trusted, resolveTo(["10.0.0.5"]))).toBe(true);
    expect(await mayLoad("https://fonts.gstatic.com/s/inter.woff2", trusted, resolveTo([]))).toBe(true);
    expect(await mayLoad("data:image/png;base64,AAAA", trusted)).toBe(true);
    expect(await mayLoad("blob:http://render.localhost/1", trusted)).toBe(true);
  });

  it("trusts an origin given with a path only under that path", async () => {
    // The app (SITE_URL) is trusted for the Rive runtime it serves, and for nothing else it answers.
    const runtime = trustedHosts(["http://app.internal:3000/vendor/rive/2.54.0"]);
    const inside = resolveTo(["10.0.0.7"]);
    expect(await mayLoad("http://app.internal:3000/vendor/rive/2.54.0/rive.wasm", runtime, inside)).toBe(true);
    expect(onTrustedHost("http://app.internal:3000/vendor/rive/2.54.0/rive.wasm", runtime)).toBe(true);
    for (const url of [
      "http://app.internal:3000/api/auth/session",
      "http://app.internal:3000/vendor/rive/2.54.0.evil/x",
      "http://app.internal:3000/vendor/rive/2.54.0/../../../api/auth/session",
      "http://app.internal:3000/vendor/rive/2.54.0/%2e%2e/%2e%2e/%2e%2e/api",
    ]) {
      expect(await mayLoad(url, runtime, inside), url).toBe(false);
      expect(onTrustedHost(url, runtime), url).toBe(false);
    }
  });

  it("allows public hosts and refuses anything that resolves into a private, loopback or metadata range", async () => {
    expect(await mayLoad("https://images.example.com/a.jpg", trusted, resolveTo(["93.184.216.34"]))).toBe(true);
    for (const address of ["127.0.0.1", "10.1.2.3", "172.20.0.4", "192.168.1.1", "169.254.169.254", "::1", "fd00::1"])
      expect(await mayLoad("http://evil.example/", trusted, resolveTo([address]))).toBe(false);
    // One private address among public ones is enough to refuse (DNS that answers both).
    expect(await mayLoad("http://mixed.example/", trusted, resolveTo(["93.184.216.34", "10.0.0.1"]))).toBe(false);
    expect(await mayLoad("http://127.0.0.1:9222/json", trusted)).toBe(false);
    expect(await mayLoad("http://localhost:3000/", trusted)).toBe(false);
    expect(await mayLoad("http://chromium.internal/", trusted, resolveTo(["93.184.216.34"]))).toBe(false);
    expect(await mayLoad("file:///etc/passwd", trusted)).toBe(false);
    expect(await mayLoad("http://unresolvable.example/", trusted, resolveTo([]))).toBe(false);
  });

  it("sees IPv4 addresses hidden in IPv6 forms, however a URL writes them", async () => {
    for (const host of [
      "[::ffff:7f00:1]",
      "[::ffff:a00:1]",
      "[::ffff:127.0.0.1]",
      "[::7f00:1]",
      "[64:ff9b::a00:1]",
      "[::]",
    ])
      expect(await mayLoad(`http://${host}:9222/json/version`, new Set()), host).toBe(false);
    expect(await mayLoad("http://[::ffff:5db8:d822]/", new Set())).toBe(true);
    expect(await mayLoad("http://[2606:4700::1111]/", new Set())).toBe(true);
  });

  it("knows the private ranges", () => {
    expect(privateAddress("100.64.0.1")).toBe(true);
    expect(privateAddress("::ffff:10.0.0.1")).toBe(true);
    expect(privateAddress("8.8.8.8")).toBe(false);
  });

  it("fetches agents' URLs only from addresses checked as it connects, so a name that rebinds can't reach inside", async () => {
    // mayLoad resolves a name, and fetch resolves it again: a name answering a public address first and a private
    // one next passes the check and connects inside. Here the connection itself checks the address it dials.
    let reached = 0;
    const server = createServer((_request, response) => {
      reached++;
      response.end("inside");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      await expect(publicFetch(`http://localhost:${port}/`)).rejects.toThrow();
      await expect(publicFetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
      expect(reached).toBe(0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
