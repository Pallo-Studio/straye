import { SHADER_VERTEX, type ShaderDraw } from "@straye/doc";
import { createShaderRenderer } from "~/lib/shader-gl";

// The script a copied HTML page (Copy as HTML on a page, packages/doc seo-code.ts) carries when it has shader fills:
// the renderer the canvas and the MCP render page use (one WebGL2 context for every fill, shader-gl.ts) and a
// drawing loop over the page's canvas[data-straye-shader] layers. Written as a self-contained function shipped as its
// source text, as the render page's drawing is (src/lib/server/mcp/shaders.ts): nothing of the app is on the page.

/**
 * Draws the page's shader fills, animating those that move while they are on screen. With reduced motion each draws
 * once. Without WebGL2 a fill shows its first colour.
 */
function pageShaders(create: typeof createShaderRenderer, vertex: string, noise: string) {
  const source = document.getElementById("straye-fragments")?.textContent ?? "{}";
  const fragments = JSON.parse(source) as Record<string, string>;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const renderer = create({ vertex, noise });
  const layers = Array.from(document.querySelectorAll<HTMLCanvasElement>("canvas[data-straye-shader]")).flatMap(
    (canvas) => {
      try {
        const raw = JSON.parse(canvas.getAttribute("data-straye-shader") ?? "null") as ShaderDraw | null;
        if (!raw) return [];
        const draw = { ...raw, fragment: fragments[raw.fragment] ?? "" };
        return [{ canvas, draw, context: canvas.getContext("2d"), visible: true, ready: false, drawn: false }];
      } catch {
        return [];
      }
    },
  );
  if (!renderer) {
    for (const layer of layers) {
      const colors = (layer.draw.uniforms as Record<string, { css?: string | string[] }>)?.u_colors?.css;
      const first = Array.isArray(colors) ? colors[0] : undefined;
      if (first) layer.canvas.style.backgroundColor = first;
    }
    return;
  }
  for (const layer of layers)
    void renderer.prepare(layer.draw).then(() => {
      layer.ready = true;
      layer.drawn = false;
    });
  const watch = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const layer = layers.find((candidate) => candidate.canvas === entry.target);
      if (layer) layer.visible = entry.isIntersecting;
    }
  });
  for (const layer of layers) watch.observe(layer.canvas);
  const started = performance.now();
  const frame = (now: number) => {
    const elapsed = (now - started) / 1000;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    for (const layer of layers) {
      if (!layer.visible || !layer.context) continue;
      const moving = !reduced && layer.draw.speed !== 0;
      if (layer.drawn && !moving) continue;
      const width = layer.canvas.clientWidth;
      const height = layer.canvas.clientHeight;
      if (!width || !height) continue;
      // A page scaled to a narrower screen (zoom) draws the canvas smaller than its CSS size: render only the pixels
      // it covers on screen, not a desktop sized buffer on a phone.
      const shown = Math.min(layer.canvas.getBoundingClientRect().width / width, 1);
      renderer.render(
        {
          draw: layer.draw,
          width,
          height,
          ratio: ratio * (shown || 1),
          time: layer.draw.frame / 1000 + (moving ? elapsed * layer.draw.speed : 0),
        },
        layer.context,
      );
      layer.drawn = layer.ready;
    }
    if (!renderer.lost) window.requestAnimationFrame(frame);
  };
  window.addEventListener("resize", () => {
    for (const layer of layers) layer.drawn = false;
  });
  window.requestAnimationFrame(frame);
}

// A bundler that keeps function names wraps them in __name(); a copied page has no such helper.
const SHIM = "const __name = (target) => target;";

/** The page's shader script, with Paper Shaders' vertex shader and noise texture (a data URL). */
export function pageShadersScript(noise: string): string {
  const args = [SHADER_VERTEX, noise].map((value) => JSON.stringify(value)).join(", ");
  return `(() => { ${SHIM} (${pageShaders.toString()})(${createShaderRenderer.toString()}, ${args}); })();`;
}
