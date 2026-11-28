import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CanvasDoc } from "./doc";
import { toHtml, toJsx } from "./export";
import { htmlToSpecs } from "./html";
import { renderDocumentHtml, resolveTokenRefs } from "./render";
import {
  defaultMeshPoint,
  findShader,
  meshPoints,
  newShaderFill,
  normalizeShaderFill,
  SHADER_TOKEN_WRAPPER,
  SHADERS,
  shaderAnimates,
  shaderColorLiteral,
  shaderDraw,
  shaderImports,
  shaderJsx,
  shaderTime,
} from "./shader";
import { MESH_PATCH_APPLIED } from "./shader-library";
import { SHADER_VERTEX } from "./shader-vertex";
import { toTailwindJsx } from "./tailwind";

const same = (css: string) => css;

describe("shader registry", () => {
  it("covers the library's shaders with their presets and controls", () => {
    expect(SHADERS.length).toBeGreaterThanOrEqual(29);
    for (const def of SHADERS) {
      expect(def.presets.length, def.id).toBeGreaterThan(0);
      expect(def.fragment, def.id).toContain("#version 300 es");
      for (const control of def.controls) {
        if (control.kind === "number") expect(control.min, `${def.id}.${control.key}`).toBeLessThan(control.max);
      }
    }
    const mesh = findShader("MeshGradient");
    expect(mesh?.id).toBe("mesh-gradient");
    expect(findShader("grain gradient")?.component).toBe("GrainGradient");
    expect(mesh?.controls.map((control) => control.key)).toEqual([
      "colors",
      "distortion",
      "swirl",
      "grainMixer",
      "grainOverlay",
    ]);
    const grain = findShader("grain-gradient");
    expect(grain?.controls.find((control) => control.key === "shape")).toMatchObject({ kind: "select" });
    expect(grain?.presets.map((preset) => preset.name)).toContain("Wave");
  });

  it("draws with the library's own vertex shader", () => {
    const dist = readFileSync(
      fileURLToPath(new URL("../../../node_modules/@paper-design/shaders/dist/vertex-shader.js", import.meta.url)),
      "utf8",
    );
    expect(dist).toContain(SHADER_VERTEX);
  });

  it("still patches the library's mesh gradient so its spots can be placed", () => {
    expect(MESH_PATCH_APPLIED).toBe(true);
    // The library's getPosition at frame 0, for the first spot: sin(20.75 * 0.6), cos(20.75 * 1.05).
    const [x, y] = defaultMeshPoint(0);
    expect(x).toBeCloseTo(0.5 + 0.5 * Math.sin(20.75 * 0.6), 6);
    expect(y).toBeCloseTo(0.5 + 0.5 * Math.cos(20.75 * 1.05), 6);
    const fill = newShaderFill("mesh-gradient");
    expect(meshPoints(fill)).toHaveLength(4);
    expect(meshPoints({ ...fill, points: [[0.1, 0.9]] })[0]).toEqual([0.1, 0.9]);
  });
});

describe("shader fills", () => {
  it("takes the default preset, or a named one", () => {
    const fill = newShaderFill("grain-gradient", "Dots");
    expect(fill.params.shape).toBe("dots");
    expect(fill.params.colorBack).toBe("#0a0000");
    expect(shaderAnimates(fill)).toBe(true);
    expect(shaderAnimates(newShaderFill("static-mesh-gradient"))).toBe(false);
  });

  it("checks what agents and pasted HTML hand in", () => {
    const fill = normalizeShaderFill({ shader: "MeshGradient", colors: ["var(--color-accent)", "#fff"], speed: 0.5 });
    expect(fill.shader).toBe("mesh-gradient");
    expect(fill.params.colors).toEqual(["var(--color-accent)", "#fff"]);
    expect(fill.params.speed).toBe(0.5);
    expect(fill.params.distortion).toBe(0.8);
    expect(() => normalizeShaderFill({ shader: "plasma" })).toThrow(/Unknown shader/);
    expect(() => normalizeShaderFill({ shader: "mesh-gradient", params: { wobble: 1 } })).toThrow(/no prop "wobble"/);
    expect(() => normalizeShaderFill({ shader: "grain-gradient", params: { shape: "hexagon" } })).toThrow(
      /shape is one of/,
    );
    expect(() => normalizeShaderFill({ shader: "mesh-gradient", params: { colors: [] } })).toThrow(/at least one/);
    expect(() => normalizeShaderFill({ shader: "mesh-gradient", params: { colorBack: "<script>" } })).toThrow();
    const placed = normalizeShaderFill({
      shader: "mesh-gradient",
      points: [
        [0.2, 0.3],
        [9, -9],
      ],
    });
    expect(placed.points).toEqual([
      [0.2, 0.3],
      [1.5, -0.5],
    ]);
  });
});

describe("shader uniforms", () => {
  it("sets what the library's React component sets", () => {
    const fill = newShaderFill("dithering");
    const draw = shaderDraw(fill, same);
    expect(draw?.uniforms.u_pxSize).toEqual({ kind: "float", value: 2 });
    expect(draw?.uniforms.u_shape).toEqual({ kind: "float", value: 7 });
    expect(draw?.uniforms.u_type).toEqual({ kind: "float", value: 3 });
    expect(draw?.uniforms.u_colorFront).toEqual({ kind: "color", css: "#00b2ff" });
    expect(draw?.uniforms.u_fit).toEqual({ kind: "float", value: 0 });
    expect(draw?.uniforms.u_speed).toBeUndefined();

    const grain = shaderDraw(newShaderFill("grain-gradient"), same);
    expect(grain?.uniforms.u_noiseTexture).toEqual({ kind: "noise" });
    expect(grain?.uniforms.u_colorsCount).toEqual({ kind: "float", value: 4 });

    const dots = shaderDraw(newShaderFill("dot-grid"), same);
    expect(dots?.uniforms.u_dotSize).toEqual({ kind: "float", value: 2 });
  });

  it("resolves tokens in colours and hands mesh spots over", () => {
    const fill = newShaderFill("mesh-gradient");
    fill.params.colors = ["var(--color-accent)", "#000000"];
    const draw = shaderDraw(fill, (css) => resolveTokenRefs(css, { "--color-accent": "#296FF0" }));
    expect(draw?.uniforms.u_colors).toEqual({ kind: "colors", css: ["#296FF0", "#000000"] });
    expect(draw?.uniforms.u_points).toEqual({ kind: "vec2s", value: [defaultMeshPoint(0), defaultMeshPoint(1)] });
  });

  it("gives image filters the node's picture unless the fill names one", () => {
    const water = shaderDraw(newShaderFill("water"), same, "/api/assets/a.png");
    expect(water?.uniforms.u_image).toEqual({ kind: "image", url: "/api/assets/a.png" });
    const metal = shaderDraw(newShaderFill("liquid-metal"), same);
    expect(metal?.uniforms.u_isImage).toEqual({ kind: "bool", value: false });
    expect(water?.mipmaps).toEqual(["u_image"]);
  });

  it("draws logo shaders from the processed picture only", () => {
    const metal = newShaderFill("liquid-metal");
    metal.params.image = "/api/assets/logo.png";
    // The raw logo isn't what the shader samples: until it's processed, the built-in shape draws.
    expect(shaderDraw(metal, same)?.uniforms).toMatchObject({
      u_image: { kind: "image", url: "" },
      u_isImage: { kind: "bool", value: false },
    });
    expect(shaderDraw({ ...metal, processed: "/api/assets/logo-metal.png" }, same)?.uniforms).toMatchObject({
      u_image: { kind: "image", url: "/api/assets/logo-metal.png" },
      u_isImage: { kind: "bool", value: true },
    });
    // The node's image fill isn't a logo.
    expect(shaderDraw(newShaderFill("heatmap"), same, "/api/assets/photo.jpg")?.uniforms.u_image).toEqual({
      kind: "image",
      url: "",
    });
    expect(findShader("Heatmap")).toMatchObject({ group: "logos", image: true, processed: true });
    const kept = normalizeShaderFill({ shader: "gem-smoke", params: { image: "/a.png" }, processed: "/b.png" });
    expect(kept.processed).toBe("/b.png");
    expect(normalizeShaderFill({ shader: "gem-smoke", processed: "/b.png" }).processed).toBeUndefined();
  });

  it("runs the clock the way the library does", () => {
    // ShaderMount adds dt * speed milliseconds to the frame and passes seconds.
    expect(shaderTime({ frame: 2000, speed: 0.5 }, 4)).toBeCloseTo(4);
    expect(shaderTime({ frame: 0, speed: 0 }, 10)).toBe(0);
  });
});

describe("shader code", () => {
  it("writes the shaders-react component with its props", () => {
    const fill = newShaderFill("mesh-gradient");
    fill.params.colors = ["var(--color-accent)", "oklch(70% 0.1 200)"];
    const code = shaderJsx(fill);
    // Token colours stay tokens, resolved at run time by TokenShader; OKLCH becomes a colour the library parses.
    expect(code).toContain("<TokenShader shader={MeshGradient}");
    expect(code).toContain('colors={["var(--color-accent)","rgb(');
    expect(code).toContain("distortion={0.8}");
    expect(code).toContain("speed={1}");
    expect(code).not.toContain("worldWidth");
    // Literal colours need no wrapper.
    const plain = newShaderFill("mesh-gradient");
    expect(shaderJsx(plain)).toContain("<MeshGradient");
    expect(shaderImports([plain])).toBe('import { MeshGradient } from "@paper-design/shaders-react";');
    expect(shaderImports([plain, fill])).toContain("function TokenShader(");
    expect(code).toContain('style={{ position: "absolute", inset: 0, zIndex: -1, borderRadius: "inherit" }}');
  });

  it("converts OKLCH colours the library can't read", () => {
    expect(shaderColorLiteral("oklch(100% 0 0)")).toBe("rgb(255, 255, 255)");
    expect(shaderColorLiteral("oklab(0% 0 0)")).toBe("rgb(0, 0, 0)");
    expect(shaderColorLiteral("#abc")).toBe("#abc");
  });
});

describe("shader fills in the document", () => {
  function hero() {
    const doc = new CanvasDoc();
    const page = doc.createPage("Page 1");
    doc.createTokens([{ name: "color-accent", type: "color", light: "#296FF0", dark: "#8FB6FF" }]);
    const id = doc.createArtboard(page, { name: "Hero", styles: { width: 400, height: 300 } });
    const fill = newShaderFill("mesh-gradient");
    fill.params.colors = ["var(--color-accent)", "#ffffff"];
    doc.setShader([id], fill);
    doc.createNode({ type: "text", text: "Hello", styles: {} }, { parentId: id });
    return { doc, page, id };
  }

  it("stores, copies and removes a fill", () => {
    const { doc, id } = hero();
    expect(doc.node(id)?.shader?.shader).toBe("mesh-gradient");
    const copy = doc.duplicateNodes([id]).ids[0] as string;
    expect(doc.node(copy)?.shader?.params.colors).toEqual(["var(--color-accent)", "#ffffff"]);
    doc.setShader([id], null);
    expect(doc.node(id)?.shader).toBeUndefined();
  });

  it("follows a token rename", () => {
    const { doc, id } = hero();
    doc.setTokens([{ name: "color-accent", rename: "color-brand" }]);
    expect(doc.node(id)?.shader?.params.colors).toEqual(["var(--color-brand)", "#ffffff"]);
  });

  it("round-trips through HTML and writes code", () => {
    const { doc, id } = hero();
    const html = toHtml(doc, [id]);
    expect(html).toContain("data-shader=");
    const [spec] = htmlToSpecs(html);
    expect(spec?.shader?.params.colors).toEqual(["var(--color-accent)", "#ffffff"]);
    const jsx = toJsx(doc, [id]);
    expect(jsx.startsWith('import { MeshGradient } from "@paper-design/shaders-react";')).toBe(true);
    expect(jsx).toContain('import { useEffect, useState } from "react";');
    expect(jsx).toContain(SHADER_TOKEN_WRAPPER);
    expect(jsx).toContain('isolation: "isolate"');
    expect(jsx).toContain('colors={["var(--color-accent)","#ffffff"]}');
    expect(toTailwindJsx(doc, [id])).toContain("<TokenShader shader={MeshGradient}");
  });

  it("draws a layer on the render page with the theme's colours", () => {
    const { doc, id } = hero();
    const dark = renderDocumentHtml(doc, [id], { mode: "dark" });
    expect(dark).toContain("data-shader-layer");
    expect(dark).toContain("#8FB6FF");
    expect(dark).toContain("isolation: isolate");
  });
});
