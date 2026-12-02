import { describe, expect, it } from "vitest";
import { CanvasDoc } from "./doc";
import { renderDocumentHtml } from "./render";

describe("the render page's stylesheet", () => {
  it("can't be closed by a token value: a token holding </style><script> stays text", () => {
    const doc = new CanvasDoc();
    const page = doc.ensurePage();
    const board = doc.createArtboard(page, { name: "Board" });
    doc.createTokens([
      { name: "font-brand", type: "fontFamily" as never, light: "Inter</style><script>alert(1)</script>" },
    ]);
    const html = renderDocumentHtml(doc, [board]);
    expect(html).not.toContain("</style><script>");
    // Two real closing tags, the base stylesheet's and the keyframes' (render.ts); the token's stays escaped.
    expect(html.match(/<\/style>/g)).toHaveLength(2);
    expect(html).toContain("<\\/style><script>");
    expect(html.indexOf("<script")).toBeLessThan(html.indexOf("</style>"));
  });
});
