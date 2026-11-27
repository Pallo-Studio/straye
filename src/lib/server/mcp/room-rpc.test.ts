import { CanvasDoc } from "@straye/doc";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { renderRoomHtml } from "./room-rpc";

// The page Browser Rendering draws screenshots and exports from.

describe("render page", () => {
  it("draws team fonts from @font-face and asks Google for catalogue families with their weights", async () => {
    const ydoc = new Y.Doc();
    const doc = new CanvasDoc(ydoc);
    const pageId = doc.ensurePage();
    const board = doc.createArtboard(pageId, { name: "Board", styles: { width: 400, height: 300 } });
    doc.writeHtml(
      '<div style="font-family: Brand Sans; font-weight: 700">Team</div><div style="font-family: Playfair Display">Serif</div>',
      { parentId: board },
    );
    const html = await renderRoomHtml(ydoc, [board], "https://canvas.test", [
      {
        family: "Brand Sans",
        weight: 700,
        style: "normal",
        url: "/api/assets/fonts/team1/aaaaaaaaaaaaaaaaaaaaaaaa.woff2",
      },
    ]);
    expect(html).toContain('@font-face{font-family:"Brand Sans";src:url("/api/assets/fonts/team1/');
    expect(html).not.toContain("family=Brand");
    // The catalogue loaded on the Worker: Playfair comes with its weight range, not just the family name.
    expect(html).toMatch(/family=Playfair\+Display:(ital,)?wght@/);
  });

  it("tries sans symbol fonts after each node's font, so a ▲ isn't drawn in the server's serif", async () => {
    const ydoc = new Y.Doc();
    const doc = new CanvasDoc(ydoc);
    const pageId = doc.ensurePage();
    doc.createTokens([{ name: "font-sans", type: "fontFamily", light: "Geist" }]);
    const board = doc.createArtboard(pageId, {
      name: "Board",
      styles: { width: 400, height: 300, fontFamily: "var(--font-sans, Inter), sans-serif" },
    });
    doc.writeHtml('<div style="font-family: Geist Mono">▲ 12.4%</div><div>▼ inherits</div>', { parentId: board });
    const html = await renderRoomHtml(ydoc, [board], "https://canvas.test");
    const symbols = '"Noto Sans Symbols 2", "Noto Sans Math"';
    expect(html).toContain(`font-family: Geist Mono, ${symbols}`.replace(/"/g, "&quot;"));
    // A var() with its own comma stays whole, and the generic family stays last.
    expect(html).toContain(`font-family: var(--font-sans, Inter), ${symbols}, sans-serif`.replace(/"/g, "&quot;"));
    // Text with no family of its own inherits the world's, which has them too.
    expect(html).toMatch(
      /#world, \.world \{[^}]*font-family: Inter, "Noto Sans Symbols 2", "Noto Sans Math", ui-sans-serif/,
    );
    expect(html).toContain("family=Noto+Sans+Symbols+2");
    expect(html).toContain("family=Noto+Sans+Math");
  });
});
