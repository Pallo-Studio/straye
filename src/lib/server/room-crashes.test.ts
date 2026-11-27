import { describe, expect, it } from "vitest";
import { CRASH_COOLDOWN_MS, crashedOut, recordCrash } from "./room-crashes";

describe("room alarm crash guard", () => {
  it("lets a task crash once, stops it after two in a row, and forgives it after the cooldown", () => {
    const start = 1_000_000;
    const first = recordCrash(null, start);
    expect(crashedOut(first, start + 1)).toBe(false);
    const second = recordCrash(first, start + 60_000);
    expect(crashedOut(second, start + 120_000)).toBe(true);
    expect(crashedOut(second, start + 60_000 + CRASH_COOLDOWN_MS)).toBe(false);
    // A crash long after the last one starts the count again.
    expect(recordCrash(second, start + 2 * CRASH_COOLDOWN_MS)).toBe(`1:${start + 2 * CRASH_COOLDOWN_MS}`);
  });
  it("reads a missing or damaged record as no crashes", () => {
    expect(crashedOut(null, 5)).toBe(false);
    expect(crashedOut("junk", 5)).toBe(false);
    expect(recordCrash("junk", 5)).toBe("1:5");
  });
});
