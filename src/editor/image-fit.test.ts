import { describe, expect, it } from "vitest";
import { fitWithin } from "./image-fit";

describe("fitting a placed image", () => {
  it("scales a wide image down to the frame's width, keeping its shape", () => {
    expect(fitWithin({ width: 1200, height: 800 }, { width: 654 })).toEqual({ width: 654, height: 436 });
  });

  it("fits both sides when the frame limits both", () => {
    expect(fitWithin({ width: 1200, height: 800 }, { width: 1000, height: 400 })).toEqual({ width: 600, height: 400 });
  });

  it("never scales a small image up, and ignores an empty box", () => {
    expect(fitWithin({ width: 120, height: 40 }, { width: 654, height: 900 })).toEqual({ width: 120, height: 40 });
    expect(fitWithin({ width: 120, height: 40 }, { width: 0 })).toEqual({ width: 120, height: 40 });
  });
});
