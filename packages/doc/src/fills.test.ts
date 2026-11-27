import { describe, expect, it } from "vitest";
import { CanvasDoc } from "./doc";
import { toHtml, toJsx } from "./export";
import { fillCount, mediaStack, splitFills, splitShaderFills } from "./fills";
import { htmlToSpecs } from "./html";
import { renderDocumentHtml, renderStyle } from "./render";
import { newShaderFill, normalizeShaderFill } from "./shader";
import { normalizeVideoFill } from "./video";

const styles = {
  backgroundImage: 'linear-gradient(red, blue), url("/a.png")',
  backgroundSize: "auto, cover",
  backgroundPosition: "center",
  backgroundColor: "#ffffff",
  padding: "8px",
};

describe("shader place in the fill stack", () => {
  it("counts the CSS fills", () => {
    expect(fillCount(styles)).toBe(3);
    expect(fillCount({ backgroundImage: "none" })).toBe(0);
  });

  it("keeps everything on the node with the shader on top", () => {
    expect(splitShaderFills(styles, 0)).toEqual({ below: styles, above: null });
    expect(splitShaderFills(styles, undefined).above).toBeNull();
  });

  it("moves the fills above the shader to the overlay, per-layer lists with them", () => {
    const { below, above } = splitShaderFills(styles, 1);
    expect(above).toEqual({
      backgroundImage: "linear-gradient(red, blue)",
      backgroundSize: "auto",
      backgroundPosition: "center",
    });
    expect(below).toEqual({
      backgroundImage: 'url("/a.png")',
      backgroundSize: "cover",
      backgroundPosition: "center",
      backgroundColor: "#ffffff",
      padding: "8px",
    });
  });

  it("lifts the colour too when the shader sits under every fill", () => {
    const { below, above } = splitShaderFills(styles, 3);
    expect(above?.backgroundColor).toBe("#ffffff");
    expect(above?.backgroundImage).toBe('linear-gradient(red, blue), url("/a.png")');
    expect(below.backgroundColor).toBeUndefined();
    expect(below.backgroundImage).toBeUndefined();
    expect(below.padding).toBe("8px");
    // Positions past the stack clamp to its bottom.
    expect(splitShaderFills(styles, 9)).toEqual(splitShaderFills(styles, 3));
  });

  it("draws, copies and round-trips the split", () => {
    const doc = new CanvasDoc();
    const page = doc.createPage("Page 1");
    const id = doc.createArtboard(page, { name: "Card", styles: { width: 200, height: 100, ...styles } });
    doc.setShader([id], { ...newShaderFill("grain-gradient"), position: 1 });
    const node = doc.requireNode(id);
    // The canvas and render page: the node keeps the fills under the shader, the overlay holds the one above.
    expect(renderStyle(node).backgroundImage).toBe('url("/a.png")');
    const page_ = renderDocumentHtml(doc, [id]);
    expect(page_).toContain("data-shader-overlay");
    expect(page_).toMatch(/data-shader-overlay style="[^"]*background-image: linear-gradient\(red, blue\)/);
    // Code: the overlay follows the shader element.
    const code = toJsx(doc, [id]);
    expect(code.indexOf("<GrainGradient")).toBeLessThan(code.indexOf('backgroundImage: "linear-gradient(red, blue)"'));
    // HTML keeps the whole stack and the shader's place.
    const [spec] = htmlToSpecs(toHtml(doc, [id]));
    expect(spec?.styles?.backgroundImage).toBe(styles.backgroundImage);
    expect(spec?.shader?.position).toBe(1);
  });
});

describe("video and shader places in the fill stack", () => {
  const video = (position?: number) =>
    normalizeVideoFill({ src: "https://x.test/clip.mp4", ...(position ? { position } : {}) });

  it("splits the stack around several layers, each overlay holding the fills between it and the next one up", () => {
    // Stack, top first: gradient (0), picture (1), colour (2). Layers at 2 and 1, bottom first.
    const { below, overlays } = splitFills(styles, [2, 1]);
    expect(below).toEqual({ backgroundColor: "#ffffff", padding: "8px" });
    expect(overlays[0]).toEqual({
      backgroundImage: 'url("/a.png")',
      backgroundSize: "cover",
      backgroundPosition: "center",
    });
    expect(overlays[1]).toEqual({
      backgroundImage: "linear-gradient(red, blue)",
      backgroundSize: "auto",
      backgroundPosition: "center",
    });
  });

  it("orders a node's shader and video bottom first, the video over the shader on a tie", () => {
    const base = { type: "frame" as const, styles };
    expect(
      mediaStack({ ...base, shader: newShaderFill("grain-gradient"), video: video() }).layers.map((l) => l.kind),
    ).toEqual(["shader", "video"]);
    const under = mediaStack({ ...base, shader: newShaderFill("grain-gradient"), video: video(3) });
    expect(under.layers.map((layer) => layer.kind)).toEqual(["video", "shader"]);
    // The video under every fill: the solid and both pictures draw over it, between it and the shader on top.
    expect(under.layers[0]?.overlay?.backgroundColor).toBe("#ffffff");
    expect(under.below.backgroundColor).toBeUndefined();
    expect(under.layers[1]?.overlay).toBeNull();
  });

  it("draws a shader over a video at the same place when it says so, and keeps that through normalizing", () => {
    const base = { type: "frame" as const, styles };
    const shader = normalizeShaderFill({ ...newShaderFill("grain-gradient"), overVideo: true });
    expect(shader.overVideo).toBe(true);
    expect(mediaStack({ ...base, shader, video: video() }).layers.map((l) => l.kind)).toEqual(["video", "shader"]);
    // Only a tie: a video higher in the stack still draws over it.
    expect(
      mediaStack({ ...base, shader: { ...shader, position: 2 }, video: video(1) }).layers.map((l) => l.kind),
    ).toEqual(["shader", "video"]);
    const doc = new CanvasDoc();
    const id = doc.createArtboard(doc.createPage("Page 1"), { name: "Hero", styles: { width: 200, height: 100 } });
    doc.setVideo([id], video());
    doc.setShader([id], shader);
    expect(doc.node(id)?.shader?.overVideo).toBe(true);
  });

  it("draws a video under a gradient on the canvas, the render page, and in code", () => {
    const doc = new CanvasDoc();
    const page = doc.createPage("Page 1");
    const id = doc.createArtboard(page, { name: "Hero", styles: { width: 200, height: 100, ...styles } });
    doc.setVideo([id], video(1));
    const node = doc.requireNode(id);
    expect(renderStyle(node).backgroundImage).toBe('url("/a.png")');
    const html = renderDocumentHtml(doc, [id]);
    expect(html.indexOf("data-video-layer")).toBeLessThan(html.indexOf("data-video-overlay"));
    expect(html).toMatch(/data-video-overlay style="[^"]*background-image: linear-gradient\(red, blue\)/);
    const code = toJsx(doc, [id]);
    expect(code.indexOf("<video")).toBeLessThan(code.indexOf('backgroundImage: "linear-gradient(red, blue)"'));
    // HTML keeps the whole stack and the video's place.
    const [spec] = htmlToSpecs(toHtml(doc, [id]));
    expect(spec?.styles?.backgroundImage).toBe(styles.backgroundImage);
    expect(spec?.video?.position).toBe(1);
  });

  it("checks a video's position", () => {
    expect(() => video(-1)).toThrow(/0 or more/);
    expect(normalizeVideoFill({ src: "https://x.test/a.mp4", position: 0 }).position).toBeUndefined();
  });
});
