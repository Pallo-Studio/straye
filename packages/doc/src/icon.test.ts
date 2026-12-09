import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { CanvasDoc } from "./doc";
import { toJsx } from "./export";
import { iconImports, iconSpec, iconSvg, markupHash, unmodifiedIcon } from "./icon";
import { docFromSnapshot, toSnapshot } from "./snapshot";
import { toTailwindJsx } from "./tailwind";

const SEARCH = '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>';

function docWithIcon(extra: Parameters<typeof iconSpec>[0] extends infer T ? Partial<T> : never = {}) {
  const doc = new CanvasDoc();
  const pageId = doc.createPage("Page 1");
  const frame = doc.createArtboard(pageId, { name: "Bar", styles: { width: 200, height: 40, display: "flex" } });
  const id = doc.createNode(
    iconSpec({
      set: "lucide",
      name: "search",
      component: "Search",
      body: SEARCH,
      color: "var(--color-accent)",
      ...extra,
    }),
    { parentId: frame },
  );
  return { doc, id, frame };
}

describe("library icons", () => {
  it("insert as an SVG node in currentColor, coloured by CSS", () => {
    const { doc, id } = docWithIcon({ size: 20, strokeWidth: 1.5 });
    const node = doc.requireNode(id);
    expect(node.type).toBe("svg");
    expect(node.name).toBe("search");
    expect(node.styles).toMatchObject({ width: "20px", height: "20px", color: "var(--color-accent)" });
    expect(node.svg).toContain('stroke="currentColor"');
    expect(node.svg).toContain('stroke-width="1.5"');
    expect(node.svg).toContain('width="20"');
    expect(node.icon).toMatchObject({ set: "lucide", name: "search", component: "Search", size: 20, strokeWidth: 1.5 });
  });

  it("clamp silly sizes and strokes", () => {
    const spec = iconSpec({ set: "hugeicons", name: "x", component: "XIcon", body: "", size: 9000, strokeWidth: 0 });
    expect(spec.icon).toMatchObject({ size: 512, strokeWidth: 0.25 });
  });

  it("know when their markup was edited", () => {
    const { doc, id } = docWithIcon();
    expect(unmodifiedIcon(doc.requireNode(id))).not.toBeNull();
    // Recolouring is CSS, so the icon stays unmodified.
    doc.updateStyles(id, { color: "#ff0000" });
    expect(unmodifiedIcon(doc.requireNode(id))).not.toBeNull();
    doc.setSvg(id, iconSvg('<path d="M0 0h24"/>', { size: 24, strokeWidth: 2 }));
    expect(unmodifiedIcon(doc.requireNode(id))).toBeNull();
  });

  it("hash markup stably", () => {
    expect(markupHash("abc")).toBe(markupHash("abc"));
    expect(markupHash("abc")).not.toBe(markupHash("abd"));
    expect(markupHash("abc")).toMatch(/^[0-9a-f]{8}$/);
  });

  it("copy as their package's React component while unmodified", () => {
    const { doc, frame } = docWithIcon({ size: 20 });
    const jsx = toJsx(doc, [frame]);
    expect(jsx).toContain('import { Search } from "lucide-react";');
    expect(jsx).toContain('<Search size={20} color="var(--color-accent)" />');
    expect(jsx).not.toContain("<svg");
    const tailwind = toTailwindJsx(doc, [frame]);
    expect(tailwind).toContain('<Search size={20} color="var(--color-accent)" />');
  });

  it("copy as SVG once edited", () => {
    const { doc, id, frame } = docWithIcon();
    doc.setSvg(id, iconSvg('<path d="M0 0h24"/>', { size: 24, strokeWidth: 2 }));
    const jsx = toJsx(doc, [frame]);
    expect(jsx).not.toContain("lucide-react");
    expect(jsx).toContain("<svg");
  });

  it("use HugeiconsIcon for Hugeicons, with the stroke when it differs", () => {
    const { doc, frame } = docWithIcon({ set: "hugeicons", name: "home-01", component: "Home01Icon", strokeWidth: 2 });
    const jsx = toJsx(doc, [frame]);
    expect(jsx).toContain('import { HugeiconsIcon } from "@hugeicons/react";');
    expect(jsx).toContain('import { Home01Icon } from "@hugeicons/core-free-icons";');
    expect(jsx).toContain('<HugeiconsIcon icon={Home01Icon} size={24} strokeWidth={2} color="var(--color-accent)" />');
  });

  it("import each component once", () => {
    const ref = { set: "lucide", name: "a", component: "A", size: 24, strokeWidth: 2, hash: "0" } as const;
    expect(iconImports([ref, ref, { ...ref, component: "B" }])).toBe('import { A, B } from "lucide-react";');
  });

  it("keep where they came from through snapshots and duplicates", () => {
    const { doc, id } = docWithIcon();
    const restored = new CanvasDoc(docFromSnapshot(toSnapshot(doc)));
    expect(restored.node(id)?.icon).toEqual(doc.node(id)?.icon);
    const copy = doc.duplicateNodes([id]).ids[0] as string;
    expect(unmodifiedIcon(doc.requireNode(copy))).not.toBeNull();
  });
});

describe("Tabler and Reicon", () => {
  const BODY = '<path d="M5 12h14"/>';

  it("fill a filled set's markup and take no stroke width", () => {
    const svg = iconSvg(BODY, { size: 24, strokeWidth: 1.5, filled: true });
    expect(svg).toContain('fill="currentColor"');
    expect(svg).not.toContain("stroke");
    const spec = iconSpec({ set: "reicon", name: "home", component: "Home", body: BODY, strokeWidth: 3 });
    expect(spec.icon?.strokeWidth).toBe(1.5);
    expect(spec.svg).not.toContain("stroke-width");
  });

  it("copy as each package's component", () => {
    const tabler = iconSpec({ set: "tabler", name: "home", component: "IconHome", body: BODY, strokeWidth: 1.5 });
    const reicon = iconSpec({ set: "reicon", name: "home", component: "Home", body: BODY });
    const doc = new CanvasDoc(new Y.Doc());
    const pageId = doc.ensurePage();
    const ids = doc.insertSpecs([tabler, reicon], { parentId: null, pageId });
    const code = toJsx(doc, ids);
    expect(code).toContain("<IconHome size={24} stroke={1.5} />");
    expect(code).toContain("<Home size={24} />");
    expect(iconImports([tabler.icon, reicon.icon].filter((icon) => !!icon))).toBe(
      'import { IconHome } from "@tabler/icons-react";\nimport { Home } from "reicon-react";',
    );
  });
});
