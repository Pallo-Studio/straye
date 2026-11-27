import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { envForTests, setup, team } from "./test.setup";

beforeEach(() => {
  for (const [name, value] of Object.entries(envForTests)) vi.stubEnv(name, value);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("last seen", () => {
  it("follows the app's heartbeat, writing at most once a minute, viewers included", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000_000);
    const t = setup();
    const { users } = await team(t, { "tamsin@straye.dev": "admin", "maya@fieldnote.app": "viewer" });
    const maya = users["maya@fieldnote.app"].as;
    const seenAt = async () =>
      (await users["tamsin@straye.dev"].as.query(api.members.list, {})).find((m) => !m.isMe)?.lastSeenAt;

    await maya.mutation(api.members.seen, {});
    expect(await seenAt()).toBe(1_000_000_000);
    vi.advanceTimersByTime(30_000);
    await maya.mutation(api.members.seen, {});
    expect(await seenAt()).toBe(1_000_000_000);
    vi.advanceTimersByTime(40_000);
    await maya.mutation(api.members.seen, {});
    expect(await seenAt()).toBe(1_000_070_000);
  });
});
