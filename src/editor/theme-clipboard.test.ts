import { CanvasDoc } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { applyTheme, guessTokenType, parseTheme, themeClipboard } from "./theme-clipboard";

describe("copy and paste theme", () => {
  it("round-trips tokens exactly through the clipboard", () => {
    const from = new CanvasDoc();
    from.createTokens([
      { name: "color-accent", type: "color", light: "#296FF0", dark: "#2F74F2", description: "Brand" },
      { name: "space-lg", type: "spacing", light: "24px" },
    ]);
    const copied = themeClipboard(from.tokens());
    expect(copied.text).toContain("--color-accent: #296FF0;");
    expect(copied.text).toContain('[data-theme="dark"] {\n  --color-accent: #2F74F2;');
    const to = new CanvasDoc();
    to.createTokens([{ name: "space-lg", type: "spacing", light: "8px" }]);
    expect(applyTheme(to, parseTheme(copied))).toEqual({ created: 1, updated: 1 });
    expect(to.token("color-accent")).toMatchObject({ type: "color", dark: "#2F74F2", description: "Brand" });
    expect(to.token("space-lg")).toMatchObject({ type: "spacing", light: "24px" });
  });

  it("reads plain CSS variables, with dark values, guessing types", () => {
    const tokens = parseTheme({
      html: "",
      text: ":root { --color-bg: #fff; --radius-md: 12px; --font-weight-bold: 700; --gutter: 16px }\n.dark { --color-bg: #000 }",
    });
    expect(tokens).toEqual([
      { name: "color-bg", type: "color", light: "#fff", dark: "#000" },
      { name: "radius-md", type: "radius", light: "12px", dark: "12px" },
      { name: "font-weight-bold", type: "fontWeight", light: "700", dark: "700" },
      { name: "gutter", type: "spacing", light: "16px", dark: "16px" },
    ]);
    expect(guessTokenType("brand", "oklch(0.7 0.1 250)")).toBe("color");
  });
});
