import { describe, expect, it } from "vitest";
import { isSilent, SEEN_WRITE_MS, SILENT_MS, shouldStamp } from "./liveness";

describe("telling a gone browser from a quiet one", () => {
  it("counts a socket gone after SILENT_MS without a word", () => {
    const now = 1_000_000;
    expect(isSilent(now - SILENT_MS + 1, now)).toBe(false);
    expect(isSilent(now - SILENT_MS, now)).toBe(true);
    // A socket from before sockets were stamped isn't judged.
    expect(isSilent(undefined, now)).toBe(false);
  });

  it("stamps a socket at most every SEEN_WRITE_MS, and always the first time", () => {
    const now = 1_000_000;
    expect(shouldStamp(undefined, now)).toBe(true);
    expect(shouldStamp(now - SEEN_WRITE_MS + 1, now)).toBe(false);
    expect(shouldStamp(now - SEEN_WRITE_MS, now)).toBe(true);
    // Browsers ping every 30 s, once a minute when throttled: well inside the window.
    expect(SILENT_MS).toBeGreaterThan(2 * 60_000);
  });
});
