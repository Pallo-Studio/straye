import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { componentCode } from "./component-code";
import { addComponentProperty, applyLibrary, buildLibrary, createComponent, createInstance } from "./component-ops";
import { CanvasDoc } from "./doc";

function fresh() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  return { doc, pageId: doc.ensurePage() };
}

function button(doc: CanvasDoc, pageId: string) {
  const [main] = doc.insertSpecs(
    [
      {
        type: "frame",
        name: "Button",
        styles: { left: 40, top: 40, display: "flex", padding: 12, backgroundColor: "#296FF0" },
        children: [
          { type: "frame", name: "Icon", styles: { width: 16, height: 16, backgroundColor: "#fff" } },
          { type: "text", name: "Label", text: "Get started", styles: { color: "#fff" } },
        ],
      },
    ],
    { parentId: null, pageId },
  ) as [string];
  createComponent(doc, [main]);
  const [icon, label] = doc.childIds(main) as [string, string];
  return { main, icon, label };
}

describe("copy as code with components", () => {
  it("leaves designs without components to the plain exporters", () => {
    const { doc, pageId } = fresh();
    const board = doc.createArtboard(pageId);
    expect(componentCode(doc, [board], "inline")).toBeNull();
  });

  it("writes a function component per main, with props for what instances override", () => {
    const { doc, pageId } = fresh();
    const { main, icon, label } = button(doc, pageId);
    const board = doc.createArtboard(pageId, { name: "Page" });
    const a = createInstance(doc, main, { parentId: board });
    const b = createInstance(doc, main, { parentId: board });
    doc.setText(`${a};${label}`, "Book a demo");
    doc.setHidden([`${b};${icon}`], true);
    doc.updateStyles(`${b};${label}`, { color: "#000000" });
    const code = componentCode(doc, [board], "inline") as string;
    expect(code).toContain(
      'function Button({ label = "Get started", showIcon = true, labelColor = "#fff", style }: ButtonProps)',
    );
    expect(code).toContain("{showIcon && (");
    expect(code).toContain("{label}</div>");
    expect(code).toContain("color: labelColor");
    expect(code).toContain('<Button label="Book a demo" />');
    expect(code).toContain('<Button showIcon={false} labelColor="#000000" />');
  });

  it("names props after component properties and writes Tailwind classes", () => {
    const { doc, pageId } = fresh();
    const { main, label } = button(doc, pageId);
    addComponentProperty(doc, main, { name: "Text", type: "text", targets: [label] });
    const inst = createInstance(doc, main, { parentId: null, pageId });
    doc.setText(`${inst};${label}`, "Go");
    const code = componentCode(doc, [inst], "tailwind") as string;
    expect(code).toContain('function Button({ text = "Get started", style }: ButtonProps)');
    expect(code).toMatch(/className="[^"]*flex[^"]*"/);
    expect(code).toContain('<Button text="Go" />');
  });

  it("keeps a main's root the containing block of its shader and of absolutely placed layers", () => {
    const { doc, pageId } = fresh();
    const [hero, icon] = doc.insertSpecs(
      [
        { type: "frame", name: "Hero", styles: { left: 0, top: 0, width: 400, height: 200 } },
        {
          type: "frame",
          name: "Icon",
          styles: { left: 500, top: 0, width: 24, height: 24 },
          children: [{ type: "frame", name: "Dot", styles: { position: "absolute", left: 4, top: 4, width: 8 } }],
        },
      ],
      { parentId: null, pageId },
    ) as [string, string];
    doc.ynode(hero).set("shader", { shader: "mesh-gradient", params: { colors: ["#ff0000", "#0000ff"] } });
    createComponent(doc, [hero]);
    createComponent(doc, [icon]);
    const board = doc.createArtboard(pageId, { name: "Page" });
    createInstance(doc, hero, { parentId: board });
    createInstance(doc, icon, { parentId: board });
    const code = componentCode(doc, [board], "tailwind") as string;
    const root = (name: string) =>
      new RegExp(`function ${name}\\(\\{ style \\}: ${name}Props\\) \\{\\n  return \\(\\n    <div className="([^"]*)"`);
    expect(code.match(root("Hero"))?.[1]).toContain("relative");
    expect(code.match(root("Icon"))?.[1]).toContain("relative");
    // Its place on the canvas still stays out of the component.
    expect(code.match(root("Icon"))?.[1]).not.toMatch(/left-|top-|absolute/);
  });

  it("passes on an instance's transform fields, its root's and its layers'", () => {
    const { doc, pageId } = fresh();
    const { main, icon } = button(doc, pageId);
    doc.setTransform([main], { rotate: 10 });
    const board = doc.createArtboard(pageId, { name: "Page" });
    const inst = createInstance(doc, main, { parentId: board });
    doc.setTransform([inst], { rotate: 30 });
    doc.setTransform([`${inst};${icon}`], { rotateY: 45 });
    const code = componentCode(doc, [board], "inline") as string;
    expect(code).toContain('transform: "rotate(10deg)", ...style');
    expect(code).toContain("transform: iconTransform");
    expect(code).toContain('style={{ transform: "rotate(30deg)" }}');
    expect(code).toMatch(/<Button [^>]*iconTransform="rotateY\(45deg\)"/);
  });

  it("forwards overrides through nested instances to the nested component", () => {
    const { doc, pageId } = fresh();
    const { main, label } = button(doc, pageId);
    const [cardMain] = doc.insertSpecs(
      [{ type: "frame", name: "Pricing card", styles: { left: 0, top: 300, display: "flex" } }],
      {
        parentId: null,
        pageId,
      },
    ) as [string];
    createComponent(doc, [cardMain]);
    const nested = createInstance(doc, main, { parentId: cardMain });
    const card = createInstance(doc, cardMain, { parentId: null, pageId });
    doc.setText(`${card};${nested};${label}`, "Upgrade");
    const code = componentCode(doc, [card], "inline") as string;
    expect(code).toContain("function PricingCard({ buttonLabel, style }: PricingCardProps)");
    expect(code).toContain("<Button label={buttonLabel} />");
    expect(code).toContain('function Button({ label = "Get started", style }: ButtonProps)');
    expect(code).toContain('<PricingCard buttonLabel="Upgrade" />');
  });

  it("writes library components from the file's copy", () => {
    const lib = fresh();
    const { main, label } = button(lib.doc, lib.pageId);
    const app = fresh();
    applyLibrary(app.doc, buildLibrary(lib.doc, { fileId: "ui", name: "UI", version: 1, publishedAt: 1 }));
    const inst = createInstance(app.doc, `ui:${main}`, { parentId: null, pageId: app.pageId });
    app.doc.setText(`${inst};${label}`, "Library");
    const code = componentCode(app.doc, [inst], "inline") as string;
    expect(code).toContain('function Button({ label = "Get started", style }: ButtonProps)');
    expect(code).toContain('<Button label="Library" />');
  });
});

describe("variants in code", () => {
  it("writes a set as a component picking its variant from props, used with the values that differ", async () => {
    const { combineAsVariants } = await import("./component-ops");
    const { doc, pageId } = fresh();
    const mains = doc.insertSpecs(
      ["Size=Small", "Size=Large"].map((name, i) => ({
        type: "frame" as const,
        name,
        styles: { left: i * 200, top: 0, padding: 4 + i * 8 },
        children: [{ type: "text" as const, name: "Label", text: "Go" }],
      })),
      { parentId: null, pageId },
    ) as [string, string];
    for (const id of mains) createComponent(doc, [id]);
    const set = combineAsVariants(doc, mains, { name: "Button" });
    expect(doc.node(set)?.name).toBe("Button");
    const board = doc.createArtboard(pageId);
    createInstance(doc, mains[1], { parentId: board });
    createInstance(doc, mains[0], { parentId: board });
    const code = componentCode(doc, [board], "inline") as string;
    expect(code).toContain("function ButtonLarge({ onClick, style }: ButtonLargeProps)");
    expect(code).toContain("function ButtonSmall({ onClick, style }: ButtonSmallProps)");
    expect(code).toContain('function Button({ size = "Small", ...props }: ButtonProps) {');
    expect(code).toContain('  if (size === "Large") return <ButtonLarge {...props} />;');
    expect(code).toContain('<Button size="Large" />');
    expect(code).toContain("<Button />");
  });
});

describe("slots in code", () => {
  it("writes a slot as children (or a named prop) with its default, filled by each instance", async () => {
    const { setSlot } = await import("./component-ops");
    const { doc, pageId } = fresh();
    const [main] = doc.insertSpecs(
      [
        {
          type: "frame",
          name: "Card",
          styles: { left: 0, top: 0, display: "flex", flexDirection: "column" },
          children: [
            { type: "frame", name: "Children", children: [{ type: "text", text: "Default" }] },
            { type: "frame", name: "Footer" },
          ],
        },
      ],
      { parentId: null, pageId },
    ) as [string];
    createComponent(doc, [main]);
    const [body, footer] = doc.childIds(main) as [string, string];
    setSlot(doc, [body], {});
    setSlot(doc, [footer], { name: "Footer" });
    const inst = createInstance(doc, main, { parentId: null, pageId });
    doc.insertSpecs([{ type: "text", text: "Hello" }], { parentId: `${inst};${body}` });
    doc.insertSpecs([{ type: "text", text: "Small print" }], { parentId: `${inst};${footer}` });
    const code = componentCode(doc, [inst], "inline") as string;
    expect(code).toContain("function Card({ children, footer, style }: CardProps)");
    expect(code).toContain("{children ?? (");
    expect(code).toContain("{footer}");
    expect(code).toMatch(
      /<Card footer=\{<>\n\s+<div[^>]*>Small print<\/div>\n\s+<\/>\}>\n\s+<div[^>]*>Hello<\/div>\n<\/Card>/,
    );
  });
});
