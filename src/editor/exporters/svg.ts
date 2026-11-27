import { escapeAttr, escapeText, setSvgRootAttrs } from "@straye/doc";
import {
  clampRadii,
  cssColor,
  isIdentity,
  num,
  type Paint,
  rectPath,
  type Scene,
  type SceneItem,
  type Shape,
  type Stroke,
} from "./scene";

// Scene to SVG: real vectors for boxes, paths and text, with the fonts embedded as @font-face so the file renders
// the same anywhere a browser engine draws it. Pure, so it runs in tests.

export type SvgOptions = {
  /** @font-face rules (with data: URLs) for the families the scene uses. */
  fontCss?: string;
};

class Defs {
  private count = 0;
  readonly parts: string[] = [];
  id(prefix: string) {
    this.count++;
    return `${prefix}${this.count}`;
  }
  add(markup: string) {
    this.parts.push(markup);
  }
}

function stops(paint: Extract<Paint, { kind: "linear" | "radial" }>) {
  return paint.stops
    .map(
      (stop) =>
        `<stop offset="${num(stop.offset)}" stop-color="${cssColor(stop.color)}"${stop.color.a < 1 ? ` stop-opacity="${num(stop.color.a)}"` : ""}/>`,
    )
    .join("");
}

/** The fill (or stroke) attribute for a paint, adding a gradient to the defs when needed. */
function paintAttrs(paint: Paint | undefined, defs: Defs, kind: "fill" | "stroke"): string {
  if (!paint) return ` ${kind}="none"`;
  if (paint.kind === "color") {
    if (paint.color.a <= 0) return ` ${kind}="none"`;
    return ` ${kind}="${cssColor(paint.color)}"${paint.color.a < 1 ? ` ${kind}-opacity="${num(paint.color.a)}"` : ""}`;
  }
  const id = defs.id("g");
  if (paint.kind === "linear") {
    defs.add(
      `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${num(paint.x1)}" y1="${num(paint.y1)}" x2="${num(paint.x2)}" y2="${num(paint.y2)}">${stops(paint)}</linearGradient>`,
    );
  } else {
    const scale = paint.rx > 0 ? paint.ry / paint.rx : 1;
    const transform =
      Math.abs(scale - 1) > 1e-6
        ? ` gradientTransform="translate(${num(paint.cx)} ${num(paint.cy)}) scale(1 ${num(scale)}) translate(${num(-paint.cx)} ${num(-paint.cy)})"`
        : "";
    defs.add(
      `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${num(paint.cx)}" cy="${num(paint.cy)}" r="${num(paint.rx)}"${transform}>${stops(paint)}</radialGradient>`,
    );
  }
  return ` ${kind}="url(#${id})"`;
}

function strokeAttrs(stroke: Stroke | undefined, defs: Defs): string {
  if (!stroke) return "";
  let out = paintAttrs(stroke.paint, defs, "stroke");
  out += ` stroke-width="${num(stroke.width)}"`;
  if (stroke.dash?.length) out += ` stroke-dasharray="${stroke.dash.map(num).join(" ")}"`;
  if (stroke.cap && stroke.cap !== "butt") out += ` stroke-linecap="${stroke.cap}"`;
  if (stroke.join && stroke.join !== "miter") out += ` stroke-linejoin="${stroke.join}"`;
  return out;
}

function shapeElement(shape: Shape, attrs: string): string {
  if (shape.kind === "path") return `<path d="${shape.d}"${shape.evenOdd ? ' fill-rule="evenodd"' : ""}${attrs}/>`;
  const { x, y, width, height, radii } = shape;
  const uniform =
    !radii || radii.every(([h, v]) => h === radii[0][0] && v === radii[0][1]) ? (radii?.[0] ?? [0, 0]) : null;
  if (uniform) {
    // CSS scales every radius by one factor when they don't fit (a 999px pill); SVG clamps rx and ry apart, which
    // turns a pill into an ellipse. So the radii are scaled the CSS way first.
    const [rx, ry] = clampRadii(width, height, radii)?.[0] ?? [0, 0];
    const r = rx > 0 && ry > 0 ? ` rx="${num(rx)}" ry="${num(ry)}"` : "";
    return `<rect x="${num(x)}" y="${num(y)}" width="${num(width)}" height="${num(height)}"${r}${attrs}/>`;
  }
  return `<path d="${rectPath(x, y, width, height, radii)}"${attrs}/>`;
}

function clipAttr(shape: Shape | undefined, defs: Defs): string {
  if (!shape) return "";
  const id = defs.id("c");
  defs.add(`<clipPath id="${id}">${shapeElement(shape, "")}</clipPath>`);
  return ` clip-path="url(#${id})"`;
}

/** CSS filters: blur() becomes a native SVG filter (viewers that ignore CSS still blur); the rest stay CSS. */
function filterAttrs(filter: string | undefined, defs: Defs): { attr: string; style: string } {
  if (!filter) return { attr: "", style: "" };
  const blur = /^blur\(\s*([\d.]+)px\s*\)$/.exec(filter.trim());
  if (blur) {
    const id = defs.id("f");
    defs.add(
      `<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${num(Number(blur[1]))}"/></filter>`,
    );
    return { attr: ` filter="url(#${id})"`, style: "" };
  }
  return { attr: "", style: `filter:${filter};` };
}

const safeId = (name: string) =>
  name
    .replace(/[^\w-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

function item(node: SceneItem, defs: Defs, depth: number): string {
  const pad = "  ".repeat(depth);
  switch (node.kind) {
    case "group": {
      const inner = node.children.map((child) => item(child, defs, depth + 1)).filter(Boolean);
      if (!inner.length) return "";
      let attrs = "";
      if (node.name) attrs += ` data-name="${escapeAttr(node.name)}"`;
      if (!isIdentity(node.transform) && node.transform)
        attrs += ` transform="matrix(${node.transform.map(num).join(" ")})"`;
      if (node.opacity !== undefined && node.opacity < 1) attrs += ` opacity="${num(node.opacity)}"`;
      const filter = filterAttrs(node.filter, defs);
      attrs += filter.attr;
      let style = filter.style;
      if (node.blend && node.blend !== "normal") style += `mix-blend-mode:${node.blend};`;
      if (style) attrs += ` style="${escapeAttr(style)}"`;
      attrs += clipAttr(node.clip, defs);
      return `${pad}<g${attrs}>\n${inner.join("\n")}\n${pad}</g>`;
    }
    case "shape": {
      if (!node.fill && !node.stroke) return "";
      return pad + shapeElement(node.shape, paintAttrs(node.fill, defs, "fill") + strokeAttrs(node.stroke, defs));
    }
    case "image": {
      const clip = clipAttr(node.clip, defs);
      const image = `<image href="${escapeAttr(node.href)}" x="${num(node.x)}" y="${num(node.y)}" width="${num(node.width)}" height="${num(node.height)}" preserveAspectRatio="none"/>`;
      return clip ? `${pad}<g${clip}>${image}</g>` : pad + image;
    }
    case "text": {
      if (!node.words.length && !node.decorations.length) return "";
      const { font } = node;
      let attrs = ` font-family="${escapeAttr(font.family)}" font-size="${num(font.size)}"`;
      if (font.weight !== 400) attrs += ` font-weight="${font.weight}"`;
      if (font.style === "italic") attrs += ` font-style="italic"`;
      if (node.letterSpacing) attrs += ` letter-spacing="${num(node.letterSpacing)}"`;
      attrs += paintAttrs(node.fill, defs, "fill") + strokeAttrs(node.stroke, defs);
      if (node.shadow?.length) {
        const id = defs.id("s");
        const drops = node.shadow
          .map(
            (s) =>
              `<feDropShadow dx="${num(s.x)}" dy="${num(s.y)}" stdDeviation="${num(s.blur / 2)}" flood-color="${cssColor(s.color)}" flood-opacity="${num(s.color.a)}"/>`,
          )
          .join("");
        defs.add(`<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%">${drops}</filter>`);
        attrs += ` filter="url(#${id})"`;
      }
      const spans = node.words
        .map((word) => `<tspan x="${num(word.x)}" y="${num(word.y)}">${escapeText(word.text)}</tspan>`)
        .join("");
      const lines = node.decorations.map((line) => decoration(line, defs)).join("");
      return `${pad}<text xml:space="preserve"${attrs}>${spans}</text>${lines}`;
    }
    case "svg": {
      const markup = setSvgRootAttrs(node.markup.trim(), {
        x: num(node.x),
        y: num(node.y),
        width: num(node.width),
        height: num(node.height),
      });
      return pad + markup;
    }
    case "raster": {
      if (node.svg) return node.svg.map((child) => item(child, defs, depth)).join("\n");
      if (!node.href) return "";
      return `${pad}<image href="${escapeAttr(node.href)}" x="${num(node.x)}" y="${num(node.y)}" width="${num(node.width)}" height="${num(node.height)}" preserveAspectRatio="none"/>`;
    }
  }
}

function decoration(line: Extract<SceneItem, { kind: "text" }>["decorations"][number], defs: Defs): string {
  const paint = paintAttrs({ kind: "color", color: line.color }, defs, "stroke");
  if (line.style === "wavy") {
    // A sine-like wave two thicknesses tall, one wavelength every 4 thicknesses.
    const amplitude = Math.max(1, line.thickness);
    const step = amplitude * 2;
    let d = `M${num(line.x1)} ${num(line.y)}`;
    let up = true;
    for (let x = line.x1; x < line.x2; x += step) {
      d += ` Q${num(x + step / 2)} ${num(line.y + (up ? -amplitude : amplitude))} ${num(Math.min(x + step, line.x2))} ${num(line.y)}`;
      up = !up;
    }
    return `<path d="${d}" fill="none"${paint} stroke-width="${num(line.thickness)}"/>`;
  }
  const dash =
    line.style === "dashed"
      ? ` stroke-dasharray="${num(line.thickness * 3)} ${num(line.thickness * 2)}"`
      : line.style === "dotted"
        ? ` stroke-dasharray="${num(line.thickness)} ${num(line.thickness)}"`
        : "";
  const double =
    line.style === "double"
      ? `<line x1="${num(line.x1)}" y1="${num(line.y + line.thickness * 2)}" x2="${num(line.x2)}" y2="${num(line.y + line.thickness * 2)}"${paint} stroke-width="${num(line.thickness)}"/>`
      : "";
  return `<line x1="${num(line.x1)}" y1="${num(line.y)}" x2="${num(line.x2)}" y2="${num(line.y)}"${paint} stroke-width="${num(line.thickness)}"${dash}/>${double}`;
}

export function sceneToSvg(scene: Scene, options: SvgOptions = {}): string {
  const defs = new Defs();
  const body: string[] = [];
  if (scene.background && scene.background.a > 0) {
    body.push(
      `  <rect width="${num(scene.width)}" height="${num(scene.height)}"${paintAttrs({ kind: "color", color: scene.background }, defs, "fill")}/>`,
    );
  }
  for (const child of scene.items) {
    const out = item(child, defs, 1);
    if (out) body.push(out);
  }
  const style = options.fontCss?.trim() ? `<style>${options.fontCss.replace(/<\/style/gi, "<\\/style")}</style>` : "";
  const defsBlock = style || defs.parts.length ? `  <defs>${style}${defs.parts.join("")}</defs>\n` : "";
  const id = safeId(scene.name);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${num(scene.width)}" height="${num(scene.height)}" viewBox="0 0 ${num(scene.width)} ${num(scene.height)}" fill="none"${id ? ` id="${id}"` : ""}>\n` +
    defsBlock +
    body.join("\n") +
    "\n</svg>\n"
  );
}
