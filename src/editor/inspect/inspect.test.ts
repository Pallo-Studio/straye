import { CanvasDoc, iconSpec, normalizeVideoFill } from "@straye/doc";
import { describe, expect, it } from "vitest";
import { assetFileName, assetFormats, backgroundFit, collectAssets, formatLabel, imageUrls } from "./assets";
import { inspectMeasures } from "./measure";
import { coloursIn, cssRule, groupStyles, listedRuns, usedTokenCss } from "./styles";

const tokens = {
  "--color-accent": "#2E6BE6",
  "--spacing-4": "16px",
  "--color-ink": "var(--color-black)",
  "--color-black": "#0E121B",
};

describe("computed style grouping", () => {
  const styles = {
    display: "flex",
    flexDirection: "column",
    gap: "var(--spacing-4)",
    padding: "24px",
    width: "320px",
    boxSizing: "border-box",
    isolation: "isolate",
    fontFamily: "Inter",
    fontSize: "16px",
    lineHeight: "24px",
    color: "var(--color-ink)",
    backgroundColor: "var(--color-accent)",
    border: "1px solid #E5E5E5",
    borderRadius: "12px",
    boxShadow: "0 1px 2px rgb(14 18 27 / 0.06), 0 8px 24px -8px var(--color-accent)",
    opacity: "0.9",
  };

  it("puts each property in its group, with what dev mode shows first", () => {
    const groups = groupStyles(styles, tokens, { width: 320, height: 180, x: 40, y: 0 });
    expect(groups.layout.map((item) => item.prop)).toEqual([
      "width",
      "height",
      "display",
      "flex-direction",
      "gap",
      "padding",
    ]);
    expect(groups.typography.map((item) => item.prop)).toEqual(["font-family", "font-size", "line-height"]);
    expect(groups.effects.map((item) => item.prop)).toEqual(["border", "border-radius", "box-shadow", "opacity"]);
  });

  it("hides what only the canvas needs", () => {
    const groups = groupStyles(styles, tokens);
    const all = [...groups.layout, ...groups.typography, ...groups.effects].map((item) => item.prop);
    expect(all).not.toContain("box-sizing");
    expect(all).not.toContain("isolation");
  });

  it("resolves tokens and keeps their names", () => {
    const gap = groupStyles(styles, tokens).layout.find((item) => item.prop === "gap");
    expect(gap).toEqual({ prop: "gap", value: "16px", raw: "var(--spacing-4)", token: "spacing-4" });
  });

  it("lists colours with their tokens and where they are used", () => {
    const { colours } = groupStyles(styles, tokens);
    expect(colours).toEqual([
      { token: "color-ink", value: "#0E121B", usage: "Text", prop: "color" },
      { token: "color-accent", value: "#2E6BE6", usage: "Fill", prop: "background-color" },
      { token: null, value: "#E5E5E5", usage: "Border", prop: "border" },
      { token: "color-accent", value: "#2E6BE6", usage: "Shadow", prop: "box-shadow" },
      { token: null, value: "rgb(14 18 27 / 0.06)", usage: "Shadow", prop: "box-shadow" },
    ]);
  });

  it("lists the colours a formatted text's words set, after the layer's own", () => {
    const { colours } = groupStyles({ color: "var(--color-ink)" }, tokens, undefined, [
      { text: "Read " },
      { text: "this", styles: { color: "var(--color-accent)" } },
      { text: " now", styles: { color: "var(--color-ink)", backgroundColor: "#FFF3B0" } },
    ]);
    expect(colours).toEqual([
      { token: "color-ink", value: "#0E121B", usage: "Text", prop: "color" },
      { token: "color-accent", value: "#2E6BE6", usage: "Text", prop: "color" },
      { token: null, value: "#FFF3B0", usage: "Highlight", prop: "background-color" },
    ]);
  });

  it("finds colours in gradients", () => {
    expect(coloursIn("linear-gradient(180deg, var(--color-accent) 0%, rgba(0, 0, 0, 0.5) 100%)", tokens)).toEqual([
      { token: "color-accent", value: "#2E6BE6" },
      { token: null, value: "rgba(0, 0, 0, 0.5)" },
    ]);
  });

  it("writes a CSS rule named after the layer, with the tokens it uses", () => {
    expect(cssRule("Pricing card", { padding: "24px", gap: "var(--spacing-4)", boxSizing: "border-box" })).toBe(
      ".pricing-card {\n  padding: 24px;\n  gap: var(--spacing-4);\n}",
    );
    expect(cssRule("2 col", {})).toBe("._2-col {\n\n}");
    expect(usedTokenCss({ gap: "var(--spacing-4)", color: "var(--nope)" }, tokens)).toBe(
      ":root {\n  --spacing-4: 16px;\n}",
    );
  });

  it("puts grid tracks and a grid item's placement under layout", () => {
    const container = groupStyles(
      { display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gridAutoFlow: "row dense", gap: "24px" },
      tokens,
    );
    expect(container.layout.map((item) => item.prop)).toEqual([
      "display",
      "grid-template-columns",
      "grid-auto-flow",
      "gap",
    ]);
    const item = groupStyles({ gridColumn: "2 / span 2", gridRow: "1", justifySelf: "center" }, tokens);
    expect(item.layout.map((entry) => entry.prop)).toEqual(["grid-column", "grid-row", "justify-self"]);
    expect(item.effects).toEqual([]);
  });

  it("lists the runs a reader sees, not a paragraph break that only carries the style typing goes on with", () => {
    const listed = listedRuns([
      { text: "Say less" },
      { text: "Ship", styles: { fontStyle: "italic" } },
      { text: "\n", styles: { fontStyle: "italic" }, block: { list: "bullet" } },
      { text: " ", styles: { textDecorationLine: "underline" } },
    ]);
    expect(listed.map((run) => run.text)).toEqual(["Ship", " "]);
  });
});

describe("measurement maths", () => {
  const parent = { x: 0, y: 0, width: 1000, height: 600 };
  const card = { x: 360, y: 96, width: 280, height: 420 };
  const sibling = { x: 40, y: 96, width: 280, height: 420 };

  it("measures to the parent's edges when nothing is hovered", () => {
    const measures = inspectMeasures(card, parent, null);
    expect(measures?.parent).toBe(true);
    expect(measures?.lines.map((line) => [line.axis, line.label])).toEqual([
      ["x", 360],
      ["x", 360],
      ["y", 96],
      ["y", 84],
    ]);
  });

  it("measures across the gap to a hovered sibling", () => {
    const measures = inspectMeasures(card, parent, sibling);
    expect(measures?.parent).toBe(false);
    expect(measures?.target).toBe(sibling);
    expect(measures?.lines).toEqual([{ axis: "x", at: 306, from: 320, to: 360, label: 40 }]);
  });

  it("measures edge to edge when boxes overlap", () => {
    const overlapping = { x: 400, y: 150, width: 300, height: 100 };
    const lines = inspectMeasures(card, parent, overlapping)?.lines ?? [];
    expect(lines.map((line) => [line.axis, line.label])).toEqual([
      ["x", 40],
      ["x", 60],
      ["y", 54],
      ["y", 266],
    ]);
  });

  it("measures nothing without a parent or hover", () => {
    expect(inspectMeasures(card, null, null)).toBeNull();
  });

  it("rounds to hundredths and drops zero gaps", () => {
    const flush = { x: 0, y: 10.333, width: 100, height: 50 };
    const lines = inspectMeasures(flush, parent, null)?.lines ?? [];
    expect(lines.some((line) => line.label === 0)).toBe(false);
    expect(lines.find((line) => line.axis === "y")?.label).toBe(10.33);
  });
});

describe("assets", () => {
  function doc() {
    const canvas = new CanvasDoc();
    const pageId = canvas.createPage("Page 1");
    const page = canvas.createArtboard(pageId, { name: "Landing", styles: { width: 1440, height: 900 } });
    const hero = canvas.createNode(
      {
        type: "frame",
        name: "Hero",
        styles: {
          backgroundImage: 'url("/api/assets/assets/f/aaaaaaaaaaaaaaaaaaaaaaaa.jpg")',
          backgroundSize: "cover",
        },
        video: normalizeVideoFill({
          src: "/api/assets/assets/f/bbbbbbbbbbbbbbbbbbbbbbbb.mp4",
          poster: "https://x.test/p.webp",
        }),
      },
      { parentId: page },
    );
    canvas.createNode(
      iconSpec({ set: "lucide", name: "search", component: "Search", body: '<circle cx="11" cy="11" r="8"/>' }),
      { parentId: hero },
    );
    canvas.createNode(
      {
        type: "rectangle",
        name: "Same picture",
        styles: { backgroundImage: 'url("/api/assets/assets/f/aaaaaaaaaaaaaaaaaaaaaaaa.jpg")' },
      },
      { parentId: page },
    );
    canvas.createNode({ type: "svg", name: "Hidden", svg: "<svg></svg>", hidden: true }, { parentId: page });
    return { canvas, page, hero };
  }

  it("lists pictures once, SVGs, icons and videos, skipping hidden layers", () => {
    const { canvas, page } = doc();
    const { assets, more } = collectAssets(canvas, [page]);
    expect(assets.map((asset) => [asset.kind, asset.name])).toEqual([
      ["video", "Hero"],
      ["image", "Hero"],
      ["svg", "search"],
    ]);
    expect(more).toBe(0);
    const icon = assets.find((asset) => asset.kind === "svg");
    expect(icon?.kind === "svg" && icon.icon?.component).toBe("Search");
  });

  it("caps the list", () => {
    const { canvas, page } = doc();
    const { assets, more } = collectAssets(canvas, [page], 2);
    expect(assets).toHaveLength(2);
    expect(more).toBe(1);
  });

  it("offers formats per kind", () => {
    const { canvas, page } = doc();
    const [video, image, svg] = collectAssets(canvas, [page]).assets;
    if (!video || !image || !svg) throw new Error("assets missing");
    expect(assetFormats(video)).toEqual(["original", "poster"]);
    expect(assetFormats(image)).toEqual(["original", "png", "jpg", "webp"]);
    expect(assetFormats(svg)).toEqual(["svg", "png"]);
    expect(formatLabel(video, "original")).toBe("MP4");
    expect(formatLabel(image, "original")).toBe("JPG");
  });

  it("reads backgrounds and names files", () => {
    expect(imageUrls('url("/a.png"), linear-gradient(red, blue), url(/b.jpg)')).toEqual(["/a.png", "/b.jpg"]);
    expect(backgroundFit("contain")).toBe("contain");
    expect(backgroundFit("100% 100%")).toBe("fill");
    expect(backgroundFit(undefined)).toBe("cover");
    expect(assetFileName("Hero / main", "png", 2)).toBe("Hero   main@2x.png");
    expect(assetFileName("", "svg")).toBe("Asset.svg");
  });
});
