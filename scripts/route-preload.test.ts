import { describe, expect, it } from "vitest";
import { holdsLazyRuntime } from "./route-preload";

describe("route preload", () => {
  it("never preloads a chunk holding the Rive runtime, wherever bun installed it", () => {
    expect(
      holdsLazyRuntime({
        moduleIds: ["/app/node_modules/.bun/@rive-app+canvas@2.54.0/node_modules/@rive-app/canvas/rive.js"],
      }),
    ).toBe(true);
    expect(holdsLazyRuntime({ moduleIds: ["/app/node_modules/@rive-app/canvas/rive.js"] })).toBe(true);
    expect(
      holdsLazyRuntime({ moduleIds: ["/app/src/editor/embeds/rive-player.ts", "/app/src/lib/rive-scene.ts"] }),
    ).toBe(false);
    expect(holdsLazyRuntime({})).toBe(false);
  });
});
