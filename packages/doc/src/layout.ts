import type { Constraint, Constraints, LayoutGuide } from "./types";

// Design-time layout rules that live beside the CSS: constraints (how a placed child follows its frame when the
// frame is resized) and layout guides (columns, rows and grids drawn over a frame). Pure, so the editor, the MCP
// server and tests share them.

export type Box = { left: number; top: number; width: number; height: number };
export type Size = { width: number; height: number };

function axis(
  constraint: Constraint,
  start: number,
  length: number,
  before: number,
  after: number,
): { start: number; length: number } {
  const delta = after - before;
  switch (constraint) {
    case "end":
      return { start: start + delta, length };
    case "both":
      return { start, length: Math.max(0, length + delta) };
    case "center":
      return { start: start + delta / 2, length };
    case "scale": {
      const ratio = before > 0 ? after / before : 1;
      return { start: start * ratio, length: length * ratio };
    }
    default:
      return { start, length };
  }
}

/** Where a child placed at `box` goes when its frame changes from `before` to `after`. */
export function constrain(box: Box, constraints: Constraints | undefined, before: Size, after: Size): Box {
  const c = constraints ?? { horizontal: "start", vertical: "start" };
  const h = axis(c.horizontal, box.left, box.width, before.width, after.width);
  const v = axis(c.vertical, box.top, box.height, before.height, after.height);
  return { left: h.start, top: v.start, width: h.length, height: v.length };
}

export type GuideRect = { x: number; y: number; width: number; height: number };

/** The tracks a guide draws, in the frame's own coordinates. */
export function guideRects(guide: LayoutGuide, width: number, height: number): GuideRect[] {
  if (guide.kind === "grid") {
    const size = Math.max(1, guide.size);
    const out: GuideRect[] = [];
    // A grid is lines, one every `size`: thin rects so they draw like the other guides.
    for (let x = size; x < width; x += size) out.push({ x, y: 0, width: 0, height });
    for (let y = size; y < height; y += size) out.push({ x: 0, y, width, height: 0 });
    return out;
  }
  const horizontal = guide.kind === "columns";
  const span = horizontal ? width : height;
  const count = Math.max(1, Math.round(guide.count));
  const gap = Math.max(0, guide.gap);
  let track: number;
  let start: number;
  if (guide.placement === "stretch") {
    const margin = Math.max(0, guide.margin);
    track = Math.max(0, (span - margin * 2 - gap * (count - 1)) / count);
    start = margin;
  } else {
    track = Math.max(0, guide.size);
    const total = track * count + gap * (count - 1);
    start =
      guide.placement === "start"
        ? guide.margin
        : guide.placement === "end"
          ? span - guide.margin - total
          : (span - total) / 2;
  }
  const out: GuideRect[] = [];
  for (let i = 0; i < count; i++) {
    const at = start + i * (track + gap);
    out.push(horizontal ? { x: at, y: 0, width: track, height } : { x: 0, y: at, width, height: track });
  }
  return out;
}

export const DEFAULT_GUIDE: LayoutGuide = {
  kind: "columns",
  count: 12,
  gap: 24,
  margin: 32,
  size: 64,
  placement: "stretch",
  color: "#F2366B",
};
