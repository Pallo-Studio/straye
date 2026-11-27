import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

describe("canvas font loading", () => {
  it("requests the same common font weights and italics before and after the catalogue loads", async () => {
    vi.resetModules();
    const links: { href: string }[] = [];
    vi.stubGlobal("document", {
      createElement: () => ({ dataset: {} }),
      head: { appendChild: (link: { href: string }) => links.push(link) },
    });
    const { ensureFonts, loadCatalog, googleFontUrl, findFont } = await import("./fonts");
    const catalogRows = (await import("./font-catalog.json")).default;
    const common = catalogRows.map(([name]) => name as string).filter((name) => findFont(name));
    expect(common).toEqual(expect.arrayContaining(["Inter", "Geist", "Geist Mono"]));
    ensureFonts(common);
    const earlyUrls = links.map((link) => link.href);
    await loadCatalog();
    expect(earlyUrls).toEqual(common.map((name) => googleFontUrl(name)));
  });

  it("requests common fonts immediately without waiting for the catalogue", async () => {
    vi.resetModules();
    const links: { href: string }[] = [];
    vi.stubGlobal("document", {
      createElement: () => ({ dataset: {} }),
      head: { appendChild: (link: { href: string }) => links.push(link) },
    });
    const { ensureFonts } = await import("./fonts");
    ensureFonts(["Inter", "Geist"]);
    expect(links).toHaveLength(2);
    expect(links[0]?.href).toContain("Inter:ital,wght@0,100..900;1,100..900");
    ensureFonts(["Inter"]);
    expect(links).toHaveLength(2);
  });

  it("skips system and team fonts and loads unfamiliar families with catalogue weights", async () => {
    vi.resetModules();
    const links: { href: string }[] = [];
    vi.stubGlobal("document", {
      createElement: () => ({ dataset: {} }),
      head: { appendChild: (link: { href: string }) => links.push(link) },
    });
    const { ensureFonts, loadCatalog, setTeamFonts } = await import("./fonts");
    setTeamFonts([{ id: "brand", family: "Brand", weight: 400, style: "normal", url: "/brand.woff2" }]);
    ensureFonts(["Arial", "Brand", "Lora"]);
    expect(links).toHaveLength(0);
    await loadCatalog();
    expect(links).toHaveLength(1);
    expect(links[0]?.href).toContain("Lora");
    expect(links[0]?.href).toContain("400..700");
  });
});
