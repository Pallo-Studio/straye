import { bakeAnimations, freezeAnimations } from "@straye/doc";
import { domToCanvas, domToPng } from "modern-screenshot";
import { ownMatrix } from "../canvas/geometry";
import { freezeEmbedLayers } from "../embeds/freeze";
import { freezeShaderLayers } from "../shaders/scheduler";
import type { EditorStore } from "../store";
import { freezeVideoLayers } from "../video-fill/freeze";
import { COLOR_AT, gradientPaint, parseBoxShadows, placeImage, readStops, type Shadow, splitList } from "./css-paint";
import {
  type Decoration,
  type FontSpec,
  insetRadii,
  type Matrix,
  matrixDepth,
  multiply,
  type Paint,
  parseRgba,
  type Radii,
  type RGBA,
  rectPath,
  type Scene,
  type SceneItem,
  type Shape,
  type Stroke,
  type SvgPathShape,
  translate,
  type Word,
} from "./scene";

// The canvas DOM to a Scene. The node is copied outside the canvas (no zoom, nothing around it), every node's
// transform is taken off the copy so getBoundingClientRect gives its layout box, and each box, fill, border and
// word is read back from the browser's own layout and computed styles, so the export matches the canvas.
// Transforms come back as group matrices around each node's transform origin.

type Box = { x: number; y: number; width: number; height: number };

export type Extracted = {
  scene: Scene;
  /** Fonts the text uses, with the characters drawn in each (for embedding and outlining). */
  fonts: Map<string, { face: string; weight: number; style: "normal" | "italic"; text: string }>;
};

export type ExtractOptions = {
  /** Draw the pictures PDF needs for effects it can't carry (filters, SVGs with gradients). */
  rasterEffects?: boolean;
  /** Pixel density for those pictures. */
  rasterScale?: number;
};

const px = (value: string) => {
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};

/** Copies a node out of the canvas into a fixed, unzoomed host that carries the world's tokens and base type. */
export function isolate(store: EditorStore, id: string): { copy: HTMLElement; dispose: () => void } {
  const element = store.elements.get(id);
  if (!element) throw new Error("That layer isn't on the canvas right now.");
  const world = element.closest<HTMLElement>("[data-world]");
  const host = document.createElement("div");
  host.style.cssText = world?.style.cssText ?? "";
  host.style.transform = "none";
  host.style.position = "fixed";
  host.style.left = "-100000px";
  host.style.top = "0";
  host.style.pointerEvents = "none";
  const copy = element.cloneNode(true) as HTMLElement;
  // A clipping artboard skips drawing off screen (content-visibility); the copy is off screen and must draw.
  copy.style.contentVisibility = "visible";
  copy.style.position = "relative";
  copy.style.left = "0";
  copy.style.top = "0";
  copy.style.margin = "0";
  copy.style.width = `${element.offsetWidth}px`;
  copy.style.height = `${element.offsetHeight}px`;
  host.appendChild(copy);
  document.body.appendChild(host);
  return { copy, dispose: () => host.remove() };
}

// ---- Colours, gradients and radii from computed styles ----

function color(value: string): RGBA | null {
  const parsed = parseRgba(value);
  return parsed && parsed.a > 0 ? parsed : null;
}

function radii(cs: CSSStyleDeclaration, width: number, height: number): Radii | undefined {
  const read = (value: string): [number, number] => {
    const [h = "0", v = h] = value.trim().split(/\s+/);
    const resolve = (part: string, size: number) => (part.endsWith("%") ? (px(part) / 100) * size : px(part));
    return [resolve(h, width), resolve(v, height)];
  };
  const out: Radii = [
    read(cs.borderTopLeftRadius),
    read(cs.borderTopRightRadius),
    read(cs.borderBottomRightRadius),
    read(cs.borderBottomLeftRadius),
  ];
  return out.some(([h, v]) => h > 0 && v > 0) ? out : undefined;
}

// ---- Pictures ----

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function loadImage(url: string): Promise<{ href: string; width: number; height: number } | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const blob = await response.blob();
    const href = await blobToDataUrl(blob);
    const image = new Image();
    image.src = href;
    await image.decode();
    return { href, width: image.naturalWidth || 1, height: image.naturalHeight || 1 };
  } catch {
    return null;
  }
}

/** A conic gradient drawn to a picture (SVG and PDF have no conic gradients). */
function conicPicture(value: string, box: Box, scale: number): string | null {
  const match = /^conic-gradient\((.*)\)$/s.exec(value.trim());
  if (!match?.[1]) return null;
  const parts = splitList(match[1]);
  let from = 0;
  let cx = box.width / 2;
  let cy = box.height / 2;
  if (!COLOR_AT.test(parts[0] ?? "")) {
    const head = parts.shift() ?? "";
    const angle = /from\s+(-?[\d.]+)deg/.exec(head);
    if (angle?.[1]) from = Number(angle[1]);
    const at = /at\s+(\S+)\s+(\S+)/.exec(head);
    if (at?.[1] && at[2]) {
      cx = at[1].endsWith("%") ? (px(at[1]) / 100) * box.width : px(at[1]);
      cy = at[2].endsWith("%") ? (px(at[2]) / 100) * box.height : px(at[2]);
    }
  }
  const stops = readStops(
    parts.map((part) => part.replace(/(-?[\d.]+)deg/g, (_, deg: string) => `${(Number(deg) / 360) * 100}%`)),
    1,
  );
  if (!stops) return null;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(box.width * scale));
  canvas.height = Math.max(1, Math.round(box.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(scale, scale);
  // Canvas starts at 3 o'clock; CSS starts at 12.
  const gradient = ctx.createConicGradient(((from - 90) * Math.PI) / 180, cx, cy);
  for (const stop of stops)
    gradient.addColorStop(
      Math.min(1, Math.max(0, stop.offset)),
      `rgba(${stop.color.r},${stop.color.g},${stop.color.b},${stop.color.a})`,
    );
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, box.width, box.height);
  return canvas.toDataURL("image/png");
}

/** An outer box shadow drawn to a picture, cut out under the box, exactly as CSS paints it. */
function shadowPicture(shadow: Shadow, box: Box, boxRadii: Radii | undefined, scale: number): SceneItem | null {
  const pad = shadow.blur + Math.abs(shadow.spread) + 2;
  const left = Math.min(box.x, box.x + shadow.x - shadow.spread) - pad;
  const top = Math.min(box.y, box.y + shadow.y - shadow.spread) - pad;
  const right = Math.max(box.x + box.width, box.x + box.width + shadow.x + shadow.spread) + pad;
  const bottom = Math.max(box.y + box.height, box.y + box.height + shadow.y + shadow.spread) + pad;
  const width = right - left;
  const height = bottom - top;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width * scale));
  canvas.height = Math.max(1, Math.ceil(height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(scale, scale);
  const shape = new Path2D(
    rectPath(
      box.x - left + shadow.x - shadow.spread,
      box.y - top + shadow.y - shadow.spread,
      box.width + shadow.spread * 2,
      box.height + shadow.spread * 2,
      boxRadii ? insetRadii(boxRadii, -shadow.spread, -shadow.spread, -shadow.spread, -shadow.spread) : undefined,
    ),
  );
  // The shape is drawn far off to the left and only its shadow is moved into view.
  const far = 100000;
  ctx.save();
  ctx.translate(-far, 0);
  ctx.shadowOffsetX = far * scale;
  ctx.shadowBlur = shadow.blur * scale;
  const { r, g, b, a } = shadow.color;
  ctx.shadowColor = `rgba(${r},${g},${b},${a})`;
  ctx.fillStyle = "#000";
  ctx.fill(shape);
  ctx.restore();
  ctx.globalCompositeOperation = "destination-out";
  ctx.fill(new Path2D(rectPath(box.x - left, box.y - top, box.width, box.height, boxRadii)));
  return { kind: "raster", href: canvas.toDataURL("image/png"), x: left, y: top, width, height };
}

/** An inset shadow drawn to a picture, clipped to the padding box. */
function insetShadowPicture(shadow: Shadow, box: Box, boxRadii: Radii | undefined, scale: number): SceneItem | null {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(box.width * scale));
  canvas.height = Math.max(1, Math.ceil(box.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(scale, scale);
  ctx.clip(new Path2D(rectPath(0, 0, box.width, box.height, boxRadii)));
  const pad = shadow.blur * 2 + Math.abs(shadow.spread) + Math.abs(shadow.x) + Math.abs(shadow.y) + 10;
  const hole = rectPath(
    shadow.x + shadow.spread,
    shadow.y + shadow.spread,
    box.width - shadow.spread * 2,
    box.height - shadow.spread * 2,
    boxRadii ? insetRadii(boxRadii, shadow.spread, shadow.spread, shadow.spread, shadow.spread) : undefined,
  );
  const ring = new Path2D(`M${-pad} ${-pad}H${box.width + pad}V${box.height + pad}H${-pad}Z ${hole}`);
  const far = 100000;
  ctx.save();
  ctx.translate(-far, 0);
  ctx.shadowOffsetX = far * scale;
  ctx.shadowBlur = shadow.blur * scale;
  const { r, g, b, a } = shadow.color;
  ctx.shadowColor = `rgba(${r},${g},${b},${a})`;
  ctx.fillStyle = "#000";
  ctx.fill(ring, "evenodd");
  ctx.restore();
  return {
    kind: "raster",
    href: canvas.toDataURL("image/png"),
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
  };
}

/** A CSS filter list with its blurs in device pixels, since a canvas filter ignores the canvas's own scale. */
export function scaleFilter(filter: string, scale: number): string {
  return filter.replace(/blur\(\s*([\d.]+)px\s*\)/g, (_, amount: string) => `blur(${Number(amount) * scale}px)`);
}

/**
 * A backdrop filter as a picture: neither SVG nor PDF can filter what lies behind an element, so the export draws
 * everything painted before the element (the root with the element, its subtree and everything after it in paint
 * order hidden), runs the element's backdrop-filter over it and cuts it to the element's rounded box. The picture
 * sits under the element's own background, where the browser composites the filtered backdrop. Only this effect
 * becomes pixels; the element and its contents stay vectors.
 */
function backdropPicture(
  element: HTMLElement,
  filter: string,
  b: Box,
  r: Radii | undefined,
  ctx: Context,
): SceneItem & { kind: "raster" } {
  const slot: SceneItem & { kind: "raster" } = { kind: "raster", href: "", ...b };
  const hidden = new Set<Node>([element]);
  for (let node: Element | null = element; node && node !== ctx.root; node = node.parentElement) {
    for (let sibling = node.nextElementSibling; sibling; sibling = sibling.nextElementSibling) hidden.add(sibling);
  }
  const scale = ctx.options.rasterScale;
  ctx.tasks.push(
    domToCanvas(ctx.root, { scale, filter: (node) => !hidden.has(node) })
      .then((behind) => {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.ceil(b.width * scale));
        canvas.height = Math.max(1, Math.ceil(b.height * scale));
        const draw = canvas.getContext("2d");
        if (!draw) return;
        draw.scale(scale, scale);
        draw.clip(new Path2D(rectPath(0, 0, b.width, b.height, r)));
        draw.setTransform(1, 0, 0, 1, 0, 0);
        draw.filter = scaleFilter(filter, scale);
        // The whole backdrop is drawn (not just the box), so a blur reads its neighbours as the browser's does.
        draw.drawImage(behind, -b.x * scale, -b.y * scale);
        slot.href = canvas.toDataURL("image/png");
      })
      .catch(() => {
        // The backdrop couldn't be drawn: the export goes without the effect rather than failing.
      }),
  );
  return slot;
}

// ---- Transforms ----

function readMatrix(value: string): Matrix | null {
  if (!value || value === "none") return null;
  const match = /^matrix\(([^)]*)\)$/.exec(value);
  if (match?.[1]) {
    const n = match[1].split(",").map(Number);
    if (n.length === 6 && n.every(Number.isFinite)) return n as Matrix;
  }
  const three = /^matrix3d\(([^)]*)\)$/.exec(value);
  if (three?.[1]) {
    const n = three[1].split(",").map(Number);
    return [n[0], n[1], n[4], n[5], n[12], n[13]] as Matrix;
  }
  return null;
}

// ---- Text ----

let measureCanvas: HTMLCanvasElement | null = null;

function fontMetrics(font: string): { ascent: number; descent: number } {
  measureCanvas ??= document.createElement("canvas");
  const ctx = measureCanvas.getContext("2d");
  if (!ctx) return { ascent: 0, descent: 0 };
  ctx.font = font;
  const m = ctx.measureText("Hg");
  return { ascent: m.fontBoundingBoxAscent, descent: m.fontBoundingBoxDescent };
}

/** The first family in the list the page can draw (a loaded web font or a system font). */
function renderedFace(family: string, weight: string, style: string): string {
  const families = splitList(family).map((f) => f.replace(/^["']|["']$/g, ""));
  for (const name of families) {
    if (/^(serif|sans-serif|monospace|cursive|system-ui|ui-\w+)$/.test(name)) return name;
    try {
      if (document.fonts.check(`${style} ${weight} 16px "${name}"`)) return name;
    } catch {
      // A malformed family name: try the next.
    }
  }
  return families[0] ?? "sans-serif";
}

function transformText(text: string, transform: string, atWordStart: boolean): string {
  if (transform === "uppercase") return text.toUpperCase();
  if (transform === "lowercase") return text.toLowerCase();
  if (transform === "capitalize" && atWordStart) return text.charAt(0).toUpperCase() + text.slice(1);
  return text;
}

/**
 * One text item: the words of `element` in its own font and colour. For a formatted run (a span in a text layer,
 * @straye/doc rich-text.ts) `owns` keeps the words to the run's own text, `clip` is the layer (whose box clamps max
 * lines) and `lines` the decorations the layer draws across its runs too.
 */
function textItem(
  element: HTMLElement,
  cs: CSSStyleDeclaration,
  origin: { x: number; y: number },
  fill: Paint,
  options: { clip?: HTMLElement; owns?: (node: Text) => boolean; lines?: string[] } = {},
): SceneItem & { kind: "text" } {
  const weight = Number.parseInt(cs.fontWeight, 10) || 400;
  const style = cs.fontStyle === "italic" || cs.fontStyle.startsWith("oblique") ? "italic" : "normal";
  const size = px(cs.fontSize);
  const font: FontSpec = {
    family: cs.fontFamily,
    face: renderedFace(cs.fontFamily, cs.fontWeight, style),
    weight,
    style,
    size,
  };
  const metrics = fontMetrics(`${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`);
  const box = options.clip ?? element;
  const clip = box.getBoundingClientRect();
  const boxStyle = box === element ? cs : getComputedStyle(box);
  const clipped = boxStyle.overflow === "hidden" || boxStyle.overflow === "clip" || boxStyle.webkitLineClamp !== "none";
  const words: Word[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const transform = cs.textTransform;

  const push = (rect: DOMRect, text: string) => {
    // Empty text renders a zero-width space to keep its line; it draws nothing.
    if ((rect.width <= 0 && rect.height <= 0) || !text.replace(/​/g, "")) return;
    // Lines clamped away (max lines) sit below the box.
    if (clipped && (rect.top >= clip.bottom - 0.5 || rect.bottom <= clip.top + 0.5)) return;
    const baseline = rect.top + (rect.height - (metrics.ascent + metrics.descent)) / 2 + metrics.ascent;
    words.push({ text, x: rect.left - origin.x, y: baseline - origin.y, width: rect.width });
  };

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (options.owns && !options.owns(node as Text)) continue;
    const data = (node as Text).data;
    for (const match of data.matchAll(/\S+/g)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      range.setStart(node, start);
      range.setEnd(node, end);
      const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
      const text = transformText(match[0], transform, true);
      if (rects.length <= 1) {
        const rect = rects[0] ?? range.getBoundingClientRect();
        push(rect, text);
        continue;
      }
      // A word broken over lines: one piece per line, by character.
      let piece = "";
      let pieceRect: DOMRect | null = null;
      for (let i = start; i < end; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rect = range.getBoundingClientRect();
        if (pieceRect && Math.abs(rect.top - pieceRect.top) > 1) {
          push(pieceRect, transformText(piece, transform, piece === text.slice(0, piece.length)));
          piece = "";
          pieceRect = null;
        }
        piece += data[i];
        pieceRect = pieceRect
          ? new DOMRect(pieceRect.left, pieceRect.top, rect.right - pieceRect.left, pieceRect.height)
          : rect;
      }
      if (pieceRect) push(pieceRect, transformText(piece, transform, false));
    }
  }

  const letterSpacing = cs.letterSpacing === "normal" ? 0 : px(cs.letterSpacing);
  const strokeWidth = px(cs.getPropertyValue("-webkit-text-stroke-width"));
  const strokeColor = color(cs.getPropertyValue("-webkit-text-stroke-color"));
  const stroke: Stroke | undefined =
    strokeWidth > 0 && strokeColor
      ? { paint: { kind: "color", color: strokeColor }, width: strokeWidth, join: "round" }
      : undefined;

  // Decorations, one line per text line.
  const decorations: Decoration[] = [];
  const kinds = [...new Set([...cs.textDecorationLine.split(/\s+/), ...(options.lines ?? [])])].filter(
    (kind) => kind === "underline" || kind === "overline" || kind === "line-through",
  );
  if (kinds.length && words.length) {
    const decoColor =
      color(cs.textDecorationColor) ?? (fill.kind === "color" ? fill.color : { r: 0, g: 0, b: 0, a: 1 });
    const thicknessValue = cs.textDecorationThickness;
    const thickness = thicknessValue.endsWith("px") ? px(thicknessValue) : Math.max(1, size / 14);
    const offsetValue = cs.textUnderlineOffset;
    const underlineOffset = offsetValue.endsWith("px") ? px(offsetValue) : 0;
    const lines = new Map<number, Word[]>();
    for (const word of words) {
      const key = Math.round(word.y);
      lines.set(key, [...(lines.get(key) ?? []), word]);
    }
    for (const lineWords of lines.values()) {
      const baseline = lineWords[0]?.y ?? 0;
      const x1 = Math.min(...lineWords.map((w) => w.x));
      const x2 = Math.max(...lineWords.map((w) => w.x + w.width)) - letterSpacing;
      for (const kind of kinds) {
        const y =
          kind === "underline"
            ? baseline + Math.max(size * 0.09, thickness) + underlineOffset
            : kind === "overline"
              ? baseline - metrics.ascent + thickness / 2
              : baseline - size * 0.3;
        decorations.push({
          kind: kind as Decoration["kind"],
          y,
          x1,
          x2,
          thickness,
          color: decoColor,
          style: cs.textDecorationStyle,
        });
      }
    }
  }

  const shadow =
    cs.textShadow && cs.textShadow !== "none"
      ? splitList(cs.textShadow).flatMap((part) => {
          const c = /(rgba?\([^)]*\)|color\([^)]*\))/.exec(part);
          const shadowColor = c?.[1] ? parseRgba(c[1]) : null;
          const nums = part
            .replace(c?.[0] ?? "", " ")
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map(px);
          return shadowColor ? [{ x: nums[0] ?? 0, y: nums[1] ?? 0, blur: nums[2] ?? 0, color: shadowColor }] : [];
        })
      : undefined;

  return { kind: "text", font, fill, stroke, letterSpacing, words, decorations, shadow };
}

// ---- SVG nodes ----

function svgShapeData(element: SVGElement): string | null {
  const num = (name: string) => Number.parseFloat(element.getAttribute(name) ?? "0") || 0;
  switch (element.tagName.toLowerCase()) {
    case "path":
      return element.getAttribute("d");
    case "rect": {
      const rx = element.hasAttribute("rx") ? num("rx") : num("ry");
      const ry = element.hasAttribute("ry") ? num("ry") : rx;
      const r: [number, number] = [rx, ry];
      return rectPath(num("x"), num("y"), num("width"), num("height"), rx > 0 ? [r, r, r, r] : undefined);
    }
    case "circle":
    case "ellipse": {
      const cx = num("cx");
      const cy = num("cy");
      const rx = element.tagName.toLowerCase() === "circle" ? num("r") : num("rx");
      const ry = element.tagName.toLowerCase() === "circle" ? num("r") : num("ry");
      return `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
    }
    case "line":
      return `M${num("x1")} ${num("y1")}L${num("x2")} ${num("y2")}`;
    case "polyline":
    case "polygon": {
      const points = (element.getAttribute("points") ?? "")
        .trim()
        .split(/[\s,]+/)
        .map(Number);
      if (points.length < 4) return null;
      let d = `M${points[0]} ${points[1]}`;
      for (let i = 2; i + 1 < points.length; i += 2) d += `L${points[i]} ${points[i + 1]}`;
      return element.tagName.toLowerCase() === "polygon" ? `${d}Z` : d;
    }
    default:
      return null;
  }
}

/** The shapes of an SVG, resolved for PDF. Null when something in it needs a picture (gradients, text, images). */
function svgShapes(svg: SVGSVGElement, origin: { x: number; y: number }): SvgPathShape[] | null {
  const out: SvgPathShape[] = [];
  const elements = svg.querySelectorAll<SVGGraphicsElement>(
    "path, rect, circle, ellipse, line, polyline, polygon, text, image, use, foreignObject",
  );
  for (const element of elements) {
    if (element.closest("defs, clipPath, mask, symbol, marker, pattern")) continue;
    const tag = element.tagName.toLowerCase();
    if (tag === "text" || tag === "image" || tag === "use" || tag === "foreignobject") return null;
    if (element.closest("[clip-path], [mask], [filter]")) return null;
    const d = svgShapeData(element);
    const ctm = element.getScreenCTM();
    if (!d || !ctm) continue;
    const cs = getComputedStyle(element);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    if (cs.fill.startsWith("url(") || cs.stroke.startsWith("url(")) return null;
    let opacity = Number.parseFloat(cs.opacity) || 1;
    for (let parent = element.parentElement; parent && parent !== svg.parentElement; parent = parent.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(parent).opacity) || 1;
    }
    const fillColor = cs.fill === "none" ? null : parseRgba(cs.fill);
    const fillOpacity = Number.parseFloat(cs.fillOpacity) || 0;
    const strokeColor = cs.stroke === "none" ? null : parseRgba(cs.stroke);
    const strokeOpacity = Number.parseFloat(cs.strokeOpacity) || 0;
    const shape: SvgPathShape = {
      d,
      transform: [ctm.a, ctm.b, ctm.c, ctm.d, ctm.e - origin.x, ctm.f - origin.y],
      opacity,
    };
    if (fillColor) shape.fill = { kind: "color", color: { ...fillColor, a: fillColor.a * fillOpacity } };
    if (cs.fillRule === "evenodd") shape.fillRule = "evenodd";
    const width = px(cs.strokeWidth);
    if (strokeColor && width > 0) {
      shape.stroke = {
        paint: { kind: "color", color: { ...strokeColor, a: strokeColor.a * strokeOpacity } },
        width,
        cap: cs.strokeLinecap as Stroke["cap"],
        join: cs.strokeLinejoin as Stroke["join"],
        dash:
          cs.strokeDasharray && cs.strokeDasharray !== "none" ? cs.strokeDasharray.split(/[\s,]+/).map(px) : undefined,
      };
    }
    out.push(shape);
  }
  return out;
}

// ---- The walk ----

type Context = {
  /** The copy being exported, for pictures of what lies behind a layer. */
  root: HTMLElement;
  origin: { x: number; y: number };
  options: Required<ExtractOptions>;
  fonts: Extracted["fonts"];
  tasks: Promise<void>[];
  /** Layer names by node id, for readable SVG output. */
  names: Map<string, string>;
};

function box(element: Element, origin: { x: number; y: number }): Box {
  const rect = element.getBoundingClientRect();
  return { x: rect.left - origin.x, y: rect.top - origin.y, width: rect.width, height: rect.height };
}

function backgroundItems(
  element: HTMLElement,
  cs: CSSStyleDeclaration,
  b: Box,
  r: Radii | undefined,
  ctx: Context,
  textClip: boolean,
): SceneItem[] {
  const items: SceneItem[] = [];
  const shape: Shape = { kind: "rect", ...b, radii: r };
  const bg = color(cs.backgroundColor);
  if (bg && !textClip) items.push({ kind: "shape", shape, fill: { kind: "color", color: bg } });
  const layers = cs.backgroundImage && cs.backgroundImage !== "none" ? splitList(cs.backgroundImage) : [];
  const sizes = splitList(cs.backgroundSize);
  const positions = splitList(cs.backgroundPosition);
  // The first layer is on top, so they are painted last to first.
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i] as string;
    if (textClip) continue;
    const gradient = gradientPaint(layer, b);
    if (gradient) {
      items.push({ kind: "shape", shape, fill: gradient });
      continue;
    }
    if (layer.startsWith("conic-gradient") || layer.startsWith("repeating-")) {
      const href = conicPicture(layer, b, ctx.options.rasterScale);
      if (href) items.push({ kind: "image", href, ...b, clip: shape });
      continue;
    }
    const url = /^url\(["']?(.*?)["']?\)$/.exec(layer)?.[1];
    if (!url) continue;
    const slot: SceneItem & { kind: "image" } = {
      kind: "image",
      href: "",
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      clip: shape,
    };
    items.push(slot);
    ctx.tasks.push(
      loadImage(url).then((image) => {
        if (!image) return;
        const place = placeImage(image, b, sizes[i] ?? sizes[0] ?? "auto", positions[i] ?? positions[0] ?? "0% 0%");
        Object.assign(slot, { href: image.href, ...place });
      }),
    );
  }
  void element;
  return items;
}

function borderItems(cs: CSSStyleDeclaration, b: Box, r: Radii | undefined): SceneItem[] {
  const widths = [px(cs.borderTopWidth), px(cs.borderRightWidth), px(cs.borderBottomWidth), px(cs.borderLeftWidth)];
  const styles = [cs.borderTopStyle, cs.borderRightStyle, cs.borderBottomStyle, cs.borderLeftStyle];
  const colors = [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor].map(color);
  const visible = widths.map((w, i) => w > 0 && styles[i] !== "none" && styles[i] !== "hidden" && !!colors[i]);
  if (!visible.some(Boolean)) return [];
  const uniform =
    visible.every(Boolean) &&
    widths.every((w) => w === widths[0]) &&
    styles.every((s) => s === styles[0]) &&
    colors.every(
      (c) => c && colors[0] && c.r === colors[0].r && c.g === colors[0].g && c.b === colors[0].b && c.a === colors[0].a,
    );
  if (uniform && colors[0]) {
    const w = widths[0] as number;
    const style = styles[0];
    // A stroke along the middle of the border, so it covers exactly the border area.
    return [
      {
        kind: "shape",
        shape: {
          kind: "rect",
          x: b.x + w / 2,
          y: b.y + w / 2,
          width: b.width - w,
          height: b.height - w,
          radii: insetRadii(r, w / 2, w / 2, w / 2, w / 2),
        },
        stroke: {
          paint: { kind: "color", color: colors[0] },
          width: w,
          dash: style === "dashed" ? [w * 2, w] : style === "dotted" ? [0.01, w * 2] : undefined,
          cap: style === "dotted" ? "round" : "butt",
        },
      },
    ];
  }
  // Mixed sides: each side is the band between the outer edge and the inner edge.
  const [t, rr, bb, l] = widths as [number, number, number, number];
  const outer = rectPath(b.x, b.y, b.width, b.height, r);
  const items: SceneItem[] = [];
  const inner = rectPath(b.x + l, b.y + t, b.width - l - rr, b.height - t - bb, insetRadii(r, t, rr, bb, l));
  const sides: Box[] = [
    { x: b.x, y: b.y, width: b.width, height: t },
    { x: b.x + b.width - rr, y: b.y, width: rr, height: b.height },
    { x: b.x, y: b.y + b.height - bb, width: b.width, height: bb },
    { x: b.x, y: b.y, width: l, height: b.height },
  ];
  sides.forEach((side, i) => {
    const c = colors[i];
    if (!visible[i] || !c) return;
    items.push({
      kind: "group",
      clip: { kind: "rect", ...side },
      children: [
        {
          kind: "shape",
          shape: { kind: "path", d: `${outer} ${inner}`, evenOdd: true },
          fill: { kind: "color", color: c },
        },
      ],
    });
  });
  return items;
}

function outlineItem(cs: CSSStyleDeclaration, b: Box, r: Radii | undefined): SceneItem | null {
  const width = px(cs.outlineWidth);
  const c = color(cs.outlineColor);
  if (width <= 0 || !c || cs.outlineStyle === "none") return null;
  const grow = px(cs.outlineOffset) + width / 2;
  const style = cs.outlineStyle;
  return {
    kind: "shape",
    shape: {
      kind: "rect",
      x: b.x - grow,
      y: b.y - grow,
      width: b.width + grow * 2,
      height: b.height + grow * 2,
      radii: r ? insetRadii(r, -grow, -grow, -grow, -grow) : undefined,
    },
    stroke: {
      paint: { kind: "color", color: c },
      width,
      dash: style === "dashed" ? [width * 2, width] : style === "dotted" ? [0.01, width * 2] : undefined,
      cap: style === "dotted" ? "round" : "butt",
    },
  };
}

function walk(element: HTMLElement, ctx: Context): SceneItem | null {
  const cs = getComputedStyle(element);
  if (cs.display === "none") return null;
  const b = box(element, ctx.origin);
  // Real 3D can't be vectors: a perspective of the layer's own, or a camera or a shared 3D space over layers that
  // leave the plane. That subtree becomes one picture, drawn by the browser. A tilt under no camera flattens to an
  // exact 2D matrix (readMatrix), so it stays vector, as flat turns and flips do.
  const own = matrixDepth(element.dataset.exportTransform ?? "");
  if (own?.back && cs.backfaceVisibility === "hidden") return null;
  const holds3d =
    (cs.perspective !== "none" || cs.transformStyle === "preserve-3d") &&
    element.querySelector("[data-export-depth]") !== null;
  if (own?.projective || holds3d) return raster3d(element, b, ctx, !!own?.projective);
  const r = radii(cs, b.width, b.height);
  const children: SceneItem[] = [];
  const visible = cs.visibility !== "hidden";
  const kind = element.querySelector(":scope > svg")
    ? "svg"
    : element.querySelector(":scope > [data-node-id]")
      ? "frame"
      : "leaf";
  const textClip = cs.getPropertyValue("-webkit-background-clip") === "text" || cs.backgroundClip === "text";

  if (visible) {
    const shadows = parseBoxShadows(cs.boxShadow);
    for (const shadow of shadows.filter((s) => !s.inset)) {
      const picture = shadowPicture(shadow, b, r, ctx.options.rasterScale);
      if (picture) children.push(picture);
    }
    const backdrop = cs.getPropertyValue("backdrop-filter");
    if (backdrop && backdrop !== "none" && element !== ctx.root)
      children.push(backdropPicture(element, backdrop, b, r, ctx));
    children.push(...backgroundItems(element, cs, b, r, ctx, textClip));
    // Shader and video fills and embeds (frozen to pictures by freezeShaderLayers, freezeVideoLayers and
    // freezeEmbedLayers, a video's already fitted to the box) and the overlays of fills stacked over each, in the
    // DOM's order, which is the fill stack's.
    const inner = insetRadii(
      r,
      px(cs.borderTopWidth),
      px(cs.borderRightWidth),
      px(cs.borderBottomWidth),
      px(cs.borderLeftWidth),
    );
    for (const layer of Array.from(
      element.querySelectorAll<HTMLElement>(
        ":scope > img[data-shader-layer], :scope > [data-shader-overlay], :scope > img[data-video-layer], :scope > [data-video-overlay], :scope > img[data-embed-layer]",
      ),
    )) {
      const area = box(layer, ctx.origin);
      if (layer instanceof HTMLImageElement) {
        if (layer.src)
          children.push({ kind: "image", href: layer.src, ...area, clip: { kind: "rect", ...area, radii: inner } });
      } else children.push(...backgroundItems(layer, getComputedStyle(layer), area, inner, ctx, false));
    }
    for (const shadow of shadows.filter((s) => s.inset)) {
      const inner = {
        x: b.x + px(cs.borderLeftWidth),
        y: b.y + px(cs.borderTopWidth),
        width: b.width - px(cs.borderLeftWidth) - px(cs.borderRightWidth),
        height: b.height - px(cs.borderTopWidth) - px(cs.borderBottomWidth),
      };
      const picture = insetShadowPicture(
        shadow,
        inner,
        insetRadii(r, px(cs.borderTopWidth), px(cs.borderRightWidth), px(cs.borderBottomWidth), px(cs.borderLeftWidth)),
        ctx.options.rasterScale,
      );
      if (picture) children.push(picture);
    }
    children.push(...borderItems(cs, b, r));
  }

  const content: SceneItem[] = [];
  if (kind === "svg") {
    const svg = element.querySelector<SVGSVGElement>(":scope > svg");
    if (svg && visible) {
      const svgBox = box(svg, ctx.origin);
      // currentColor (library icons draw in it) follows the layer's CSS colour, often a token; outside the canvas
      // that colour is gone, so the markup carries it as SVG's own color attribute.
      const copy = svg.cloneNode(true) as SVGSVGElement;
      copy.setAttribute("color", getComputedStyle(svg).color);
      const markup = new XMLSerializer().serializeToString(copy);
      const paths = svgShapes(svg, ctx.origin);
      const item: SceneItem = { kind: "svg", markup, ...svgBox, paths: paths ?? undefined };
      if (paths || !ctx.options.rasterEffects) content.push(item);
      else {
        // Gradients, text or images inside: the PDF gets a picture, the SVG keeps the markup.
        const slot: SceneItem & { kind: "raster" } = { kind: "raster", href: "", ...svgBox, svg: [item] };
        content.push(slot);
        ctx.tasks.push(
          domToPng(svg, { scale: ctx.options.rasterScale, width: svgBox.width, height: svgBox.height }).then((href) => {
            slot.href = href;
          }),
        );
      }
    }
  } else if (kind === "leaf" && element.childNodes.length && visible && !element.querySelector("[data-node-id]")) {
    const fillColor = color(cs.color);
    let fill: Paint | null = fillColor ? { kind: "color", color: fillColor } : null;
    if (textClip) {
      const layer = splitList(cs.backgroundImage)[0];
      fill = (layer && gradientPaint(layer, b)) || fill;
    }
    // Formatted runs (spans, @straye/doc rich-text.ts) are text items of their own, each in its own font and colour,
    // over its highlight. Pieces go in reading order, so the PDF's text layer reads (and searches) as the text does.
    // Text with lists is a row per paragraph with its marker as text (@straye/doc canvasLines): every text node, in
    // order, goes with the run span or marker it sits in, else with the layer.
    const runs = element.querySelector(":scope > [data-run], :scope > [data-line]");
    const pieces: { group: HTMLElement; nodes: Node[] }[] = [];
    if (runs) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const holder = node.parentElement?.closest<HTMLElement>("[data-run], [data-marker]");
        const group = holder && element.contains(holder) ? holder : element;
        const last = pieces[pieces.length - 1];
        if (last && last.group === group) last.nodes.push(node);
        else pieces.push({ group, nodes: [node] });
      }
    } else pieces.push({ group: element, nodes: [] });
    const layerLines = cs.textDecorationLine.split(/\s+/);
    for (const { group, nodes } of pieces) {
      const own = group === element ? cs : getComputedStyle(group);
      const runColor = color(own.color);
      const groupFill: Paint | null = textClip ? fill : runColor ? { kind: "color", color: runColor } : null;
      if (group !== element) {
        const highlight = color(own.backgroundColor);
        if (highlight)
          for (const rect of Array.from(group.getClientRects()))
            content.push({
              kind: "shape",
              shape: {
                kind: "rect",
                x: rect.left - ctx.origin.x,
                y: rect.top - ctx.origin.y,
                width: rect.width,
                height: rect.height,
              },
              fill: { kind: "color", color: highlight },
            });
      }
      if (!groupFill && px(own.getPropertyValue("-webkit-text-stroke-width")) <= 0) continue;
      const text = textItem(group, own, ctx.origin, groupFill ?? { kind: "color", color: { r: 0, g: 0, b: 0, a: 0 } }, {
        clip: element,
        owns: runs ? (node) => nodes.includes(node) : undefined,
        lines: group === element ? undefined : layerLines,
      });
      if (!text.words.length) continue;
      content.push(text);
      const key = `${text.font.face}|${text.font.weight}|${text.font.style}`;
      const entry = ctx.fonts.get(key) ?? {
        face: text.font.face,
        weight: text.font.weight,
        style: text.font.style,
        text: "",
      };
      entry.text += text.words.map((word) => word.text).join("");
      ctx.fonts.set(key, entry);
    }
  }
  for (const child of Array.from(element.children)) {
    if (!(child instanceof HTMLElement) || !child.dataset.nodeId) continue;
    const item = walk(child, ctx);
    if (item) content.push(item);
  }

  if (content.length) {
    const clips =
      cs.overflow === "hidden" || cs.overflow === "clip" || cs.overflowX === "hidden" || cs.overflowX === "clip";
    if (clips && kind !== "leaf") {
      const bl = px(cs.borderLeftWidth);
      const bt = px(cs.borderTopWidth);
      const br = px(cs.borderRightWidth);
      const bb = px(cs.borderBottomWidth);
      children.push({
        kind: "group",
        clip: {
          kind: "rect",
          x: b.x + bl,
          y: b.y + bt,
          width: b.width - bl - br,
          height: b.height - bt - bb,
          radii: insetRadii(r, bt, br, bb, bl),
        },
        children: content,
      });
    } else children.push(...content);
  }
  const outline = visible ? outlineItem(cs, b, r) : null;
  if (outline) children.push(outline);

  const group: SceneItem & { kind: "group" } = {
    kind: "group",
    children,
    name: ctx.names.get(element.dataset.nodeId ?? ""),
  };
  const matrix = readMatrix(element.dataset.exportTransform ?? "");
  if (matrix) {
    const [ox = 0, oy = 0] = (element.dataset.exportOrigin ?? "0 0").split(" ").map(px);
    const cx = b.x + ox;
    const cy = b.y + oy;
    group.transform = multiply(multiply(translate(cx, cy), matrix), translate(-cx, -cy));
  }
  const opacity = Number.parseFloat(cs.opacity);
  if (opacity < 1) group.opacity = opacity;
  if (cs.mixBlendMode && cs.mixBlendMode !== "normal") group.blend = cs.mixBlendMode;
  if (cs.filter && cs.filter !== "none") {
    group.filter = cs.filter;
    if (ctx.options.rasterEffects) {
      // PDF has no filters: the node is drawn as the browser draws it.
      const slot: SceneItem & { kind: "raster" } = { kind: "raster", href: "", ...b, svg: [group] };
      ctx.tasks.push(
        domToPng(element, { scale: ctx.options.rasterScale, width: b.width, height: b.height }).then((href) => {
          slot.href = href;
        }),
      );
      if (group.transform) return { kind: "group", transform: group.transform, children: [slot] };
      return slot;
    }
  }
  return group;
}

/**
 * Paints the layers of each frame that keeps nested layers 3D back to front. The picture is drawn through an SVG
 * foreignObject, which keeps every layer's projection but not the browser's depth sorting, so a cube would show its
 * far faces over its near ones. Each such frame's layers get a z-index by how near their centre is to the camera, in
 * the space of the 3D context they share. This works on the export's own copy of the DOM.
 */
function depthSort(element: HTMLElement) {
  const frames = [element, ...Array.from(element.querySelectorAll<HTMLElement>("[data-node-id]"))].filter(
    (node) => getComputedStyle(node).transformStyle === "preserve-3d",
  );
  for (const frame of frames) {
    // The 3D context's root: the nearest frame above that flattens.
    let root: HTMLElement | null = frame.offsetParent as HTMLElement | null;
    while (root && getComputedStyle(root).transformStyle === "preserve-3d")
      root = root.offsetParent as HTMLElement | null;
    const layers = Array.from(frame.children).filter(
      (child): child is HTMLElement => child instanceof HTMLElement && !!child.dataset.nodeId,
    );
    const depth = (layer: HTMLElement) => {
      let matrix = new DOMMatrix();
      let current: HTMLElement | null = layer;
      while (current && current !== root) {
        const parent = current.offsetParent as HTMLElement | null;
        matrix = new DOMMatrix()
          .translate(current.offsetLeft + (parent?.clientLeft ?? 0), current.offsetTop + (parent?.clientTop ?? 0))
          .multiply(ownMatrix(current))
          .multiply(matrix);
        current = parent;
      }
      return matrix.transformPoint(new DOMPoint(layer.offsetWidth / 2, layer.offsetHeight / 2, 0, 1)).z;
    };
    const sorted = layers.map((layer) => ({ layer, z: depth(layer) })).sort((a, b) => a.z - b.z);
    sorted.forEach(({ layer }, i) => {
      if (getComputedStyle(layer).position === "static") layer.style.position = "relative";
      layer.style.zIndex = String(i + 1);
    });
  }
}

/**
 * A subtree drawn in 3D, as one high-DPI picture in the vector file. Its layers get their transforms back (they were
 * lifted to measure layout boxes), the picture covers everything they project to, and the browser draws it through
 * modern-screenshot, which keeps each layer's computed styles. A transform of the layer's own goes into the picture
 * when it is projective (`ownInPicture`); an affine one stays the group's matrix, as for any layer.
 */
function raster3d(element: HTMLElement, b: Box, ctx: Context, ownInPicture: boolean): SceneItem {
  const own = element.dataset.exportTransform ?? "";
  const inner = Array.from(element.querySelectorAll<HTMLElement>("[data-node-id]"));
  for (const node of inner) if (node.dataset.exportTransform) node.style.transform = node.dataset.exportTransform;
  if (ownInPicture) element.style.transform = own;
  depthSort(element);
  // What it draws over: its projected box with its own transform, else its layout box, and wherever its layers
  // project to unless it clips them.
  let area: Box = ownInPicture ? box(element, ctx.origin) : b;
  const clips = ["hidden", "clip"].includes(getComputedStyle(element).overflow);
  if (!clips) {
    for (const node of inner) {
      const r = box(node, ctx.origin);
      if (!r.width && !r.height) continue;
      const x = Math.min(area.x, r.x);
      const y = Math.min(area.y, r.y);
      area = {
        x,
        y,
        width: Math.max(area.x + area.width, r.x + r.width) - x,
        height: Math.max(area.y + area.height, r.y + r.height) - y,
      };
    }
  }
  element.style.transform = "none";
  const slot: SceneItem & { kind: "raster" } = { kind: "raster", href: "", ...area };
  // The picture's corner is the area's; the layer's layout box sits inside it at this offset.
  const dx = b.x - area.x;
  const dy = b.y - area.y;
  const moved = `translate(${dx}px, ${dy}px)${ownInPicture && own ? ` ${own}` : ""}`;
  ctx.tasks.push(
    domToPng(element, {
      scale: ctx.options.rasterScale,
      width: area.width,
      height: area.height,
      style: { transform: moved, margin: "0", left: "0", top: "0", position: "relative" },
    })
      .then((href) => {
        slot.href = href;
      })
      .catch(() => {
        // The browser couldn't draw it: the export goes without this subtree rather than failing.
      }),
  );
  const group: SceneItem & { kind: "group" } = {
    kind: "group",
    children: [slot],
    name: ctx.names.get(element.dataset.nodeId ?? ""),
  };
  const matrix = ownInPicture ? null : readMatrix(own);
  if (matrix) {
    const [ox = 0, oy = 0] = (element.dataset.exportOrigin ?? "0 0").split(" ").map(px);
    group.transform = multiply(multiply(translate(b.x + ox, b.y + oy), matrix), translate(-b.x - ox, -b.y - oy));
  }
  return group;
}

/**
 * Measures a node into a Scene. Every node's transform is lifted off first (and remembered), so the boxes read
 * are layout boxes; the scene puts the transforms back as matrices.
 */
export async function extractScene(store: EditorStore, id: string, options: ExtractOptions = {}): Promise<Extracted> {
  // Its artboard may be off screen and so not mounted (canvas/board-plan.ts): it is mounted while this reads it.
  const release = await store.mounted([id]);
  try {
    return await extractSceneMounted(store, id, options);
  } finally {
    release();
  }
}

async function extractSceneMounted(store: EditorStore, id: string, options: ExtractOptions = {}): Promise<Extracted> {
  await document.fonts?.ready;
  const node = store.node(id);
  const { copy, dispose } = isolate(store, id);
  try {
    // Animations at their poster frame, held in the copy's styles and folded into its transforms, so the boxes and
    // matrices read below are that frame's (@straye/doc motion-freeze.ts).
    freezeAnimations(copy);
    bakeAnimations(copy);
    // Shader fills as pictures of their current frame (a cloned canvas is blank), at the effects' density.
    const original = store.elements.get(id);
    if (original) await freezeShaderLayers(original, copy, options.rasterScale ?? 2);
    if (original) await freezeVideoLayers(original, copy, options.rasterScale ?? 2);
    if (original) await freezeEmbedLayers(original, copy, options.rasterScale ?? 2);
    const all = [copy, ...Array.from(copy.querySelectorAll<HTMLElement>("[data-node-id]"))];
    for (const element of all) {
      const cs = getComputedStyle(element);
      if (element !== copy && cs.transform && cs.transform !== "none") {
        element.dataset.exportTransform = cs.transform;
        element.dataset.exportOrigin = cs.transformOrigin;
        // Leaves the plane: a camera or a 3D space above it makes that subtree a picture (raster3d).
        if (matrixDepth(cs.transform)) element.dataset.exportDepth = "";
      }
      element.style.transform = "none";
    }
    const rect = copy.getBoundingClientRect();
    const ctx: Context = {
      root: copy,
      origin: { x: rect.left, y: rect.top },
      options: { rasterEffects: options.rasterEffects ?? false, rasterScale: options.rasterScale ?? 2 },
      fonts: new Map(),
      tasks: [],
      names: new Map(
        all.map((element) => [element.dataset.nodeId ?? "", store.node(element.dataset.nodeId)?.name ?? ""]),
      ),
    };
    const root = walk(copy, ctx);
    await Promise.all(ctx.tasks);
    const scene: Scene = {
      width: rect.width,
      height: rect.height,
      name: node?.name ?? "Export",
      items: root ? [root] : [],
    };
    return { scene, fonts: ctx.fonts };
  } finally {
    dispose();
  }
}

export { blobToDataUrl };
