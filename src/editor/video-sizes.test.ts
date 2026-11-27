import { describe, expect, it } from "vitest";
import { formatDuration, parseDuration, VIDEO_MAX_SIDE, videoFrames, videoSize } from "./export-sizes";

describe("video sizes", () => {
  it("scales like image exports, in even pixels", () => {
    expect(videoSize("1x", 1440, 900)).toEqual({ width: 1440, height: 900, ratio: 1 });
    expect(videoSize("1080p", 1440, 900)).toEqual({ width: 1728, height: 1080, ratio: 1.2 });
    // 301 by 201 at 1x: odd sides round to even, as 4:2:0 video needs.
    expect(videoSize("1x", 301, 201)).toMatchObject({ width: 302, height: 202 });
  });

  it("holds the longest side to what encoders take", () => {
    const size = videoSize("4x", 1440, 900);
    expect(size.width).toBe(VIDEO_MAX_SIDE);
    expect(size.height).toBe(2400);
    expect(size.ratio).toBeCloseTo(VIDEO_MAX_SIDE / 1440, 9);
  });

  it("counts frames within the duration and frame rate bounds", () => {
    expect(videoFrames(5, 30)).toBe(150);
    expect(videoFrames(0, 30)).toBe(30);
    expect(videoFrames(600, 30)).toBe(9000);
    expect(videoFrames(2, 120)).toBe(120);
  });

  it("reads and writes durations as m:ss", () => {
    expect(formatDuration(5)).toBe("0:05");
    expect(formatDuration(90)).toBe("1:30");
    expect(parseDuration("0:05")).toBe(5);
    expect(parseDuration("1:30")).toBe(90);
    expect(parseDuration("12")).toBe(12);
    expect(parseDuration("2.5s")).toBe(2.5);
    expect(parseDuration("999")).toBe(300);
    expect(parseDuration("soon")).toBeNull();
    expect(parseDuration("0")).toBeNull();
  });
});
