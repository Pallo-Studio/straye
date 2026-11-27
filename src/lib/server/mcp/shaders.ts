import { getShaderNoiseTexture } from "@paper-design/shaders";
import { SHADER_VERTEX } from "@straye/doc";
import { createShaderRenderer } from "../../shader-gl";
import { nameShim, type RenderPage } from "../render/page";

// Shader fills on the render page the renderer screenshots (src/lib/server/render). The page carries no script of
// its own, so the server hands the browser the shared renderer's source as a page script, and the renderer draws
// each layer canvas the page carries (data-shader, written by @straye/doc render.ts) at the frame the fill names. Where the browser has no WebGL2, a CPU drawing of the fill's colours stands in:
// exact for a mesh gradient without distortion, an approximation otherwise, and reported as such.

export type ShaderPageResult = { layers: number; webgl: boolean; failed: number };

let noise: string | null = null;

/**
 * The shader library's noise texture as a data URL. The library only hands it out as an <img> in a browser, so
 * the server lends it the two globals it reads for the moment it builds one.
 */
export function noiseTextureUrl(): string {
  if (noise !== null) return noise;
  const scope = globalThis as unknown as Record<string, unknown>;
  const saved = { window: scope.window, Image: scope.Image };
  const hadWindow = "window" in scope;
  const hadImage = "Image" in scope;
  try {
    scope.window ??= scope;
    scope.Image ??= class {
      src = "";
    };
    noise = (getShaderNoiseTexture() as { src?: string } | undefined)?.src ?? "";
  } finally {
    if (hadWindow) scope.window = saved.window;
    else delete scope.window;
    if (hadImage) scope.Image = saved.Image;
    else delete scope.Image;
  }
  return noise;
}

/** Runs in the render page: draws every shader layer at `ratio`, optionally swapping each for a picture of itself. */
async function drawLayers(
  create: typeof createShaderRenderer,
  vertex: string,
  noiseUrl: string,
  ratio: number,
  toPictures: boolean,
  /** Seconds into playback (video frames); 0 draws each fill at its own frame. */
  seconds = 0,
): Promise<ShaderPageResult> {
  type Uniform = { kind: string; value?: unknown; css?: string | string[] };
  const layers = Array.from(document.querySelectorAll<HTMLCanvasElement>("canvas[data-shader-layer]"));
  const page = window as unknown as { __strayeShaderRenderer?: ReturnType<typeof create> | null };
  if (page.__strayeShaderRenderer === undefined) page.__strayeShaderRenderer = create({ vertex, noise: noiseUrl });
  const renderer = page.__strayeShaderRenderer;
  let failed = 0;

  // The CPU stand-in: each colour spot weighted by inverse distance, as the mesh gradient blends them.
  const cpu = (canvas: HTMLCanvasElement, draw: { uniforms: Record<string, Uniform> }) => {
    const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    canvas.width = Math.min(width, 1024);
    canvas.height = Math.max(1, Math.round((height * canvas.width) / width));
    const context = canvas.getContext("2d");
    if (!context) return;
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const rgba = (css: string) => {
      if (!probe) return [0, 0, 0, 1];
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = css;
      probe.fillRect(0, 0, 1, 1);
      return Array.from(probe.getImageData(0, 0, 1, 1).data).map((v) => v / 255);
    };
    const list = draw.uniforms.u_colors?.css;
    const colors = (Array.isArray(list) ? list : [])
      .concat(
        Object.entries(draw.uniforms)
          .filter(([name, spec]) => spec.kind === "color" && name !== "u_colorBack")
          .map(([, spec]) => String(spec.css)),
      )
      .map(rgba);
    const back = draw.uniforms.u_colorBack?.css;
    const points = (draw.uniforms.u_points?.value as [number, number][] | undefined) ?? [];
    const spots = colors.map((color, i) => ({
      color,
      x: points[i]?.[0] ?? 0.5 + 0.35 * Math.cos((i / Math.max(1, colors.length)) * Math.PI * 2),
      y: points[i]?.[1] ?? 0.5 + 0.35 * Math.sin((i / Math.max(1, colors.length)) * Math.PI * 2),
    }));
    const image = context.createImageData(canvas.width, canvas.height);
    const base = typeof back === "string" ? rgba(back) : null;
    const box = Math.min(canvas.width, canvas.height);
    for (let py = 0; py < canvas.height; py++) {
      for (let px = 0; px < canvas.width; px++) {
        // Shader space: the unit square fitted inside the layer (contain), y up.
        const u = (px - canvas.width / 2) / box + 0.5;
        const v = (canvas.height / 2 - py) / box + 0.5;
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        let total = 0;
        for (const spot of spots) {
          const weight = 1 / (Math.hypot(u - spot.x, v - spot.y) ** 3.5 + 1e-3);
          r += (spot.color[0] ?? 0) * (spot.color[3] ?? 1) * weight;
          g += (spot.color[1] ?? 0) * (spot.color[3] ?? 1) * weight;
          b += (spot.color[2] ?? 0) * (spot.color[3] ?? 1) * weight;
          a += (spot.color[3] ?? 1) * weight;
          total += weight;
        }
        if (total > 0) {
          r /= total;
          g /= total;
          b /= total;
          a /= total;
        }
        if (base) {
          // Spots over the background colour, fading out away from them.
          const reach = Math.min(1, total / 40);
          r = r * reach + (base[0] ?? 0) * (1 - reach);
          g = g * reach + (base[1] ?? 0) * (1 - reach);
          b = b * reach + (base[2] ?? 0) * (1 - reach);
          a = Math.max(a * reach, base[3] ?? 1);
        }
        const at = (py * canvas.width + px) * 4;
        image.data[at] = Math.round(r * 255);
        image.data[at + 1] = Math.round(g * 255);
        image.data[at + 2] = Math.round(b * 255);
        image.data[at + 3] = Math.round(a * 255);
      }
    }
    context.putImageData(image, 0, 0);
  };

  for (const canvas of layers) {
    try {
      const draw = JSON.parse(canvas.dataset.shader ?? "null");
      if (!draw) continue;
      const context = canvas.getContext("2d");
      if (!context) continue;
      if (renderer) {
        await renderer.prepare(draw);
        const drawn = renderer.render(
          {
            draw,
            width: canvas.clientWidth,
            height: canvas.clientHeight,
            ratio,
            time: (draw.frame ?? 0) / 1000 + seconds * (draw.speed ?? 0),
          },
          context,
        );
        if (!drawn) failed++;
      } else cpu(canvas, draw);
      if (toPictures) {
        const picture = document.createElement("img");
        picture.setAttribute("data-shader-layer", "");
        picture.style.cssText = canvas.style.cssText;
        picture.src = canvas.toDataURL("image/png");
        await picture.decode().catch(() => {});
        canvas.replaceWith(picture);
      }
    } catch {
      failed++;
    }
  }
  return { layers: layers.length, webgl: !!renderer, failed };
}

/**
 * Draws the render page's shader fills at `ratio` device pixels per CSS pixel. `toPictures` swaps each canvas for an
 * <img> of it, for printing (a printed copy of the page clones the DOM, and cloned canvases are blank).
 */
export async function drawPageShaders(page: RenderPage, ratio: number, toPictures = false): Promise<void> {
  await page.run(shaderPageScript(ratio, toPictures));
}

/** Leaves window.__strayeDrawShaders(ratio, seconds) in the page, for recording video frame by frame. */
export async function installPageShaders(page: RenderPage): Promise<void> {
  const args = [SHADER_VERTEX, noiseTextureUrl()].map((value) => JSON.stringify(value)).join(", ");
  await page.evaluate(
    `(() => { ${nameShim(drawLayers.toString() + createShaderRenderer.toString())} const draw = ${drawLayers.toString()}; const create = ${createShaderRenderer.toString()}; window.__strayeDrawShaders = (ratio, seconds) => draw(create, ${args}, ratio, false, seconds); return true; })()`,
  );
}

/** The expression the render page evaluates: the drawing function and the renderer's source, with their inputs. */
export function shaderPageScript(ratio: number, toPictures: boolean, seconds = 0): string {
  // A bundler that keeps function names wraps them in __name(); the page has no such helper, so it gets a no-op one.
  const args = [SHADER_VERTEX, noiseTextureUrl(), ratio, toPictures, seconds]
    .map((value) => JSON.stringify(value))
    .join(", ");
  return `(() => { ${nameShim(drawLayers.toString() + createShaderRenderer.toString())} return (${drawLayers.toString()})(${createShaderRenderer.toString()}, ${args}); })()`;
}
