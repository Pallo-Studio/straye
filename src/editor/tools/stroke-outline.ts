import { paths, setSvgPathAttrs, setSvgPathD, shapesToPaths, svgPaths } from "@straye/doc";

// Outline stroke: a stroke as the filled shape it paints, the way SVG draws it. Joins and caps come from
// paperjs-offset (MIT); dashes are cut here along the path's length, each dash outlined with its caps, and the
// pieces merged. Basic shapes are paths first, and paint properties inherit from groups and the root as SVG says.

export type StrokeStyle = {
  width: number;
  join: "miter" | "round" | "bevel";
  cap: "butt" | "round" | "square";
  limit: number;
  /** Dash and gap lengths, already doubled when an odd list was given; null for a solid stroke. */
  dash: number[] | null;
  dashOffset: number;
};

const length = (value: string | undefined): number | null => {
  if (value === undefined) return null;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : null;
};

/** The SVG dash list as drawn: an odd list repeats once; nothing to dash when all lengths are zero or one is negative. */
export function dashPattern(value: string | undefined): number[] | null {
  if (!value || value.trim() === "none") return null;
  const parts = value
    .trim()
    .split(/[\s,]+/)
    .map((part) => Number.parseFloat(part));
  if (!parts.length || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const pattern = parts.length % 2 ? [...parts, ...parts] : parts;
  return pattern.reduce((sum, n) => sum + n, 0) > 0 ? pattern : null;
}

/** A shape's stroke from its paint properties (inherited ones included), or null when it has none to outline. */
export function strokeStyleOf(paint: Record<string, string>): StrokeStyle | null {
  const stroke = paint.stroke;
  if (!stroke || stroke === "none" || stroke === "transparent") return null;
  const width = length(paint["stroke-width"]) ?? 1;
  if (!(width > 0)) return null;
  const join = paint["stroke-linejoin"];
  const cap = paint["stroke-linecap"];
  return {
    width,
    join: join === "round" || join === "bevel" ? join : "miter",
    cap: cap === "round" || cap === "square" ? cap : "butt",
    limit: length(paint["stroke-miterlimit"]) ?? 4,
    dash: dashPattern(paint["stroke-dasharray"]),
    dashOffset: length(paint["stroke-dashoffset"]) ?? 0,
  };
}

/**
 * The stretches of a path of `total` length a dash pattern paints, from `offset` into the pattern as SVG does.
 * A zero-length dash comes back as a point (start equals end), which caps still draw.
 */
export function dashIntervals(total: number, pattern: number[], offset: number): [number, number][] {
  const period = pattern.reduce((sum, n) => sum + n, 0);
  const out: [number, number][] = [];
  let at = -(((offset % period) + period) % period);
  let i = 0;
  let guard = 0;
  while (at < total && guard++ < 100000) {
    const step = pattern[i % pattern.length] as number;
    const end = at + step;
    if (i % 2 === 0 && end >= 0) {
      const from = Math.max(at, 0);
      const to = Math.min(end, total);
      if (to > from || (step === 0 && at >= 0)) out.push([from, to]);
    }
    at = end;
    i++;
  }
  return out;
}

type Paper = typeof import("paper");
type OffsetStroke = typeof import("paperjs-offset").offsetStroke;

let loaded: Promise<{ paper: Paper; offsetStroke: OffsetStroke }> | null = null;

/** paper.js and paperjs-offset, once. The same "paper" paperjs-offset imports (it checks instanceof). */
function engine() {
  loaded ??= Promise.all([import("paper"), import("paperjs-offset")]).then(([module, offset]) => {
    const paper = (module as unknown as { default?: Paper }).default ?? (module as unknown as Paper);
    if (!paper.project) {
      paper.setup(new paper.Size(1, 1));
      paper.view.autoUpdate = false;
      paper.settings.insertItems = false;
    }
    return { paper, offsetStroke: offset.offsetStroke };
  });
  return loaded;
}

/** A stroke of `style` along the path data `d`, as the path data of the filled shape it paints. Null for nothing. */
export async function outlineStroke(d: string, style: StrokeStyle): Promise<string | null> {
  const { paper, offsetStroke } = await engine();
  const half = style.width / 2;
  const item = paper.PathItem.create(d);
  const subpaths = (item instanceof paper.CompoundPath ? [...item.children] : [item]) as paper.Path[];
  const shapes: paper.PathItem[] = [];

  const dot = (point: paper.Point, tangent: paper.Point) => {
    if (style.cap === "round") shapes.push(new paper.Path.Circle(point, half));
    else if (style.cap === "square") {
      const square = new paper.Path.Rectangle(point.subtract(half), new paper.Size(style.width, style.width));
      square.rotate(tangent.angle, point);
      shapes.push(square);
    }
  };
  const open = (piece: paper.Path) => {
    if (piece.length < 1e-6) {
      dot(piece.firstSegment.point, piece.getTangentAt(0) ?? new paper.Point(1, 0));
      return;
    }
    let cap: "butt" | "round" = style.cap === "round" ? "round" : "butt";
    if (style.cap === "square") {
      // Square caps: butt caps on the piece lengthened by half the width along its end tangents.
      const start = piece.getTangentAt(0);
      const end = piece.getTangentAt(piece.length);
      // An open path's outer handles draw nothing, but a cut piece keeps the ones its curve had: cleared, so the
      // added ends are straight.
      piece.firstSegment.handleIn = new paper.Point(0, 0);
      piece.lastSegment.handleOut = new paper.Point(0, 0);
      piece.insert(0, piece.firstSegment.point.subtract(start.multiply(half)));
      piece.add(piece.lastSegment.point.add(end.multiply(half)));
      cap = "butt";
    }
    shapes.push(offsetStroke(piece, half, { join: style.join, cap, limit: style.limit, insert: false }));
  };

  for (const subpath of subpaths) {
    const total = subpath.length;
    if (total < 1e-6) {
      // A zero-length subpath still draws its caps.
      if (subpath.segments.length) dot(subpath.firstSegment.point, new paper.Point(1, 0));
      continue;
    }
    if (!style.dash) {
      if (subpath.closed)
        shapes.push(offsetStroke(subpath, half, { join: style.join, limit: style.limit, insert: false }));
      else open(subpath.clone({ insert: false }) as paper.Path);
      continue;
    }
    // A closed subpath dashes from its start point round to it again, as an open one would.
    const base = subpath.clone({ insert: false }) as paper.Path;
    if (base.closed) base.splitAt(0);
    for (const [from, to] of dashIntervals(total, style.dash, style.dashOffset)) {
      if (to - from < 1e-6) {
        const point = base.getPointAt(Math.min(from, base.length));
        if (point) dot(point, base.getTangentAt(Math.min(from, base.length)) ?? new paper.Point(1, 0));
        continue;
      }
      let piece = base.clone({ insert: false }) as paper.Path;
      if (to < piece.length - 1e-6) piece.splitAt(to);
      if (from > 1e-6) {
        const rest = piece.splitAt(from);
        if (!rest) continue;
        piece = rest as paper.Path;
      }
      open(piece);
    }
  }
  if (!shapes.length) return null;
  let merged = shapes[0] as paper.PathItem;
  for (const shape of shapes.slice(1)) merged = merged.unite(shape, { insert: false });
  return merged.pathData || null;
}

const STROKE_ATTRS = [
  "stroke",
  "stroke-width",
  "stroke-linejoin",
  "stroke-linecap",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
];

/** Whether a path can paint a fill at all: a straight line (a line element) has no inside. */
function enclosesArea(d: string): boolean {
  return paths
    .parsePath(d)
    .some((subpath) => subpath.anchors.length > 2 || subpath.anchors.some((anchor) => anchor.in || anchor.out));
}

/** A style attribute without the declarations named, or null when nothing is left. */
function stripStyle(style: string | undefined, names: string[]): string | null {
  if (!style) return null;
  const kept = style
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part && !names.includes(part.slice(0, part.indexOf(":")).trim().toLowerCase()));
  return kept.length ? kept.join("; ") : null;
}

/**
 * Each stroked shape of an SVG as a filled outline of its stroke, in its own units (its transform and its groups'
 * stay as they are, so the outline is drawn where the stroke was). A fill it had stays, as a copy under it.
 * Returns the markup unchanged when nothing is stroked.
 */
export async function outlineSvgStrokes(source: string): Promise<string> {
  const markup = shapesToPaths(source);
  const list = svgPaths(markup);
  let next = markup;
  let outlined = 0;
  // From the last path back, so the positions of the earlier ones stay valid while the markup grows.
  for (let i = list.length - 1; i >= 0; i--) {
    const path = list[i];
    const style = path ? strokeStyleOf(path.paint) : null;
    if (!path || !style) continue;
    const outline = await outlineStroke(path.d, style);
    if (!outline) continue;
    outlined++;
    const fill = path.paint.fill ?? "black";
    const tag = next.slice(path.start, path.end);
    const closing = !/\/\s*>$/.test(tag);
    next = setSvgPathD(next, i, outline);
    // Written as "none" rather than removed: a stroke on a group or the root would be inherited again. The style
    // attribute loses its stroke and fill declarations, which would beat the attributes.
    next = setSvgPathAttrs(next, i, {
      fill: path.paint.stroke ?? "black",
      // The stroke's opacity, and never a fill opacity inherited from a group, which was the fill's.
      "fill-opacity": path.paint["stroke-opacity"] ?? (path.paint["fill-opacity"] ? "1" : null),
      "fill-rule": "nonzero",
      ...Object.fromEntries(STROKE_ATTRS.map((name) => [name, null])),
      stroke: "none",
      style: stripStyle(path.attrs.style, [...STROKE_ATTRS, "fill", "fill-opacity", "fill-rule"]),
    });
    if (fill !== "none" && fill !== "transparent" && enclosesArea(path.d)) {
      // The fill keeps its own path, drawn under the outlined stroke, self-closing (a closing tag stays with the
      // outlined one).
      const own = closing ? tag.replace(/\s*>$/, "/>") : tag;
      const copy = setSvgPathAttrs(`<svg>${own}</svg>`, 0, {
        stroke: "none",
        style: stripStyle(path.attrs.style, STROKE_ATTRS),
      });
      next = next.slice(0, path.start) + copy.slice("<svg>".length, -"</svg>".length) + next.slice(path.start);
    }
  }
  return outlined ? next : source;
}
