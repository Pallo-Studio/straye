import { afterEach, describe, expect, it, vi } from "vitest";
import { assertPerfSeedAllowed, isLocalDeployment } from "./perfGuard";

describe("perf seeding guard", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("knows a local backend from a cloud one", () => {
    expect(isLocalDeployment("http://127.0.0.1:3210")).toBe(true);
    expect(isLocalDeployment("http://localhost:3210")).toBe(true);
    expect(isLocalDeployment("https://happy-otter-123.convex.cloud")).toBe(false);
    expect(isLocalDeployment("https://127.0.0.1.example.com")).toBe(false);
    expect(isLocalDeployment("")).toBe(false);
  });

  it("refuses unless both the deployment and the app are on localhost", () => {
    vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
    vi.stubEnv("SITE_URL", "http://localhost:5175");
    expect(() => assertPerfSeedAllowed()).not.toThrow();
    vi.stubEnv("SITE_URL", "https://app.straye.dev");
    expect(() => assertPerfSeedAllowed()).toThrow(/local deployment/);
    vi.stubEnv("SITE_URL", "http://localhost:5175");
    vi.stubEnv("CONVEX_CLOUD_URL", "https://happy-otter-123.convex.cloud");
    expect(() => assertPerfSeedAllowed()).toThrow(/local deployment/);
  });
});
