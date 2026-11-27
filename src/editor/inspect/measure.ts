import type { Rect } from "../store";
import { gapsBetween } from "../tools/measure-overlay";

// Spacing in the Inspect tab, like Figma's dev mode: from the selected layer to the edges of its parent (its place
// inside it, padding included), or, while another layer is hovered, to that layer. Red lines with the distance on a
// pill, in canvas units.

export type MeasureLine = {
  axis: "x" | "y";
  /** Where the line sits across its axis (y for a horizontal line, x for a vertical one). */
  at: number;
  from: number;
  to: number;
  /** The distance, rounded to hundredths. */
  label: number;
};

export type Measures = {
  /** The box measured against: the hovered layer or the parent. */
  target: Rect;
  /** Whether that box is the parent (drawn fainter) rather than a hovered layer. */
  parent: boolean;
  lines: MeasureLine[];
};

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * The lines from `selected` to the hovered layer when there is one (and it isn't the selection itself), else to
 * the parent's edges. Overlapping boxes measure edge to edge on each side they don't share, as dev mode does.
 */
export function inspectMeasures(selected: Rect, parent: Rect | null, hovered: Rect | null): Measures | null {
  const target = hovered ?? parent;
  if (!target) return null;
  let gaps = gapsBetween(selected, target);
  if (!gaps.length && hovered && overlaps(selected, hovered)) gaps = overlapGaps(selected, hovered);
  const lines = gaps.map((gap) => ({ ...gap, label: round2(gap.to - gap.from) })).filter((line) => line.label > 0);
  return { target, parent: !hovered, lines };
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Two boxes that overlap without one holding the other: the distance between each pair of facing edges. */
function overlapGaps(a: Rect, b: Rect) {
  const out: { axis: "x" | "y"; at: number; from: number; to: number }[] = [];
  const cy = Math.max(a.y, b.y) + (Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)) / 2;
  const cx = Math.max(a.x, b.x) + (Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) / 2;
  const pairs: [number, number, "x" | "y", number][] = [
    [a.x, b.x, "x", cy],
    [a.x + a.width, b.x + b.width, "x", cy],
    [a.y, b.y, "y", cx],
    [a.y + a.height, b.y + b.height, "y", cx],
  ];
  for (const [one, two, axis, at] of pairs) {
    if (Math.abs(one - two) > 0.5) out.push({ axis, at, from: Math.min(one, two), to: Math.max(one, two) });
  }
  return out;
}
