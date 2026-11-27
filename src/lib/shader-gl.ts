import type { ShaderDraw } from "@straye/doc";

// One WebGL2 context that draws every shader fill (Paper Shaders' fragment and vertex shaders, see NOTICE), then
// copies each picture into the layer's own 2D canvas. Browsers allow about 16 live WebGL contexts per page, so a
// context per fill, as the library's ShaderMount makes, falls over on a canvas with many shaders; one shared
// context compiles each shader once and keeps one drawing buffer.
//
// createShaderRenderer must stay self-contained (no imports or module-level helpers at run time): the server sends
// its source text to the render page that Browser Rendering screenshots (src/lib/server/mcp/shaders.ts), where
// nothing else of the app is loaded.

export type ShaderJob = {
  draw: ShaderDraw;
  /** The layer's size in CSS pixels. */
  width: number;
  height: number;
  /** Device pixels per CSS pixel to draw at (the library's u_pixelRatio). */
  ratio: number;
  /** u_time, in seconds. */
  time: number;
};

export type ShaderRenderer = {
  /** Loads the pictures a drawing needs (noise, image fills). Drawing before they arrive draws without them. */
  prepare(draw: ShaderDraw): Promise<void>;
  /**
   * Draws a job into `target` (cleared to its size first). Returns the device pixel size drawn, which can be smaller
   * than asked when the GPU can't hold it, or null when the shader didn't compile.
   */
  render(job: ShaderJob, target: CanvasRenderingContext2D): { width: number; height: number } | null;
  /** Drops the large drawing buffer an export grew, back to a small one. */
  trim(): void;
  /** The colour a CSS colour draws as, 0 to 1 per channel, straight alpha. */
  rgba(css: string): [number, number, number, number];
  readonly maxSide: number;
  readonly lost: boolean;
};

export function createShaderRenderer(config: { vertex: string; noise: string }): ShaderRenderer | null {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  // The library's ShaderMount uses the default attributes (premultiplied alpha): the same, so fills look the same.
  const gl = canvas.getContext("webgl2", { antialias: false, preserveDrawingBuffer: false });
  if (!gl) return null;
  const context: WebGL2RenderingContext = gl;
  let lost = false;
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    lost = true;
  });

  const maxSide = Math.min(
    context.getParameter(context.MAX_RENDERBUFFER_SIZE) as number,
    (context.getParameter(context.MAX_VIEWPORT_DIMS) as Int32Array)[0] ?? 4096,
    8192,
  );

  const buffer = context.createBuffer();
  context.bindBuffer(context.ARRAY_BUFFER, buffer);
  context.bufferData(
    context.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    context.STATIC_DRAW,
  );
  context.enableVertexAttribArray(0);
  context.vertexAttribPointer(0, 2, context.FLOAT, false, 0, 0);

  // As the library compiles: mediump becomes highp where mediump is too coarse (some mobile GPUs).
  const precise = (source: string) => {
    const format = context.getShaderPrecisionFormat(context.FRAGMENT_SHADER, context.MEDIUM_FLOAT);
    if (!format || format.precision >= 23) return source;
    return source
      .replace(/precision\s+(lowp|mediump)\s+float/g, "precision highp float")
      .replace(/\b(uniform|varying|attribute)\s+(lowp|mediump)\s+(\w+)/g, "$1 highp $3");
  };
  const compile = (type: number, source: string) => {
    const shader = context.createShader(type);
    if (!shader) return null;
    context.shaderSource(shader, precise(source));
    context.compileShader(shader);
    if (!context.getShaderParameter(shader, context.COMPILE_STATUS)) {
      console.error("Shader didn't compile:", context.getShaderInfoLog(shader));
      context.deleteShader(shader);
      return null;
    }
    return shader;
  };

  type Program = { program: WebGLProgram; locations: Map<string, WebGLUniformLocation | null> };
  const programs = new Map<string, Program | null>();
  const programFor = (fragment: string): Program | null => {
    if (programs.has(fragment)) return programs.get(fragment) ?? null;
    const vertexShader = compile(context.VERTEX_SHADER, config.vertex);
    const fragmentShader = compile(context.FRAGMENT_SHADER, fragment);
    let made: Program | null = null;
    if (vertexShader && fragmentShader) {
      const program = context.createProgram();
      if (program) {
        context.attachShader(program, vertexShader);
        context.attachShader(program, fragmentShader);
        context.bindAttribLocation(program, 0, "a_position");
        context.linkProgram(program);
        if (context.getProgramParameter(program, context.LINK_STATUS)) made = { program, locations: new Map() };
        else console.error("Shader didn't link:", context.getProgramInfoLog(program));
      }
    }
    if (vertexShader) context.deleteShader(vertexShader);
    if (fragmentShader) context.deleteShader(fragmentShader);
    programs.set(fragment, made);
    return made;
  };
  const uniformAt = (program: Program, name: string) => {
    if (!program.locations.has(name)) program.locations.set(name, context.getUniformLocation(program.program, name));
    return program.locations.get(name) ?? null;
  };

  // ---- Colours ----

  const probe = document.createElement("canvas");
  probe.width = 1;
  probe.height = 1;
  const probeContext = probe.getContext("2d", { willReadFrequently: true });
  const colors = new Map<string, [number, number, number, number]>();
  const rgba = (css: string): [number, number, number, number] => {
    const known = colors.get(css);
    if (known) return known;
    let out: [number, number, number, number] = [0, 0, 0, 1];
    if (probeContext) {
      // Any CSS colour the browser knows (oklch, color-mix, named), read back as sRGB from one painted pixel.
      probeContext.clearRect(0, 0, 1, 1);
      probeContext.fillStyle = "#000";
      probeContext.fillStyle = css;
      probeContext.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = probeContext.getImageData(0, 0, 1, 1).data;
      out = [r / 255, g / 255, b / 255, a / 255];
    }
    if (colors.size > 512) colors.clear();
    colors.set(css, out);
    return out;
  };

  // ---- Pictures ----

  type Texture = { texture: WebGLTexture; aspect: number; mipmapped: boolean };
  const textures = new Map<string, Texture>();
  const loading = new Map<string, Promise<HTMLImageElement | null>>();
  const pictures = new Map<string, HTMLImageElement>();
  const EMPTY = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
  const load = (url: string) => {
    const key = url || EMPTY;
    let pending = loading.get(key);
    if (!pending) {
      pending = new Promise<HTMLImageElement | null>((resolve) => {
        const image = new Image();
        if (!key.startsWith("data:")) {
          try {
            if (new URL(key, location.href).origin !== location.origin) image.crossOrigin = "anonymous";
          } catch {
            // Not a URL: the load fails and the shader draws without the picture.
          }
        }
        image.onload = () => {
          pictures.set(key, image);
          resolve(image);
        };
        image.onerror = () => resolve(null);
        image.src = key;
      });
      loading.set(key, pending);
    }
    return pending;
  };
  const textureFor = (url: string, mipmap: boolean): Texture | null => {
    const key = url || EMPTY;
    const cacheKey = `${mipmap ? "m" : "l"}|${key}`;
    const known = textures.get(cacheKey);
    if (known) return known;
    const image = pictures.get(key);
    if (!image) return null;
    const texture = context.createTexture();
    if (!texture) return null;
    context.bindTexture(context.TEXTURE_2D, texture);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_S, context.CLAMP_TO_EDGE);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_T, context.CLAMP_TO_EDGE);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.LINEAR);
    context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.LINEAR);
    context.texImage2D(context.TEXTURE_2D, 0, context.RGBA, context.RGBA, context.UNSIGNED_BYTE, image);
    if (mipmap) {
      context.generateMipmap(context.TEXTURE_2D);
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.LINEAR_MIPMAP_LINEAR);
    }
    const made = { texture, aspect: (image.naturalWidth || 1) / (image.naturalHeight || 1), mipmapped: mipmap };
    textures.set(cacheKey, made);
    return made;
  };

  const prepare = async (draw: ShaderDraw) => {
    const urls: string[] = [];
    for (const spec of Object.values(draw.uniforms)) {
      if (spec.kind === "noise") urls.push(config.noise);
      else if (spec.kind === "image") urls.push(spec.url);
    }
    await Promise.all(urls.map(load));
  };

  // ---- Drawing ----

  const render = (job: ShaderJob, target: CanvasRenderingContext2D) => {
    if (lost || context.isContextLost()) {
      lost = true;
      return null;
    }
    const program = programFor(job.draw.fragment);
    if (!program) return null;
    let ratio = job.ratio;
    const longest = Math.max(job.width, job.height) * ratio;
    if (longest > maxSide) ratio *= maxSide / longest;
    const width = Math.max(1, Math.round(job.width * ratio));
    const height = Math.max(1, Math.round(job.height * ratio));
    if (canvas.width < width || canvas.height < height) {
      // Grow in steps so a layer being resized doesn't reallocate the buffer every frame.
      canvas.width = Math.min(maxSide, Math.max(canvas.width, Math.ceil(width / 256) * 256));
      canvas.height = Math.min(maxSide, Math.max(canvas.height, Math.ceil(height / 256) * 256));
    }
    context.viewport(0, 0, width, height);
    // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook.
    context.useProgram(program.program);
    context.clearColor(0, 0, 0, 0);
    context.clear(context.COLOR_BUFFER_BIT);
    const set = (name: string, apply: (where: WebGLUniformLocation) => void) => {
      const where = uniformAt(program, name);
      if (where) apply(where);
    };
    set("u_time", (where) => context.uniform1f(where, job.time));
    set("u_resolution", (where) => context.uniform2f(where, width, height));
    set("u_pixelRatio", (where) => context.uniform1f(where, width / Math.max(1, Math.round(job.width))));
    let unit = 0;
    let imageAspect = 1;
    for (const [name, spec] of Object.entries(job.draw.uniforms)) {
      if (spec.kind === "float") set(name, (where) => context.uniform1f(where, spec.value));
      else if (spec.kind === "bool") set(name, (where) => context.uniform1i(where, spec.value ? 1 : 0));
      else if (spec.kind === "color") set(name, (where) => context.uniform4fv(where, rgba(spec.css)));
      else if (spec.kind === "colors") set(name, (where) => context.uniform4fv(where, spec.css.flatMap(rgba)));
      else if (spec.kind === "vec2s") set(name, (where) => context.uniform2fv(where, spec.value.flat()));
      else {
        const url = spec.kind === "noise" ? config.noise : spec.url;
        const texture = textureFor(url, job.draw.mipmaps.includes(name));
        if (!texture) continue;
        const slot = unit++;
        context.activeTexture(context.TEXTURE0 + slot);
        context.bindTexture(context.TEXTURE_2D, texture.texture);
        set(name, (where) => context.uniform1i(where, slot));
        set(`${name}AspectRatio`, (where) => context.uniform1f(where, texture.aspect));
        if (name === "u_image") imageAspect = texture.aspect;
      }
    }
    set("u_imageAspectRatio", (where) => context.uniform1f(where, imageAspect));
    context.drawArrays(context.TRIANGLES, 0, 6);
    const out = target.canvas;
    if (out.width !== width || out.height !== height) {
      out.width = width;
      out.height = height;
    } else target.clearRect(0, 0, width, height);
    // The drawing sits at the bottom left of the buffer (GL's origin); drawImage reads from the top left.
    target.drawImage(canvas, 0, canvas.height - height, width, height, 0, 0, width, height);
    return { width, height };
  };

  return {
    prepare,
    render,
    rgba,
    trim() {
      if (canvas.width > 2048 || canvas.height > 2048) {
        canvas.width = 256;
        canvas.height = 256;
      }
    },
    maxSide,
    get lost() {
      return lost;
    },
  };
}
