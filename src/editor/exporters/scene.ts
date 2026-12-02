// A node as vector drawing instructions, measured from what the canvas actually rendered: boxes, paths, image
// fills, text laid out word by word, raw SVG, and pictures for the few effects vectors can't carry. The SVG and PDF
// writers both draw from this, so the two exports agree. Coordinates are CSS pixels from the node's top left.

export type Matrix = [a: number, b: number, c: number, d: number, e: number, f: number];

export type RGBA = { r: number; g: number; b: number; a: number };

export type Stop = { offset: number; color: RGBA };

export type Paint =
  | { kind: "color"; color: RGBA }
  | { kind: "linear"; x1: number; y1: number; x2: number; y2: number; stops: Stop[] }
  /** An ellipse centred on cx, cy with radii rx, ry. */
  | { kind: "radial"; cx: number; cy: number; rx: number; ry: number; stops: Stop[] };

/** Corner radii, clockwise from the top left, each [horizontal, vertical]. */
export type Radii = [[number, number], [number, number], [number, number], [number, number]];

export type Shape =
  | { kind: "rect"; x: number; y: number; width: number; height: number; radii?: Radii }
  | { kind: "path"; d: string; evenOdd?: boolean };

export type Stroke = {
  paint: Paint;
  width: number;
  dash?: number[];
  cap?: "butt" | "round" | "square";
  join?: "miter" | "round" | "bevel";
};

/** One word of text, already positioned by the browser's layout: its left edge and baseline. */
export type Word = { text: string; x: number; y: number; width: number };

export type FontSpec = {
  /** The CSS font-family list as computed. */
  family: string;
  /** The family that renders, the first one the page has loaded. */
  face: string;
  weight: number;
  style: "normal" | "italic";
  size: number;
};

export type Decoration = {
  kind: "underline" | "overline" | "line-through";
  y: number;
  x1: number;
  x2: number;
  thickness: number;
  color: RGBA;
  style: string;
};

export type SceneItem =
  | {
      kind: "group";
      /** Applied to everything inside, in the parent's coordinates. */
      transform?: Matrix;
      opacity?: number;
      blend?: string;
      /** A CSS filter the SVG output keeps as is (PDF gets a picture instead). */
      filter?: string;
      clip?: Shape;
      children: SceneItem[];
      /** The layer's name, for readable SVG ids. */
      name?: string;
    }
  | { kind: "shape"; shape: Shape; fill?: Paint; stroke?: Stroke }
  | { kind: "image"; href: string; x: number; y: number; width: number; height: number; clip?: Shape }
  | {
      kind: "text";
      font: FontSpec;
      fill: Paint;
      stroke?: Stroke;
      letterSpacing: number;
      words: Word[];
      decorations: Decoration[];
      shadow?: { x: number; y: number; blur: number; color: RGBA }[];
    }
  /** An SVG node's own markup, drawn into its box. */
  | { kind: "svg"; markup: string; x: number; y: number; width: number; height: number; paths?: SvgPathShape[] }
  /** Something only a picture can carry (blurred shadows, filters), placed at its bounds. */
  | { kind: "raster"; href: string; x: number; y: number; width: number; height: number; svg?: SceneItem[] };

/** One shape inside an SVG node, resolved by the browser (for the PDF, which can't read SVG). */
export type SvgPathShape = {
  d: string;
  transform: Matrix;
  fill?: Paint;
  fillRule?: "evenodd";
  stroke?: Stroke;
  opacity: number;
};

export type Scene = { width: number; height: number; name: string; background?: RGBA; items: SceneItem[] };

// ---- Helpers shared by the writers ----

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export const translate = (x: number, y: number): Matrix => [1, 0, 0, 1, x, y];

export function isIdentity(m: Matrix | undefined): boolean {
  return !m || m.every((value, i) => Math.abs(value - (IDENTITY[i] as number)) < 1e-9);
}

export const num = (value: number) => {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
};

/** A rounded rectangle as path data, with cubic corners (the usual 0.5523 circle approximation). */
export function rectPath(x: number, y: number, width: number, height: number, radii?: Radii): string {
  const clamp = clampRadii(width, height, radii);
  if (!clamp) return `M${num(x)} ${num(y)}H${num(x + width)}V${num(y + height)}H${num(x)}Z`;
  const [[tlx, tly], [trx, try_], [brx, bry], [blx, bly]] = clamp;
  const k = 0.5522847498;
  const r = x + width;
  const b = y + height;
  return [
    `M${num(x + tlx)} ${num(y)}`,
    `H${num(r - trx)}`,
    trx || try_
      ? `C${num(r - trx + trx * k)} ${num(y)} ${num(r)} ${num(y + try_ - try_ * k)} ${num(r)} ${num(y + try_)}`
      : "",
    `V${num(b - bry)}`,
    brx || bry
      ? `C${num(r)} ${num(b - bry + bry * k)} ${num(r - brx + brx * k)} ${num(b)} ${num(r - brx)} ${num(b)}`
      : "",
    `H${num(x + blx)}`,
    blx || bly
      ? `C${num(x + blx - blx * k)} ${num(b)} ${num(x)} ${num(b - bly + bly * k)} ${num(x)} ${num(b - bly)}`
      : "",
    `V${num(y + tly)}`,
    tlx || tly
      ? `C${num(x)} ${num(y + tly - tly * k)} ${num(x + tlx - tlx * k)} ${num(y)} ${num(x + tlx)} ${num(y)}`
      : "",
    "Z",
  ]
    .filter(Boolean)
    .join("");
}

/** CSS's rule for radii that don't fit: scale them all down by the same factor. Null when there are none. */
export function clampRadii(width: number, height: number, radii?: Radii): Radii | null {
  if (!radii || radii.every(([h, v]) => h <= 0 || v <= 0)) return null;
  const [tl, tr, br, bl] = radii;
  const ratios = [
    width / (tl[0] + tr[0] || 1),
    width / (bl[0] + br[0] || 1),
    height / (tl[1] + bl[1] || 1),
    height / (tr[1] + br[1] || 1),
  ];
  const f = Math.min(1, ...ratios);
  const scale = ([h, v]: [number, number]): [number, number] =>
    h > 0 && v > 0 ? [Math.max(0, h * f), Math.max(0, v * f)] : [0, 0];
  return [scale(tl), scale(tr), scale(br), scale(bl)];
}

/** Radii shrunk by an inset (a border's inner edge, or a stroke drawn along the middle of a border). */
export function insetRadii(
  radii: Radii | undefined,
  top: number,
  right: number,
  bottom: number,
  left: number,
): Radii | undefined {
  if (!radii) return undefined;
  const [tl, tr, br, bl] = radii;
  return [
    [Math.max(0, tl[0] - left), Math.max(0, tl[1] - top)],
    [Math.max(0, tr[0] - right), Math.max(0, tr[1] - top)],
    [Math.max(0, br[0] - right), Math.max(0, br[1] - bottom)],
    [Math.max(0, bl[0] - left), Math.max(0, bl[1] - bottom)],
  ];
}

export function shapePath(shape: Shape): string {
  return shape.kind === "rect" ? rectPath(shape.x, shape.y, shape.width, shape.height, shape.radii) : shape.d;
}

// ---- Colours ----

/** Parses the colours computed styles hand back: rgb(), rgba(), and color(srgb ...). */
export function parseRgba(value: string): RGBA | null {
  const v = value.trim();
  if (v === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  let match = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(v);
  if (match) {
    const alpha =
      match[4] === undefined ? 1 : match[4].endsWith("%") ? Number.parseFloat(match[4]) / 100 : Number(match[4]);
    return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a: alpha };
  }
  match = /^color\(srgb\s+([\d.e-]+)\s+([\d.e-]+)\s+([\d.e-]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/.exec(v);
  if (match) {
    const alpha =
      match[4] === undefined ? 1 : match[4].endsWith("%") ? Number.parseFloat(match[4]) / 100 : Number(match[4]);
    return {
      r: Math.round(Number(match[1]) * 255),
      g: Math.round(Number(match[2]) * 255),
      b: Math.round(Number(match[3]) * 255),
      a: alpha,
    };
  }
  match = /^#([0-9a-f]{3,8})$/i.exec(v);
  if (match?.[1]) {
    const hex = match[1];
    const full =
      hex.length <= 4
        ? hex
            .split("")
            .map((c) => c + c)
            .join("")
        : hex;
    return {
      r: Number.parseInt(full.slice(0, 2), 16),
      g: Number.parseInt(full.slice(2, 4), 16),
      b: Number.parseInt(full.slice(4, 6), 16),
      a: full.length === 8 ? Number.parseInt(full.slice(6, 8), 16) / 255 : 1,
    };
  }
  return null;
}

export function cssColor(color: RGBA): string {
  const hex = [color.r, color.g, color.b]
    .map((c) =>
      Math.round(Math.min(255, Math.max(0, c)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");
  return `#${hex.toUpperCase()}`;
}

const EPS = 1e-9;

/**
 * What a computed transform does beyond the plane, or null for a 2D one (matrix(), or a matrix3d that only says a
 * 2D matrix). `depth`: it moves points off the plane (a tilt, a depth), which only shows under a camera or in a
 * shared 3D space. `projective`: it carries a perspective of its own, so even flattened it is no affine matrix and
 * no vector format can draw it. `back`: it shows the layer's back face (its normal points away).
 */
export function matrixDepth(value: string): { depth: boolean; projective: boolean; back: boolean } | null {
  const three = /^matrix3d\(([^)]*)\)$/.exec(value.trim());
  if (!three?.[1]) return null;
  const n = three[1].split(",").map(Number);
  if (n.length !== 16 || !n.every(Number.isFinite)) return null;
  const off = (i: number, target = 0) => Math.abs((n[i] as number) - target) > EPS;
  // Column-major: m13 m14 are 2 3, m23 m24 are 6 7, m31 m32 m33 m34 are 8 to 11, m43 m44 are 14 15.
  const projective = off(3) || off(7) || off(15, 1);
  const depth = projective || off(2) || off(6) || off(8) || off(9) || off(10, 1) || off(11) || off(14);
  if (!depth) return null;
  return { depth, projective, back: (n[10] as number) < 0 };
}
