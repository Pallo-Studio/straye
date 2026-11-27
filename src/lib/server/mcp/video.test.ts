import { describe, expect, it } from "vitest";
import { budgetCheck, RECORD_BUDGET_MS, videoFrameSize } from "./video";

describe("MCP video export", () => {
  it("sizes frames like image exports, held to 3840 and even", () => {
    expect(videoFrameSize("1x", { width: 1440, height: 900 })).toEqual({ width: 1440, height: 900, ratio: 1 });
    expect(videoFrameSize("0.5x", { width: 1440, height: 900 })).toEqual({ width: 720, height: 450, ratio: 0.5 });
    expect(videoFrameSize("720p", { width: 1440, height: 900 })).toMatchObject({ width: 1152, height: 720 });
    expect(videoFrameSize("4x", { width: 1440, height: 900 })).toMatchObject({ width: 3840, height: 2400 });
    expect(videoFrameSize("1x", { width: 301, height: 201 })).toMatchObject({ width: 302, height: 202 });
  });

  it("refuses a clip that would run past the budget, with the numbers", () => {
    expect(budgetCheck(150, 100)).toBeNull();
    const refusal = budgetCheck(9000, 120);
    expect(refusal).toContain("about 1080 s");
    expect(refusal).toContain("9000 frames at 120 ms each");
    expect(refusal).toContain(`${RECORD_BUDGET_MS / 1000} s`);
  });
});
