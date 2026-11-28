import { describe, expect, it } from "vitest";
import { mayLoad, privateAddress, trustedHosts } from "./network";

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
});
