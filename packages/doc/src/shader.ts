import {
  colorPanelsFragmentShader,
  colorPanelsMeta,
  DitheringShapes,
  DitheringTypes,
  DotGridShapes,
  ditheringFragmentShader,
  dotGridFragmentShader,
  dotOrbitFragmentShader,
  dotOrbitMeta,
  flutedGlassFragmentShader,
  GemSmokeShapes,
  GlassDistortionShapes,
  GlassGridShapes,
  GrainGradientShapes,
  gemSmokeFragmentShader,
  gemSmokeMeta,
  godRaysFragmentShader,
  godRaysMeta,
  grainGradientFragmentShader,
  grainGradientMeta,
  HalftoneCmykTypes,
  HalftoneDotsGrids,
  HalftoneDotsTypes,
  halftoneCmykFragmentShader,
  halftoneDotsFragmentShader,
  heatmapFragmentShader,
  heatmapMeta,
  imageDitheringFragmentShader,
  LiquidMetalShapes,
  lensDistortionFragmentShader,
  liquidMetalFragmentShader,
  meshGradientFragmentShader,
  meshGradientMeta,
  metaballsFragmentShader,
  metaballsMeta,
  neuroNoiseFragmentShader,
  PulsingBorderAspectRatios,
  paperTextureFragmentShader,
  perlinNoiseFragmentShader,
  pulsingBorderFragmentShader,
  pulsingBorderMeta,
  ShaderFitOptions,
  simplexNoiseFragmentShader,
  simplexNoiseMeta,
  smokeRingFragmentShader,
  smokeRingMeta,
  spiralFragmentShader,
  staticMeshGradientFragmentShader,
  staticMeshGradientMeta,
  staticRadialGradientFragmentShader,
  staticRadialGradientMeta,
  swirlFragmentShader,
  swirlMeta,
  voronoiFragmentShader,
  voronoiMeta,
  WarpPatterns,
  warpFragmentShader,
  warpMeta,
  waterFragmentShader,
  wavesFragmentShader,
} from "@paper-design/shaders";
import {
  colorPanelsPresets,
  ditheringPresets,
  dotGridPresets,
  dotOrbitPresets,
  flutedGlassPresets,
  gemSmokePresets,
  godRaysPresets,
  grainGradientPresets,
  halftoneCmykPresets,
  halftoneDotsPresets,
  heatmapPresets,
  imageDitheringPresets,
  lensDistortionPresets,
  liquidMetalPresets,
  meshGradientPresets,
  metaballsPresets,
  neuroNoisePresets,
  paperTexturePresets,
  perlinNoisePresets,
  pulsingBorderPresets,
  simplexNoisePresets,
  smokeRingPresets,
  spiralPresets,
  staticMeshGradientPresets,
  staticRadialGradientPresets,
  swirlPresets,
  voronoiPresets,
  warpPresets,
  waterPresets,
  wavesPresets,
} from "@paper-design/shaders-react";

// Shader fills: Paper Shaders (github.com/paper-design/shaders, Apache-2.0, see NOTICE at the repository root) drawn
// behind a node's content. A fill is the library's own props for one shader, with colours as CSS (tokens allowed), so
// copying it as code gives the @paper-design/shaders-react component with the same props. This file holds the model:
// which shaders exist, their controls and presets (taken from the library), validation, and the uniforms a fill draws
// with. Drawing lives in the editor (src/editor/shaders) and the server's render page (src/lib/server/mcp/shaders.ts).

export type ShaderParamValue = number | boolean | string | string[];
export type ShaderParams = Record<string, ShaderParamValue>;

export type ShaderFill = {
  /** The shader's id: "mesh-gradient", "grain-gradient" and so on (SHADERS). */
  shader: string;
  /** The library's props. Colours are CSS colours or var(--token); missing keys take the default preset's value. */
  params: ShaderParams;
  /**
   * Mesh gradient only: where each colour's spot sits at frame 0, in the shader's own space (0 to 1 across the
   * shader's box, y up). Animation moves the spots around these places; absent, they sit where the library puts them.
   */
  points?: [number, number][];
  /**
   * Logo shaders (liquid metal, gem smoke, heatmap): the uploaded picture as the library's own pre-processing left it,
   * which is what they draw. params.image keeps the original, as the React component takes it.
   */
  processed?: string;
  /**
   * Where the shader sits in the node's fill stack: how many of its CSS fills are drawn above it (fills.ts). Absent
   * or 0, it is on top.
   */
  position?: number;
  /**
   * At the same place in the stack as the node's video fill, the shader draws over the video (an overlay on a
   * clip). Absent, the video draws over the shader.
   */
  overVideo?: true;
};

export type ShaderGroup = "gradients" | "effects" | "logos" | "images";

export type ShaderControl =
  | { kind: "number"; key: string; label: string; min: number; max: number; step: number; unit?: string }
  | { kind: "color"; key: string; label: string }
  | { kind: "colors"; key: "colors"; label: string; max: number }
  | { kind: "select"; key: string; label: string; options: string[] }
  | { kind: "toggle"; key: string; label: string }
  | { kind: "image"; key: "image"; label: string };

export type ShaderPreset = { name: string; params: ShaderParams };

export type ShaderDef = {
  id: string;
  label: string;
  /** The @paper-design/shaders-react component. */
  component: string;
  group: ShaderGroup;
  /** What it does, from the library's own descriptions. */
  description: string;
  fragment: string;
  presets: ShaderPreset[];
  /** The shader's own controls, in the library's order (sizing, speed and frame are shared, see SIZING). */
  controls: ShaderControl[];
  /** Takes a picture (image filters): the node's image fill, unless the fill names one. */
  image: boolean;
  /** Draws the picture only after the library's pre-processing (toProcessedLiquidMetal and the like). */
  processed: boolean;
};

/** Props every shader shares: placement of the graphic in its box. */
export const SIZING_KEYS = [
  "fit",
  "scale",
  "rotation",
  "offsetX",
  "offsetY",
  "originX",
  "originY",
  "worldWidth",
  "worldHeight",
] as const;
const MOTION_KEYS = ["speed", "frame"] as const;

type Source = {
  id: string;
  label: string;
  component: string;
  group: ShaderGroup;
  description: string;
  fragment: string;
  presets: readonly { name: string; params: object }[];
  maxColors?: number;
  enums?: Record<string, Record<string, number>>;
  /** Props whose uniform isn't u_<prop>. */
  rename?: Record<string, string>;
  image?: boolean;
  processed?: boolean;
  /** Ranges that differ from the shared ones for this shader. */
  ranges?: Record<string, [number, number, number?]>;
};

// The mesh gradient with draggable spots: the library's shader, with each spot's place read from u_points and moved
// by the library's own motion relative to frame 0. With the library's places as the points it draws exactly as the
// library does (a test checks the patch still applies).
const MESH_POSITION = "vec2 pos = getPosition(i, t) + mixerGrain;";
export const MESH_FIRST_T = 0.5 * 41.5;
const meshPointsFragment = meshGradientFragmentShader
  .replace(
    "uniform float u_colorsCount;",
    `uniform float u_colorsCount;\nuniform vec2 u_points[${meshGradientMeta.maxColorCount}];`,
  )
  .replace(MESH_POSITION, `vec2 pos = u_points[i] + getPosition(i, t) - getPosition(i, ${MESH_FIRST_T}) + mixerGrain;`);
export const MESH_PATCH_APPLIED = meshPointsFragment.includes("u_points[i]");

const SOURCES: Source[] = [
  {
    id: "mesh-gradient",
    label: "Mesh gradient",
    component: "MeshGradient",
    group: "gradients",
    description: "Colour spots drifting along their own paths, blended with organic distortion.",
    fragment: meshPointsFragment,
    presets: meshGradientPresets,
    maxColors: meshGradientMeta.maxColorCount,
  },
  {
    id: "grain-gradient",
    label: "Grain gradient",
    component: "GrainGradient",
    group: "gradients",
    description: "Multi-colour gradients with grainy, noise-textured distortion in seven animated forms.",
    fragment: grainGradientFragmentShader,
    presets: grainGradientPresets,
    maxColors: grainGradientMeta.maxColorCount,
    enums: { shape: GrainGradientShapes },
  },
  {
    id: "static-mesh-gradient",
    label: "Static mesh gradient",
    component: "StaticMeshGradient",
    group: "gradients",
    description: "Up to ten colour spots with two-direction warping, blend sharpness and grain.",
    fragment: staticMeshGradientFragmentShader,
    presets: staticMeshGradientPresets,
    maxColors: staticMeshGradientMeta.maxColorCount,
    ranges: { positions: [0, 100, 1] },
  },
  {
    id: "static-radial-gradient",
    label: "Radial gradient",
    component: "StaticRadialGradient",
    group: "gradients",
    description: "A radial gradient of up to ten colours with focal point, distortion and grain.",
    fragment: staticRadialGradientFragmentShader,
    presets: staticRadialGradientPresets,
    maxColors: staticRadialGradientMeta.maxColorCount,
  },
  {
    id: "warp",
    label: "Warp",
    component: "Warp",
    group: "gradients",
    description: "Colour fields warped by noise and swirls over checks, stripes or an edge.",
    fragment: warpFragmentShader,
    presets: warpPresets,
    maxColors: warpMeta.maxColorCount,
    enums: { shape: WarpPatterns },
  },
  {
    id: "swirl",
    label: "Swirl",
    component: "Swirl",
    group: "gradients",
    description: "Bands of colour twisting into spirals, arcs and circular flows.",
    fragment: swirlFragmentShader,
    presets: swirlPresets,
    maxColors: swirlMeta.maxColorCount,
  },
  {
    id: "simplex-noise",
    label: "Simplex noise",
    component: "SimplexNoise",
    group: "gradients",
    description: "A multi-colour gradient mapped into smooth, animated curves.",
    fragment: simplexNoiseFragmentShader,
    presets: simplexNoisePresets,
    maxColors: simplexNoiseMeta.maxColorCount,
  },
  {
    id: "smoke-ring",
    label: "Smoke ring",
    component: "SmokeRing",
    group: "gradients",
    description: "A radial multi-colour gradient shaped with layered noise.",
    fragment: smokeRingFragmentShader,
    presets: smokeRingPresets,
    maxColors: smokeRingMeta.maxColorCount,
  },
  {
    id: "dithering",
    label: "Dithering",
    component: "Dithering",
    group: "effects",
    description: "Two-colour dithering over noise, warp, dots, waves, ripple, swirl or sphere patterns.",
    fragment: ditheringFragmentShader,
    presets: ditheringPresets,
    enums: { shape: DitheringShapes, type: DitheringTypes },
    rename: { size: "u_pxSize" },
    ranges: { size: [0.5, 20, 0.5] },
  },
  {
    id: "dot-orbit",
    label: "Dot orbit",
    component: "DotOrbit",
    group: "effects",
    description: "Multi-colour dots orbiting their cell centres.",
    fragment: dotOrbitFragmentShader,
    presets: dotOrbitPresets,
    maxColors: dotOrbitMeta.maxColorCount,
  },
  {
    id: "dot-grid",
    label: "Dot grid",
    component: "DotGrid",
    group: "effects",
    description: "A static grid of circles, diamonds, squares or triangles.",
    fragment: dotGridFragmentShader,
    presets: dotGridPresets,
    enums: { shape: DotGridShapes },
    rename: { size: "u_dotSize" },
    ranges: { size: [1, 100, 1], gapX: [2, 500, 1], gapY: [2, 500, 1], strokeWidth: [0, 50, 0.5] },
  },
  {
    id: "spiral",
    label: "Spiral",
    component: "Spiral",
    group: "effects",
    description: "A single-colour spiral from crisp geometry to flowing whirlpools.",
    fragment: spiralFragmentShader,
    presets: spiralPresets,
  },
  {
    id: "waves",
    label: "Waves",
    component: "Waves",
    group: "effects",
    description: "Lines from sharp zigzags to smooth flowing waves.",
    fragment: wavesFragmentShader,
    presets: wavesPresets,
    ranges: { shape: [0, 3, 0.01] },
  },
  {
    id: "neuro-noise",
    label: "Neuro noise",
    component: "NeuroNoise",
    group: "effects",
    description: "A glowing web of fluid lines and soft intersections.",
    fragment: neuroNoiseFragmentShader,
    presets: neuroNoisePresets,
  },
  {
    id: "perlin-noise",
    label: "Perlin noise",
    component: "PerlinNoise",
    group: "effects",
    description: "Animated 3D Perlin noise.",
    fragment: perlinNoiseFragmentShader,
    presets: perlinNoisePresets,
  },
  {
    id: "voronoi",
    label: "Voronoi",
    component: "Voronoi",
    group: "effects",
    description: "Animated Voronoi cells with smooth edges and glow.",
    fragment: voronoiFragmentShader,
    presets: voronoiPresets,
    maxColors: voronoiMeta.maxColorCount,
  },
  {
    id: "pulsing-border",
    label: "Pulsing border",
    component: "PulsingBorder",
    group: "effects",
    description: "Luminous trails of colour merging into a glowing frame.",
    fragment: pulsingBorderFragmentShader,
    presets: pulsingBorderPresets,
    maxColors: pulsingBorderMeta.maxColorCount,
    enums: { aspectRatio: PulsingBorderAspectRatios },
  },
  {
    id: "metaballs",
    label: "Metaballs",
    component: "Metaballs",
    group: "effects",
    description: "Gooey blobs merging into smooth organic shapes.",
    fragment: metaballsFragmentShader,
    presets: metaballsPresets,
    maxColors: metaballsMeta.maxColorCount,
    ranges: { count: [1, 20, 1] },
  },
  {
    id: "color-panels",
    label: "Colour panels",
    component: "ColorPanels",
    group: "effects",
    description: "Glowing translucent panels rotating around an axis.",
    fragment: colorPanelsFragmentShader,
    presets: colorPanelsPresets,
    maxColors: colorPanelsMeta.maxColorCount,
  },
  {
    id: "god-rays",
    label: "God rays",
    component: "GodRays",
    group: "effects",
    description: "Rays of light radiating from the centre.",
    fragment: godRaysFragmentShader,
    presets: godRaysPresets,
    maxColors: godRaysMeta.maxColorCount,
  },
  {
    id: "liquid-metal",
    label: "Liquid metal",
    component: "LiquidMetal",
    group: "logos",
    description: "A liquid metal material over an uploaded logo or an abstract shape.",
    fragment: liquidMetalFragmentShader,
    presets: liquidMetalPresets,
    enums: { shape: LiquidMetalShapes },
    image: true,
    processed: true,
  },
  {
    id: "gem-smoke",
    label: "Gem smoke",
    component: "GemSmoke",
    group: "logos",
    description: "Colour fields running around a glassy logo or shape.",
    fragment: gemSmokeFragmentShader,
    presets: gemSmokePresets,
    maxColors: gemSmokeMeta.maxColorCount,
    enums: { shape: GemSmokeShapes },
    image: true,
    processed: true,
  },
  {
    id: "heatmap",
    label: "Heatmap",
    component: "Heatmap",
    group: "logos",
    description: "A glowing gradient flowing through an uploaded logo.",
    fragment: heatmapFragmentShader,
    presets: heatmapPresets,
    maxColors: heatmapMeta.maxColorCount,
    image: true,
    processed: true,
  },
  {
    id: "paper-texture",
    label: "Paper texture",
    component: "PaperTexture",
    group: "images",
    description: "Paper and cardboard from layered noise, alone or over a picture.",
    fragment: paperTextureFragmentShader,
    presets: paperTexturePresets,
    image: true,
    ranges: { seed: [0, 1000, 1], crumpleCount: [1, 20, 1] },
  },
  {
    id: "water",
    label: "Water",
    component: "Water",
    group: "images",
    description: "Water-like distortion with caustics, alone or over a picture.",
    fragment: waterFragmentShader,
    presets: waterPresets,
    image: true,
  },
  {
    id: "fluted-glass",
    label: "Fluted glass",
    component: "FlutedGlass",
    group: "images",
    description: "A picture behind streaked, ribbed glass.",
    fragment: flutedGlassFragmentShader,
    presets: flutedGlassPresets,
    enums: { distortionShape: GlassDistortionShapes, shape: GlassGridShapes },
    image: true,
  },
  {
    id: "image-dithering",
    label: "Image dithering",
    component: "ImageDithering",
    group: "images",
    description: "A picture dithered into two, three or many colours.",
    fragment: imageDitheringFragmentShader,
    presets: imageDitheringPresets,
    enums: { type: DitheringTypes },
    rename: { size: "u_pxSize" },
    image: true,
    ranges: { size: [0.5, 20, 0.5], colorSteps: [1, 7, 1] },
  },
  {
    id: "halftone-dots",
    label: "Halftone dots",
    component: "HalftoneDots",
    group: "images",
    description: "A picture as halftone dots on a grid.",
    fragment: halftoneDotsFragmentShader,
    presets: halftoneDotsPresets,
    enums: { grid: HalftoneDotsGrids, type: HalftoneDotsTypes },
    image: true,
  },
  {
    id: "halftone-cmyk",
    label: "Halftone CMYK",
    component: "HalftoneCmyk",
    group: "images",
    description: "A picture printed in four halftone inks.",
    fragment: halftoneCmykFragmentShader,
    presets: halftoneCmykPresets,
    enums: { type: HalftoneCmykTypes },
    image: true,
  },
  {
    id: "lens-distortion",
    label: "Lens distortion",
    component: "LensDistortion",
    group: "images",
    description: "A picture split into shifting colour layers and bent like a lens.",
    fragment: lensDistortionFragmentShader,
    presets: lensDistortionPresets,
    image: true,
    ranges: { count: [2, 100, 1] },
  },
];

// ---- Controls ----

const LABELS: Record<string, string> = {
  colors: "Colours",
  colorBack: "Background",
  colorFront: "Foreground",
  colorMid: "Middle",
  colorFill: "Fill",
  colorStroke: "Stroke",
  colorBloom: "Bloom colour",
  colorInner: "Inner",
  colorTint: "Tint",
  colorGlow: "Glow colour",
  colorGap: "Gap colour",
  colorShadow: "Shadow colour",
  colorHighlight: "Highlight colour",
  colorPaper: "Paper",
  colorC: "Cyan",
  colorM: "Magenta",
  colorY: "Yellow",
  colorK: "Black",
  grainMixer: "Grain",
  grainOverlay: "Overlay",
  offsetX: "Offset X",
  offsetY: "Offset Y",
  gapX: "Gap X",
  gapY: "Gap Y",
  imageX: "Image X",
  imageY: "Image Y",
  foldSizeX: "Fold size X",
  foldSizeY: "Fold size Y",
  foldOffsetX: "Fold offset X",
  foldOffsetY: "Fold offset Y",
  waveX: "Wave X",
  waveY: "Wave Y",
  waveXShift: "Wave X shift",
  waveYShift: "Wave Y shift",
  angle1: "Angle 1",
  angle2: "Angle 2",
  octaveCount: "Octaves",
  fit: "Fit",
};

/** "grainMixer" reads as "Grain mixer". */
export function shaderLabel(key: string): string {
  if (LABELS[key]) return LABELS[key];
  const words = key.replace(/([A-Z])/g, " $1").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const ANGLES = new Set(["angle", "angle1", "angle2", "focalAngle", "rotation"]);
const INTEGERS: Record<string, [number, number]> = {
  stepsPerColor: [1, 10],
  bandCount: [1, 15],
  swirlIterations: [0, 20],
  noiseIterations: [1, 8],
  octaveCount: [1, 8],
  spots: [1, 20],
  count: [1, 20],
  seed: [0, 1000],
};
const SIGNED = new Set([
  "offsetX",
  "offsetY",
  "imageX",
  "imageY",
  "noiseOffset",
  "foldOffsetX",
  "foldOffsetY",
  "shift",
  "dispersionShift",
  "distortionShift",
]);

/** A slider's range for a numeric prop: the library's documented ranges where it has them, else from the default. */
export function numberRange(key: string, value: number, own?: [number, number, number?]): [number, number, number] {
  if (own) return [own[0], own[1], own[2] ?? stepFor(own[1] - own[0])];
  if (ANGLES.has(key)) return [0, 360, 1];
  if (key === "speed") return [0, 2, 0.01];
  if (key === "scale") return [0.01, 4, 0.01];
  const integer = INTEGERS[key];
  if (integer) return [integer[0], integer[1], 1];
  if (key.startsWith("margin")) return [0, 0.5, 0.01];
  const low = SIGNED.has(key) ? -1 : 0;
  const high = value > 1 ? Math.ceil(value * 3) : 1;
  return [low, high, stepFor(high - low)];
}

const stepFor = (span: number) => (span > 20 ? 1 : span > 2 ? 0.1 : 0.01);

function controlsFor(source: Source, params: ShaderParams): ShaderControl[] {
  const out: ShaderControl[] = [];
  if (source.image) out.push({ kind: "image", key: "image", label: "Image" });
  for (const [key, value] of Object.entries(params)) {
    if ((SIZING_KEYS as readonly string[]).includes(key) || (MOTION_KEYS as readonly string[]).includes(key)) continue;
    const label = shaderLabel(key);
    if (key === "colors" && Array.isArray(value)) {
      out.push({ kind: "colors", key: "colors", label, max: source.maxColors ?? 10 });
    } else if (source.enums?.[key]) {
      out.push({ kind: "select", key, label, options: Object.keys(source.enums[key]) });
    } else if (typeof value === "string" && /^color/.test(key)) {
      out.push({ kind: "color", key, label });
    } else if (typeof value === "boolean") {
      out.push({ kind: "toggle", key, label });
    } else if (typeof value === "number") {
      const [min, max, step] = numberRange(key, value, source.ranges?.[key]);
      out.push({ kind: "number", key, label, min, max, step, unit: ANGLES.has(key) ? "°" : undefined });
    }
  }
  return out;
}

function cleanParams(params: object): ShaderParams {
  const out: ShaderParams = {};
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") out[key] = value;
    else if (Array.isArray(value) && value.every((item) => typeof item === "string")) out[key] = [...value];
  }
  return out;
}

export const SHADERS: ShaderDef[] = SOURCES.map((source) => {
  const presets = source.presets.map((preset) => ({ name: preset.name, params: cleanParams(preset.params) }));
  return {
    id: source.id,
    label: source.label,
    component: source.component,
    group: source.group,
    description: source.description,
    fragment: source.fragment,
    presets,
    controls: controlsFor(source, presets[0]?.params ?? {}),
    image: !!source.image,
    processed: !!source.processed,
  };
});

const BY_ID = new Map(SHADERS.map((def) => [def.id, def]));
const SOURCE_BY_ID = new Map(SOURCES.map((source) => [source.id, source]));
const BY_COMPONENT = new Map(SHADERS.map((def) => [def.component.toLowerCase(), def]));

export function shaderDef(id: string): ShaderDef | null {
  return BY_ID.get(id) ?? null;
}

/** A shader by id, label or component name, as people and agents write it ("MeshGradient", "mesh gradient"). */
export function findShader(name: string): ShaderDef | null {
  const key = name.trim().toLowerCase();
  return (
    BY_ID.get(key) ??
    BY_ID.get(key.replace(/[\s_]+/g, "-")) ??
    BY_COMPONENT.get(key.replace(/[\s_-]+/g, "")) ??
    SHADERS.find((def) => def.label.toLowerCase() === key) ??
    null
  );
}

export const SHADER_GROUPS: { id: ShaderGroup; label: string }[] = [
  { id: "gradients", label: "Gradients" },
  { id: "effects", label: "Effects" },
  { id: "logos", label: "Logo animations" },
  { id: "images", label: "Image filters" },
];

// ---- Fills ----

/** A new fill: the shader's preset (its first, the library's default, when unnamed). */
export function newShaderFill(id: string, presetName?: string): ShaderFill {
  const def = shaderDef(id);
  if (!def) throw new Error(`No shader called ${id}.`);
  const preset = def.presets.find((p) => p.name === presetName) ?? def.presets[0];
  return { shader: def.id, params: { ...(preset?.params ?? {}) } };
}

/** The fill's props with every default filled in, so readers never miss a key. */
export function shaderParams(fill: ShaderFill): ShaderParams {
  const defaults = shaderDef(fill.shader)?.presets[0]?.params ?? {};
  return { ...defaults, ...fill.params };
}

/** Whether a value is safe to keep in a fill: plain, bounded, no markup. */
function cleanValue(value: unknown): ShaderParamValue | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.length <= 2048 && !/[<>]/.test(value) ? value.trim() : undefined;
  if (Array.isArray(value) && value.length <= 40 && value.every((item) => typeof item === "string"))
    return value.map((item) => String(item).trim()).filter((item) => item.length <= 512 && !/[<>]/.test(item));
  return undefined;
}

/**
 * A fill from untrusted input (MCP, pasted HTML): the shader named by id, label or component, props checked against
 * its controls. Throws with the reason when something can't be used, so agents learn what to fix.
 */
export function normalizeShaderFill(input: unknown): ShaderFill {
  if (!input || typeof input !== "object") throw new Error("A shader fill is an object with a shader and its props.");
  const raw = input as Record<string, unknown>;
  const name = typeof raw.shader === "string" ? raw.shader : typeof raw.type === "string" ? raw.type : "";
  const def = findShader(name);
  if (!def) throw new Error(`Unknown shader "${name}". Shaders: ${SHADERS.map((s) => s.id).join(", ")}.`);
  // Props may come nested under params or flat beside the shader name, as the React component takes them.
  const given =
    raw.params && typeof raw.params === "object"
      ? (raw.params as Record<string, unknown>)
      : Object.fromEntries(
          Object.entries(raw).filter(
            ([key]) => !["shader", "type", "points", "preset", "processed", "position", "overVideo"].includes(key),
          ),
        );
  const presetName = typeof raw.preset === "string" ? raw.preset : undefined;
  const base = newShaderFill(def.id, presetName);
  const known = new Set([...Object.keys(def.presets[0]?.params ?? {}), "image", ...SIZING_KEYS, ...MOTION_KEYS]);
  const source = SOURCE_BY_ID.get(def.id);
  for (const [key, value] of Object.entries(given)) {
    if (!known.has(key)) throw new Error(`${def.label} has no prop "${key}".`);
    const clean = cleanValue(value);
    if (clean === undefined) throw new Error(`The value for ${key} can't be used.`);
    const enumMap = source?.enums?.[key];
    if (enumMap && !(String(clean) in enumMap)) throw new Error(`${key} is one of ${Object.keys(enumMap).join(", ")}.`);
    if (key === "fit" && !(String(clean) in ShaderFitOptions)) throw new Error("fit is one of none, contain, cover.");
    if (key === "colors" && (!Array.isArray(clean) || clean.length === 0))
      throw new Error("colors is a list of at least one colour.");
    base.params[key] = clean;
  }
  if (Array.isArray(raw.points) && def.id === "mesh-gradient") base.points = cleanPoints(raw.points);
  if (typeof raw.position === "number" && Number.isFinite(raw.position) && raw.position >= 1)
    base.position = Math.min(64, Math.round(raw.position));
  if (raw.overVideo === true) base.overVideo = true;
  // A processed picture is only kept with the original it was made from (the editor makes it).
  if (def.processed && typeof raw.processed === "string" && base.params.image) {
    const processed = cleanValue(raw.processed);
    if (typeof processed === "string") base.processed = processed;
  }
  return base;
}

function cleanPoints(points: unknown[]): [number, number][] {
  return points
    .slice(0, 10)
    .filter((point): point is [number, number] => Array.isArray(point) && point.length === 2)
    .map(([x, y]) => [clampUnit(Number(x)), clampUnit(Number(y))]);
}

const clampUnit = (value: number) => (Number.isFinite(value) ? Math.min(1.5, Math.max(-0.5, value)) : 0.5);

/** Where the library puts mesh spot `i` at frame 0 (its getPosition), in shader space. */
export function defaultMeshPoint(i: number): [number, number] {
  const t = MESH_FIRST_T;
  const a = i * 0.37;
  const b = 0.6 + fract(i / 3) * 0.9;
  const c = 0.8 + fract((i + 1) / 4);
  return [0.5 + 0.5 * Math.sin(t * b + a), 0.5 + 0.5 * Math.cos(t * c + a * 1.5)];
}

const fract = (value: number) => value - Math.floor(value);

/** The mesh fill's spot places, one per colour: its own, else the library's. */
export function meshPoints(fill: ShaderFill): [number, number][] {
  const colors = shaderParams(fill).colors;
  const count = Array.isArray(colors) ? colors.length : 0;
  return Array.from({ length: count }, (_, i) => fill.points?.[i] ?? defaultMeshPoint(i));
}

/** Whether the fill moves on its own (anything with speed above zero). */
export function shaderAnimates(fill: ShaderFill): boolean {
  const speed = shaderParams(fill).speed;
  return typeof speed === "number" && speed !== 0;
}

// ---- Uniforms ----

/** What one uniform is, independent of where it is drawn. Colours stay CSS until the drawing side reads them. */
export type UniformSpec =
  | { kind: "float"; value: number }
  | { kind: "bool"; value: boolean }
  | { kind: "color"; css: string }
  | { kind: "colors"; css: string[] }
  | { kind: "vec2s"; value: [number, number][] }
  | { kind: "image"; url: string }
  | { kind: "noise" };

export type ShaderDraw = {
  fragment: string;
  uniforms: Record<string, UniformSpec>;
  /** u_time in seconds at the drawing's moment is frame / 1000 + elapsed * speed. */
  speed: number;
  frame: number;
  /** Textures want mipmaps (pictures the library samples smoothly). */
  mipmaps: string[];
};

/**
 * The uniforms a fill draws with, as the library's React component sets them. `resolve` turns var(--token) into the
 * token's value for the theme being drawn; `image` is the picture an image filter uses when the fill names none.
 */
export function shaderDraw(fill: ShaderFill, resolve: (css: string) => string, image?: string): ShaderDraw | null {
  const def = shaderDef(fill.shader);
  const source = SOURCE_BY_ID.get(fill.shader);
  if (!def || !source) return null;
  const params = shaderParams(fill);
  const uniforms: Record<string, UniformSpec> = {};
  for (const [key, value] of Object.entries(params)) {
    if ((MOTION_KEYS as readonly string[]).includes(key) || key === "image") continue;
    const name = source.rename?.[key] ?? `u_${key}`;
    if (key === "fit") uniforms.u_fit = { kind: "float", value: ShaderFitOptions[value as "none"] ?? 0 };
    else if (key === "colors" && Array.isArray(value)) {
      const list = value.slice(0, source.maxColors ?? 10);
      uniforms.u_colors = { kind: "colors", css: list.map(resolve) };
      uniforms.u_colorsCount = { kind: "float", value: list.length };
    } else if (source.enums?.[key]) uniforms[name] = { kind: "float", value: source.enums[key][String(value)] ?? 0 };
    else if (typeof value === "string" && /^color/.test(key)) uniforms[name] = { kind: "color", css: resolve(value) };
    else if (typeof value === "boolean") uniforms[name] = { kind: "bool", value };
    else if (typeof value === "number") uniforms[name] = { kind: "float", value };
  }
  if (def.id === "mesh-gradient") uniforms.u_points = { kind: "vec2s", value: meshPoints(fill) };
  if (def.fragment.includes("u_noiseTexture")) uniforms.u_noiseTexture = { kind: "noise" };
  // Logo shaders draw the pre-processed picture only (the raw one isn't what they sample); image filters take the
  // fill's picture, else the node's image fill.
  const picture = def.processed
    ? fill.processed
    : typeof params.image === "string" && params.image
      ? params.image
      : image;
  if (def.fragment.includes("u_image")) {
    uniforms.u_image = { kind: "image", url: picture || "" };
    if (def.fragment.includes("u_isImage")) uniforms.u_isImage = { kind: "bool", value: !!picture };
  }
  const speed = typeof params.speed === "number" ? params.speed : 0;
  const frame = typeof params.frame === "number" ? params.frame : 0;
  return { fragment: def.fragment, uniforms, speed, frame, mipmaps: def.image ? ["u_image"] : [] };
}

/** u_time for a fill `elapsed` seconds into playback, as the library advances it. */
export function shaderTime(draw: Pick<ShaderDraw, "speed" | "frame">, elapsed: number): number {
  return draw.frame / 1000 + elapsed * draw.speed;
}

// ---- Code ----

const JSX_SKIP = new Set(["originX", "originY", "worldWidth", "worldHeight"]);

/** A colour the library's parser reads (hex, rgb, hsl): tokens resolved, other CSS colours converted. */
export function shaderColorLiteral(css: string): string {
  const value = css.trim();
  if (/^(#|rgba?\(|hsla?\()/i.test(value)) return value;
  return oklabLiteral(value) ?? value;
}

/** Whether a fill's colours use tokens (CSS variables), which the library can't read on its own. */
export function shaderUsesTokens(fill: ShaderFill): boolean {
  return Object.entries(shaderParams(fill)).some(
    ([key, value]) =>
      (key === "colors" || /^color/.test(key)) &&
      (Array.isArray(value) ? value : [value]).some((item) => typeof item === "string" && item.includes("var(")),
  );
}

/**
 * The fill as a @paper-design/shaders-react element filling its parent. The library reads literal colours only, so a
 * fill whose colours are tokens goes through TokenShader (SHADER_TOKEN_WRAPPER), which resolves them at run time
 * and follows theme changes; other CSS colours the library can't parse (OKLCH, OKLab) are converted.
 */
export function shaderJsx(fill: ShaderFill, indent = ""): string {
  const def = shaderDef(fill.shader);
  if (!def) return "";
  const params = shaderParams(fill);
  const defaults = def.presets[0]?.params ?? {};
  const literal = (css: string) => (css.includes("var(") ? css : shaderColorLiteral(css));
  const props: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (JSX_SKIP.has(key) && value === defaults[key]) continue;
    if (key === "image" && !value) continue;
    let out: ShaderParamValue = value;
    if (key === "colors" && Array.isArray(value)) out = value.map(literal);
    else if (typeof value === "string" && /^color/.test(key)) out = literal(value);
    props.push(typeof out === "string" ? `${key}=${JSON.stringify(out)}` : `${key}={${JSON.stringify(out)}}`);
  }
  props.push(`style={{ position: "absolute", inset: 0, zIndex: -1, borderRadius: "inherit" }}`);
  const custom = def.id === "mesh-gradient" && fill.points?.length;
  const note = custom
    ? `${indent}{/* Straye places this gradient's spots by hand; MeshGradient draws them at the library's own places. */}\n`
    : "";
  const tag = shaderUsesTokens(fill) ? `TokenShader shader={${def.component}}` : def.component;
  return `${note}${indent}<${tag}\n${props.map((prop) => `${indent}  ${prop}`).join("\n")}\n${indent}/>`;
}

/** Resolves token colours for Paper Shaders at run time; emitted once above code whose shaders use tokens. */
export const SHADER_TOKEN_WRAPPER = `/** Paper Shaders read literal colours: this resolves design tokens (CSS variables) for them, following theme changes. */
function TokenShader({ shader: Shader, ...props }) {
  const [resolved, setResolved] = useState(null);
  const key = JSON.stringify(props);
  useEffect(() => {
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const toColor = (value) => {
      if (typeof value !== "string" || !value.includes("var(")) return value;
      const holder = document.createElement("span");
      holder.style.color = value;
      document.body.appendChild(holder);
      const color = getComputedStyle(holder).color;
      holder.remove();
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = color;
      probe.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
      return \`rgba(\${r}, \${g}, \${b}, \${a / 255})\`;
    };
    const read = () =>
      setResolved(
        Object.fromEntries(
          Object.entries(JSON.parse(key)).map(([name, value]) => [name, Array.isArray(value) ? value.map(toColor) : toColor(value)]),
        ),
      );
    read();
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
    return () => observer.disconnect();
  }, [key]);
  return resolved ? <Shader {...resolved} /> : null;
}`;

/** The import lines (and TokenShader, when token colours need it) for code holding these fills. */
export function shaderImports(fills: ShaderFill[]): string {
  const names = [...new Set(fills.map((fill) => shaderDef(fill.shader)?.component).filter(Boolean))].sort();
  if (!names.length) return "";
  const lines = [`import { ${names.join(", ")} } from "@paper-design/shaders-react";`];
  if (fills.some(shaderUsesTokens))
    lines.push(`import { useEffect, useState } from "react";`, "", SHADER_TOKEN_WRAPPER);
  return lines.join("\n");
}

/** A short description for get_computed_styles and the inspector: "Mesh gradient, 4 colours, speed 1". */
export function describeShader(fill: ShaderFill): string {
  const def = shaderDef(fill.shader);
  if (!def) return fill.shader;
  const params = shaderParams(fill);
  const colors = Array.isArray(params.colors) ? `, ${params.colors.length} colours` : "";
  const speed = typeof params.speed === "number" ? `, speed ${params.speed}` : "";
  return `${def.label}${colors}${speed}`;
}

// ---- OKLab and OKLCH to sRGB, for code the library can read ----

function oklabLiteral(value: string): string | null {
  const match = /^ok(lab|lch)\(\s*([\d.]+%?)\s+([-\d.]+%?)\s+([-\d.]+)(?:deg)?\s*(?:\/\s*([\d.]+%?))?\s*\)$/i.exec(
    value,
  );
  if (!match) return null;
  const num = (part: string | undefined, scale: number) =>
    part === undefined ? 1 : part.endsWith("%") ? (Number.parseFloat(part) / 100) * scale : Number(part);
  const l = num(match[2], 1);
  let a: number;
  let b: number;
  if (match[1]?.toLowerCase() === "lch") {
    const c = num(match[3], 0.4);
    const h = (Number(match[4]) * Math.PI) / 180;
    a = c * Math.cos(h);
    b = c * Math.sin(h);
  } else {
    a = num(match[3], 0.4);
    b = num(match[4], 0.4);
  }
  const alpha = match[5] === undefined ? 1 : num(match[5], 1);
  const l1 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m1 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s1 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l1 - 3.3077115913 * m1 + 0.2309699292 * s1,
    -1.2684380046 * l1 + 2.6097574011 * m1 - 0.3413193965 * s1,
    -0.0041960863 * l1 - 0.7034186147 * m1 + 1.707614701 * s1,
  ];
  const [r, g, bl] = linear.map((channel) => {
    const c = Math.min(1, Math.max(0, channel));
    const encoded = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
    return Math.round(encoded * 255);
  }) as [number, number, number];
  return alpha < 1 ? `rgba(${r}, ${g}, ${bl}, ${alpha})` : `rgb(${r}, ${g}, ${bl})`;
}
