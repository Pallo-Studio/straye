import { describe, expect, it } from "vitest";
import { cleanSize, exportFileName, exportScale } from "./export-sizes";

describe("export sizes", () => {
  it("turn export sizes into scales", () => {
    expect(exportScale("2x", 400, 300)).toBe(2);
    expect(exportScale("512w", 1024, 300)).toBe(0.5);
    expect(exportScale("600h", 400, 300)).toBe(2);
    // p is the shortest side: 720p of a 1920 by 1080 frame is two thirds.
    expect(exportScale("720p", 1920, 1080)).toBeCloseTo(2 / 3);
    expect(exportScale("nonsense", 10, 10)).toBe(1);
  });

  it("tidy typed sizes", () => {
    expect(cleanSize("2")).toBe("2x");
    expect(cleanSize("512 W")).toBe("512w");
    expect(cleanSize("0")).toBeNull();
    expect(cleanSize("big")).toBeNull();
  });

  it("name files with the size as a suffix, or the one set", () => {
    expect(exportFileName("Hero", { scale: "2x", format: "png" })).toBe("Hero@2x.png");
    expect(exportFileName("Hero", { scale: "1x", format: "jpg" })).toBe("Hero.jpg");
    expect(exportFileName("Hero", { scale: "720p", format: "webp" })).toBe("Hero@720p.webp");
    expect(exportFileName("Hero", { scale: "2x", format: "png", suffix: "-retina" })).toBe("Hero-retina.png");
    expect(exportFileName("Hero", { scale: "2x", format: "png", suffix: "" })).toBe("Hero.png");
    expect(exportFileName("A/B", { scale: "2x", format: "svg" })).toBe("A B.svg");
  });
});
