import { describe, expect, it } from "vitest";
import { noiseTextureUrl, shaderPageScript } from "./shaders";

describe("render page shaders", () => {
  it("hands the page the shader library's noise texture without a browser", () => {
    const before = { window: "window" in globalThis, image: "Image" in globalThis };
    expect(noiseTextureUrl()).toMatch(/^data:image\/png;base64,/);
    // The globals it lends are taken back.
    expect({ window: "window" in globalThis, image: "Image" in globalThis }).toEqual(before);
  });

  it("builds a self-contained expression the page can evaluate", () => {
    const script = shaderPageScript(2, true);
    // Parses as JavaScript (it isn't run here: there's no DOM).
    expect(() => new Function(`return ${script}`)).not.toThrow();
    expect(script).toContain("webgl2");
    expect(script).toContain("v_objectUV");
    // Nothing in it reaches for the app's modules.
    expect(script).not.toMatch(/__vite_ssr_import|require\(|\bimport\(/);
  });
});
