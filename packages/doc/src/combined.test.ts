import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { componentCode } from "./component-code";
import { createComponent, createInstance, resetOverrides } from "./component-ops";
import { CanvasDoc } from "./doc";
import { renderDocumentHtml } from "./render";
import { newShaderFill } from "./shader";
import { docFromSnapshot, restoreSnapshot, toSnapshot } from "./snapshot";

// Components, boolean groups and shader fills together: each was built on its own branch, so these cover what only
// breaks when they meet.

function fresh() {
  const doc = new CanvasDoc(new Y.Doc(), { origin: "test" });
  const pageId = doc.ensurePage();
  return { doc, pageId };
}

/** A card main: a shader-filled frame holding a shader-filled badge and a boolean group of two squares. */
function card(doc: CanvasDoc, pageId: string) {
  const main = doc.createNode(
    { type: "frame", name: "Card", styles: { left: 0, top: 0, width: 300, height: 200 } },
    { parentId: null, pageId },
  );
  const badge = doc.createNode(
    { type: "frame", name: "Badge", styles: { position: "absolute", left: 10, top: 10, width: 40, height: 40 } },
    { parentId: main },
  );
  const square = doc.createNode(
    { type: "rectangle", name: "Square", styles: { position: "absolute", left: 100, top: 20, width: 80, height: 80 } },
    { parentId: main },
  );
  const dot = doc.createNode(
    { type: "rectangle", name: "Dot", styles: { position: "absolute", left: 140, top: 60, width: 60, height: 60 } },
    { parentId: main },
  );
  doc.setShader([main], newShaderFill("mesh-gradient"));
  doc.setShader([badge], newShaderFill("dot-grid"));
  const group = doc.booleanNodes([square, dot], "union");
  createComponent(doc, [main]);
  return { main, badge, group, square, dot };
}

describe("components with shader fills", () => {
  it("draws the main's shaders in its instances, on the root and on layers", () => {
    const { doc, pageId } = fresh();
    const { main, badge } = card(doc, pageId);
    const instance = createInstance(doc, main, { parentId: null, pageId });
    expect(doc.requireNode(instance).shader?.shader).toBe("mesh-gradient");
    expect(doc.requireNode(`${instance};${badge}`).shader?.shader).toBe("dot-grid");
    // Live: the main's change reaches the instance.
    doc.setShader([badge], newShaderFill("water"));
    expect(doc.requireNode(`${instance};${badge}`).shader?.shader).toBe("water");
    const html = renderDocumentHtml(doc, [main, instance]);
    expect(html.match(/data-shader-layer/g)?.length).toBe(4);
  });

  it("overrides a layer's shader per instance, removes it, and resets it", () => {
    const { doc, pageId } = fresh();
    const { main, badge } = card(doc, pageId);
    const instance = createInstance(doc, main, { parentId: null, pageId });
    const layer = `${instance};${badge}`;
    const blue = {
      ...newShaderFill("dot-grid"),
      params: { ...newShaderFill("dot-grid").params, colorFill: "#0000ff" },
    };
    doc.setShader([layer], blue);
    expect(doc.requireNode(layer).shader?.params.colorFill).toBe("#0000ff");
    expect(doc.requireNode(badge).shader?.params.colorFill).not.toBe("#0000ff");
    doc.setShader([layer], null);
    expect(doc.requireNode(layer).shader).toBeUndefined();
    expect(doc.requireNode(badge).shader?.shader).toBe("dot-grid");
    resetOverrides(doc, layer);
    expect(doc.requireNode(layer).shader?.shader).toBe("dot-grid");
  });

  it("takes the main's shader off an instance's root, keeps it off through a snapshot, and resets it", () => {
    const { doc, pageId } = fresh();
    const { main } = card(doc, pageId);
    const instance = createInstance(doc, main, { parentId: null, pageId });
    doc.setShader([instance], null);
    expect(doc.requireNode(instance).shader).toBeUndefined();
    expect(doc.requireNode(main).shader?.shader).toBe("mesh-gradient");
    const copy = new CanvasDoc(docFromSnapshot(toSnapshot(doc)), { origin: "copy" });
    expect(copy.requireNode(instance).shader).toBeUndefined();
    resetOverrides(doc, instance);
    expect(doc.requireNode(instance).shader?.shader).toBe("mesh-gradient");
  });

  it("copies an instance with the shader it set, and detaches with the shader it drew", () => {
    const { doc, pageId } = fresh();
    const { main } = card(doc, pageId);
    const instance = createInstance(doc, main, { parentId: null, pageId });
    doc.setShader([instance], newShaderFill("water"));
    const [copy] = doc.insertSpecs([doc.toSpec(instance)], { parentId: null, pageId }) as [string];
    expect(doc.rawNode(copy)?.instance).toBeDefined();
    expect(doc.requireNode(copy).shader?.shader).toBe("water");
    // A copy of an instance that shows its main's shader keeps following the main.
    const plain = createInstance(doc, main, { parentId: null, pageId });
    const [follower] = doc.insertSpecs([doc.toSpec(plain)], { parentId: null, pageId }) as [string];
    expect(doc.rawNode(follower)?.shader).toBeUndefined();
    doc.setShader([main], newShaderFill("grain-gradient"));
    expect(doc.requireNode(follower).shader?.shader).toBe("grain-gradient");
    doc.detach(instance);
    expect(doc.rawNode(instance)?.shader?.shader).toBe("water");
    const detachedBadge = doc.childIds(instance).find((id) => doc.requireNode(id).name === "Badge") as string;
    expect(doc.rawNode(detachedBadge)?.shader?.shader).toBe("dot-grid");
  });

  it("keeps shader fills through a snapshot and a restore", () => {
    const { doc, pageId } = fresh();
    const { main, badge } = card(doc, pageId);
    const instance = createInstance(doc, main, { parentId: null, pageId });
    doc.setShader([`${instance};${badge}`], newShaderFill("water"));
    const snapshot = toSnapshot(doc);
    const preview = new CanvasDoc(docFromSnapshot(snapshot), { origin: "preview" });
    expect(preview.requireNode(main).shader?.shader).toBe("mesh-gradient");
    expect(preview.requireNode(`${instance};${badge}`).shader?.shader).toBe("water");
    doc.setShader([main, badge], null);
    resetOverrides(doc, instance);
    restoreSnapshot(doc, snapshot);
    expect(doc.requireNode(main).shader?.shader).toBe("mesh-gradient");
    expect(doc.requireNode(badge).shader?.shader).toBe("dot-grid");
    expect(doc.requireNode(`${instance};${badge}`).shader?.shader).toBe("water");
  });

  it("copies a component with a shader and a boolean group as code that draws both and parses", () => {
    const { doc, pageId } = fresh();
    const { main } = card(doc, pageId);
    const square = doc.createNode(
      { type: "rectangle", name: "Inner", styles: { position: "absolute", left: 0, top: 0, width: 20, height: 20 } },
      { parentId: main },
    );
    const other = doc.createNode(
      { type: "rectangle", name: "Other", styles: { position: "absolute", left: 10, top: 10, width: 20, height: 20 } },
      { parentId: main },
    );
    // A shader on an operand never draws (the group draws its result), so it must not pull in an import either.
    doc.setShader([square], newShaderFill("water"));
    doc.booleanNodes([square, other], "exclude");
    const instance = createInstance(doc, main, { parentId: null, pageId });
    for (const format of ["inline", "tailwind"] as const) {
      const code = componentCode(doc, [instance], format) as string;
      expect(code).toMatch(/^import \{ DotGrid, MeshGradient \} from "@paper-design\/shaders-react";/);
      expect(code).toContain("<MeshGradient");
      expect(code).toContain("<DotGrid");
      expect(code).not.toContain("Water");
      expect(code.match(/<svg/g)?.length).toBe(2);
      // Imports only at the top: none inside a component body.
      expect(code.match(/^import /gm)?.length).toBe(2);
      expect(code).toMatch(/^import [^\n]*\nimport type \{ CSSProperties \} from "react";\n/);
      expect(code.match(/<div\b/g)?.length).toBe(code.match(/<\/div>|<div\b[^>]*\/>/g)?.length);
    }
  });

  it("writes an instance's shader overrides as props, and none for a boolean group's operands", () => {
    const { doc, pageId } = fresh();
    const { main, badge, dot } = card(doc, pageId);
    const instance = createInstance(doc, main, { parentId: null, pageId });
    doc.setShader([`${instance};${badge}`], newShaderFill("water"));
    doc.setShader([instance], null);
    doc.updateStyles(`${instance};${dot}`, { left: 300 });
    const code = componentCode(doc, [instance], "inline") as string;
    expect(code).toMatch(/^import \{ DotGrid, MeshGradient, Water \} from "@paper-design\/shaders-react";/);
    expect(code).toMatch(
      /function Card\(\{ badgeShader = <DotGrid[\s\S]*?, cardShader = <MeshGradient[\s\S]*?, style \}: CardProps\)/,
    );
    expect(code).toContain("{badgeShader}");
    expect(code).toContain("{cardShader}");
    expect(code).toMatch(/<Card badgeShader=\{<Water[\s\S]*?\/>\} cardShader=\{null\} \/>/);
    expect(code).not.toMatch(/dotLeft/);
  });

  it("renames token references inside instance overrides", () => {
    const { doc, pageId } = fresh();
    const { main, badge } = card(doc, pageId);
    doc.createTokens([{ type: "color", name: "brand", light: "#ff0000" }]);
    const instance = createInstance(doc, main, { parentId: null, pageId });
    const fill = newShaderFill("dot-grid");
    doc.setShader([`${instance};${badge}`], { ...fill, params: { ...fill.params, colorFill: "var(--brand)" } });
    doc.updateStyles(`${instance};${badge}`, { backgroundColor: "var(--brand)" });
    doc.setTokens([{ name: "brand", rename: "accent" }]);
    const node = doc.requireNode(`${instance};${badge}`);
    expect(node.shader?.params.colorFill).toBe("var(--accent)");
    expect(node.styles.backgroundColor).toBe("var(--accent)");
  });
});

describe("components with boolean groups", () => {
  it("draws a main's boolean group in its instances as a live group", () => {
    const { doc, pageId } = fresh();
    const { main, group, square } = card(doc, pageId);
    const instance = createInstance(doc, main, { parentId: null, pageId });
    const virtual = doc.requireNode(`${instance};${group}`);
    expect(virtual.boolean?.op).toBe("union");
    expect(virtual.svg).toBe(doc.requireNode(group).svg);
    expect(doc.childIds(`${instance};${group}`)).toContain(`${instance};${square}`);
  });

  it("works an instance's result out again when an override moves an operand, leaving the main's alone", () => {
    const { doc, pageId } = fresh();
    const { main, group, dot } = card(doc, pageId);
    const instance = createInstance(doc, main, { parentId: null, pageId });
    const mainSvg = doc.requireNode(group).svg;
    const mainWidth = doc.requireNode(group).styles.width;
    doc.updateStyles(`${instance};${dot}`, { left: 300 });
    const virtual = doc.requireNode(`${instance};${group}`);
    expect(virtual.svg).not.toBe(mainSvg);
    expect(Number.parseFloat(virtual.styles.width ?? "0")).toBeGreaterThan(Number.parseFloat(mainWidth ?? "0"));
    expect(doc.requireNode(group).svg).toBe(mainSvg);
    resetOverrides(doc, `${instance};${dot}`);
    expect(doc.requireNode(`${instance};${group}`).svg).toBe(mainSvg);
  });

  it("keeps a boolean group made of an instance and a shader-filled frame live", () => {
    const { doc, pageId } = fresh();
    const { main } = card(doc, pageId);
    const board = doc.createNode(
      { type: "frame", name: "Board", styles: { left: 600, top: 0, width: 600, height: 400 } },
      { parentId: null, pageId },
    );
    const instance = createInstance(doc, main, { parentId: board });
    doc.updateStyles(instance, { position: "absolute", left: 0, top: 0 });
    const shaded = doc.createNode(
      { type: "frame", name: "Shaded", styles: { position: "absolute", left: 200, top: 100, width: 200, height: 200 } },
      { parentId: board },
    );
    doc.setShader([shaded], newShaderFill("mesh-gradient"));
    const group = doc.booleanNodes([instance, shaded], "subtract");
    expect(doc.requireNode(group).boolean?.op).toBe("subtract");
    expect(doc.rawNode(instance)?.instance).toBeDefined();
    expect(doc.requireNode(shaded).shader?.shader).toBe("mesh-gradient");
    const before = doc.requireNode(group).svg;
    doc.updateStyles(shaded, { left: 250 });
    expect(doc.requireNode(group).svg).not.toBe(before);
    const copy = new CanvasDoc(docFromSnapshot(toSnapshot(doc)), { origin: "copy" });
    expect(copy.requireNode(group).boolean?.op).toBe("subtract");
    expect(copy.requireNode(shaded).shader?.shader).toBe("mesh-gradient");
    expect(copy.rawNode(instance)?.instance?.componentId).toBe(main);
    // Deleted, then brought back by restoring a version.
    const snapshot = toSnapshot(doc);
    doc.deleteNodes([group]);
    restoreSnapshot(doc, snapshot);
    expect(doc.requireNode(group).boolean?.op).toBe("subtract");
    expect(doc.childIds(group)).toEqual([instance, shaded]);
    expect(doc.rawNode(instance)?.instance?.componentId).toBe(main);
  });
});
