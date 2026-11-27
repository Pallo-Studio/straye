import { describe, expect, it } from "vitest";
import { inRequestOrder } from "./handler";

describe("export", () => {
  it("returns files in the order they were asked for, though PDFs and SVGs are made before pictures", () => {
    const png = { format: "png" };
    const pdf = { format: "pdf" };
    const jpg = { format: "jpg" };
    const failed = { format: "webp" };
    // Made in the handler's order: the PDF first, then the pictures.
    const made = new Map([
      [pdf, "A.pdf"],
      [png, "A.png"],
      [jpg, "A.jpg"],
    ]);
    expect(inRequestOrder([png, pdf, failed, jpg], made)).toEqual(["A.png", "A.pdf", "A.jpg"]);
  });
});
