import { describe, expect, it } from "vitest";
import { newTextStyles, typeOf } from "./text-memory";

describe("the last text type", () => {
  it("keeps a text layer's family, weight and size, and leaves tokens and the rest out", () => {
    expect(
      typeOf({ fontFamily: "Space Grotesk", fontWeight: "700", fontSize: "56px", color: "#000", lineHeight: "1.1" }),
    ).toEqual({ fontFamily: "Space Grotesk", fontWeight: "700", fontSize: "56px" });
    expect(typeOf({ fontFamily: "var(--font-display)", fontSize: 24 })).toEqual({ fontSize: "24px" });
  });

  it("starts new text in it, over the defaults", () => {
    expect(newTextStyles({})).toMatchObject({ fontFamily: "Inter", fontSize: 16, fontWeight: 400 });
    expect(newTextStyles({ fontFamily: "Space Grotesk", fontSize: "56px" })).toMatchObject({
      fontFamily: "Space Grotesk",
      fontSize: "56px",
      fontWeight: 400,
      color: "#000000",
    });
  });
});
