import { CanvasDoc, listComponents } from "@straye/doc";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { EditorStore } from "../store";
import { figmaToSpecs, fontWeight, thumbColor, variantOf } from "./convert";
import { decodeFigmaClipboard } from "./decode";
import cardHtml from "./fixtures/card.html?raw";
import detachedHtml from "./fixtures/detached.html?raw";
import richHtml from "./fixtures/rich-text.html?raw";
import { FigmaPasteError, hasFigmaPayload } from "./marker";
import { figmaSpecs } from "./paste";

// Figma paste against clipboard fixtures built by hand from the documented format (scripts/figma-fixtures.ts): no
// Figma here to copy from. card.html carries its schema and a zstd message, as Figma writes today; detached.html
// has no schema and a raw deflate message, read with the schema kept here.

// biome-ignore lint/suspicious/noExplicitAny: specs are read loosely, field by field.
type Loose = any;

function byName(specs: Loose[], name: string): Loose {
  for (const spec of specs) {
    if (spec.name === name) return spec;
    const found = byName(spec.children ?? [], name);
    if (found) return found;
  }
  return null;
}

async function convert(html: string) {
  const { message, blobs } = await decodeFigmaClipboard(html);
  return figmaToSpecs(message, blobs);
}

describe("reading Figma's clipboard", () => {
  it("finds the payload in Figma's HTML and nowhere else", () => {
    expect(hasFigmaPayload(cardHtml)).toBe(true);
    expect(hasFigmaPayload('<div style="color:red">Hi</div>')).toBe(false);
  });

  it("decodes an archive carrying its schema and a zstd message", async () => {
    const { meta, message, blobs } = await decodeFigmaClipboard(cardHtml);
    expect(meta).toEqual({ fileKey: "FigmaFixture", pasteID: 1234, dataType: "scene" });
    expect(message.nodeChanges?.find((node) => node.name === "Pricing card")?.stackMode).toBe("VERTICAL");
    expect(blobs).toHaveLength(2);
  });

  it("decodes an archive without a schema using the one kept here", async () => {
    const { message } = await decodeFigmaClipboard(detachedHtml);
    expect(message.nodeChanges?.some((node) => node.name === "Chip" && node.type === "INSTANCE")).toBe(true);
  });

  it("says why when the payload is damaged", async () => {
    await expect(decodeFigmaClipboard("<span>(figma)bm90IGEgZmlnIGZpbGU=(/figma)</span>")).rejects.toThrow(
      FigmaPasteError,
    );
  });
});

describe("Figma nodes as Straye specs", () => {
  it("keeps character style overrides as runs, links included", async () => {
    const { specs, fonts, skipped } = await convert(richHtml);
    const intro = byName(specs, "Intro");
    expect(intro.text).toBe("We build fast sites in your colours. Meet the team. Our story. Jobs.");
    expect(intro.styles).toMatchObject({ fontFamily: "Inter", fontWeight: 400, fontSize: 20, color: "#444444" });
    expect(intro.runs).toEqual([
      { text: "We build " },
      { text: "fast", styles: { fontWeight: "700" } },
      { text: " sites in " },
      { text: "your colours", styles: { fontStyle: "italic", color: "#296FF0" } },
      { text: ". " },
      {
        text: "Meet the team",
        styles: { textDecorationLine: "underline" },
        link: { href: "https://pallo.studio/team" /* as recorded in the Figma fixture */, target: "_blank" },
      },
      { text: ". " },
      {
        text: "Our story",
        styles: { textDecorationLine: "underline" },
        link: { nodeId: byName(specs, "Story").sourceId },
      },
      { text: ". " },
      { text: "Jobs", styles: { textDecorationLine: "underline" } },
      { text: "." },
    ]);
    expect(fonts).toContain("Inter");
    expect(skipped).toContain("links to Figma layers that weren't copied");
    // Pasted, the link points at the Story frame's copy.
    const doc = new CanvasDoc(new Y.Doc());
    const pageId = doc.ensurePage();
    doc.insertSpecs(specs, { parentId: null, pageId });
    const story = doc.childIds(null, pageId).find((id) => doc.node(id)?.name === "Story");
    const text = doc.allNodes().find((node) => node.name === "Intro");
    expect(text?.runs?.find((run) => run.text === "Our story")?.link).toEqual({ nodeId: story });
  });

  it("turns auto layout, text, fills, strokes, effects and radius into styles", async () => {
    const { specs } = await convert(cardHtml);
    const card = byName(specs, "Pricing card");
    expect(card.styles).toMatchObject({
      display: "flex",
      flexDirection: "column",
      gap: 12,
      paddingTop: 24,
      paddingLeft: 24,
      width: 320,
      height: "fit-content",
      alignItems: "flex-start",
      backgroundColor: "#FFFFFF",
      borderRadius: 16,
      outline: "1px solid #E5E7EB",
      outlineOffset: -1,
      boxShadow: "0px 8px 24px 0px rgba(0, 0, 0, 0.08)",
      left: 0,
      top: 0,
    });
    expect(card.styles.position).toBeNull();
    expect(byName(specs, "Plan").styles).toMatchObject({
      fontFamily: "Inter",
      fontWeight: 600,
      fontSize: 13,
      textTransform: "uppercase",
      letterSpacing: "0.08em",
      lineHeight: "1.3",
      color: "#6B7280",
      alignSelf: "stretch",
    });
    expect(byName(specs, "Plan").text).toBe("Pro plan");
    expect(byName(specs, "Price").styles).toMatchObject({ width: "fit-content", whiteSpace: "pre", fontWeight: 700 });
    expect(byName(specs, "Banner").styles.backgroundImage).toBe("linear-gradient(90deg, #296FF0 0%, #9747FF 100%)");
    expect(byName(specs, "Row").styles).toMatchObject({ justifyContent: "space-between", alignItems: "center" });
    expect(byName(specs, "Row").styles.overflow).toBeUndefined();
    expect(byName(specs, "Photo").styles).toMatchObject({ flexGrow: 1, flexBasis: 0, backgroundSize: "contain" });
  });

  it("draws vectors from Figma's own geometry and keeps image fills for upload", async () => {
    const { specs, images, fonts } = await convert(cardHtml);
    const star = byName(specs, "Star");
    expect(star.type).toBe("svg");
    expect(star.svg).toContain('<path d="M12 0L15 8L24 9');
    expect(star.svg).toContain('fill="#F59E0B"');
    const avatar = byName(specs, "Avatar");
    expect(avatar.type).toBe("rectangle");
    expect(avatar.styles).toMatchObject({ borderRadius: "50%", backgroundSize: "cover" });
    expect(images).toHaveLength(2);
    expect(images[0]?.bytes?.[0]).toBe(0x89);
    expect(images[1]?.bytes).toBeNull();
    expect(fonts).toEqual(["Inter"]);
  });

  it("makes copied components mains, sets component sets, and links their instances with overrides", async () => {
    const { specs } = await convert(cardHtml);
    const button = byName(specs, "Button");
    expect(button.component).toEqual({
      description: "Primary action",
      properties: [{ id: "figma-1-900", name: "Label", type: "text", targets: ["figma-1-11"] }],
    });
    const set = byName(specs, "Badge");
    expect(set.componentSet).toEqual({});
    expect(set.children.map((child: Loose) => child.component.variant)).toEqual([{ Size: "Small" }, { Size: "Large" }]);
    const card = byName(specs, "Pricing card");
    const [instance, badge] = card.children.slice(-2);
    expect(instance.instance.componentId).toBe("figma-1-10");
    expect(instance.instance.overrides).toEqual({ "figma-1-11": { text: "Buy now", styles: { color: "#FFE082" } } });
    expect(badge.instance.componentId).toBe("figma-1-23");
  });

  it("pastes into a file with the instances drawing the pasted mains", async () => {
    const { specs } = await convert(cardHtml);
    const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
    const pageId = doc.ensurePage();
    const ids = doc.insertSpecs(specs, { parentId: null, pageId });
    const [buttonId, setId, cardId] = ids as [string, string, string];
    const instanceId = doc.childIds(cardId).at(-2) as string;
    const label = doc.childIds(buttonId)[0] as string;
    expect(doc.node(instanceId)?.instance?.componentId).toBe(buttonId);
    expect(doc.node(`${instanceId};${label}`)?.text).toBe("Buy now");
    expect(doc.node(`${instanceId};${label}`)?.styles.color).toBe("#FFE082");
    // Editing the main still reaches the instance where it isn't overridden.
    doc.updateStyles(label, { fontSize: 18 });
    expect(doc.node(`${instanceId};${label}`)?.styles.fontSize).toBe("18px");
    expect(doc.node(buttonId)?.component?.properties?.[0]?.targets).toEqual([label]);
    const names = listComponents(doc).map((info) => info.name);
    expect(names).toContain("Button");
    expect(doc.node(setId)?.componentSet).toBeDefined();
  });

  it("lands an instance whose main only came along on Figma's internal canvas as plain layers", async () => {
    const { specs } = await convert(detachedHtml);
    expect(specs).toHaveLength(1);
    const chip = specs[0] as Loose;
    expect(chip.instance).toBeUndefined();
    expect(chip.styles.transform).toBe("rotate(15deg)");
    expect(chip.children[0].text).toBe("Research");
    expect(chip.children[0].sourceId).toBeUndefined();
  });
});

describe("pasting from Figma in the editor", () => {
  it("uploads the images Figma included, colours the rest, and says what didn't come across", async () => {
    const upload = vi.fn(async () => "https://files.test/avatar.png");
    const notify = vi.fn();
    const store = { upload, notify } as unknown as EditorStore;
    const specs = await figmaSpecs(store, cardHtml);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(byName(specs, "Avatar").styles.backgroundImage).toBe('url("https://files.test/avatar.png")');
    const photo = byName(specs, "Photo").styles;
    expect(photo.backgroundImage).toBeNull();
    expect(photo.backgroundColor).toBe("#4B9865");
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("1 image wasn't in Figma's copy"));
  });
});

describe("Figma's names and values", () => {
  it("reads weights, variant names and thumbhash colours", () => {
    expect(fontWeight("Semi Bold Italic")).toBe(600);
    expect(fontWeight("ExtraLight")).toBe(200);
    expect(fontWeight("Regular")).toBe(400);
    expect(variantOf("Size=Large, State=Hover")).toEqual({ Size: "Large", State: "Hover" });
    expect(thumbColor(undefined)).toBe("#D9D9D9");
  });
});
