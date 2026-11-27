import { type ShaderParams, SIZING_KEYS } from "@straye/doc";

// Where a mesh gradient's spots sit in the node's box. The library's vertex shader (SHADER_VERTEX) maps the box to
// the shader's object space with fit, scale, rotation, offset and origin; the mesh gradient then reads uv =
// objectUV + 0.5 (y up). These are that mapping and its inverse, in CSS pixels from the box's top left.

type Sizing = {
  fit: string;
  scale: number;
  rotation: number;
  offsetX: number;
  offsetY: number;
  originX: number;
  originY: number;
  worldWidth: number;
  worldHeight: number;
};

const DEFAULTS: Sizing = {
  fit: "contain",
  scale: 1,
  rotation: 0,
  offsetX: 0,
  offsetY: 0,
  originX: 0.5,
  originY: 0.5,
  worldWidth: 0,
  worldHeight: 0,
};

function sizing(params: ShaderParams): Sizing {
  const out = { ...DEFAULTS } as Record<string, number | string>;
  for (const key of SIZING_KEYS) {
    const value = params[key];
    if (typeof value === "number" || typeof value === "string") out[key] = value;
  }
  return out as Sizing;
}

/** The object box's scale against the layer (the vertex shader's objectWorldScale), for a fixed ratio of 1. */
function worldScale(s: Sizing, width: number, height: number): [number, number] {
  const givenX = s.worldWidth === 0 ? width : Math.max(1, s.worldWidth);
  const givenY = s.worldHeight === 0 ? height : Math.max(1, s.worldHeight);
  let box = Math.min(givenX, givenY);
  if (s.fit === "contain") box = Math.min(width, height);
  else if (s.fit === "cover") box = Math.max(width, height);
  return [width / box, height / box];
}

/** A spot's place in shader space (uv, y up) to CSS pixels in a width by height box. */
export function shaderToBox(point: [number, number], params: ShaderParams, width: number, height: number) {
  const s = sizing(params);
  const [wx, wy] = worldScale(s, width, height);
  const r = (s.rotation * Math.PI) / 180;
  const ox = point[0] - 0.5;
  const oy = point[1] - 0.5;
  // Undo the rotation (the shader rotates object space by +r), the scale, the offset and the origin shift.
  const ux = (Math.cos(r) * ox + Math.sin(r) * oy) * s.scale + s.offsetX - (0.5 - s.originX) * (wx - 1);
  const uy = (-Math.sin(r) * ox + Math.cos(r) * oy) * s.scale - s.offsetY - (s.originY - 0.5) * (wy - 1);
  return { x: (ux / wx + 0.5) * width, y: (0.5 - uy / wy) * height };
}

/** CSS pixels in the box to a spot's place in shader space: the vertex shader's own mapping. */
export function boxToShader(x: number, y: number, params: ShaderParams, width: number, height: number) {
  const s = sizing(params);
  const [wx, wy] = worldScale(s, width, height);
  const r = (s.rotation * Math.PI) / 180;
  const ux = ((x / width - 0.5) * wx + (0.5 - s.originX) * (wx - 1) - s.offsetX) / s.scale;
  const uy = ((0.5 - y / height) * wy + (s.originY - 0.5) * (wy - 1) + s.offsetY) / s.scale;
  return [Math.cos(r) * ux - Math.sin(r) * uy + 0.5, Math.sin(r) * ux + Math.cos(r) * uy + 0.5] as [number, number];
}
