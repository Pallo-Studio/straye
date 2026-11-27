import { type Rect, useEditor, useView } from "../store";

// Alt held: the distances from the selection to the layer under the pointer (or to its parent's edges when the
// pointer is over nothing else).

const GUIDE = "#F2366B";

type Gap = { axis: "x" | "y"; at: number; from: number; to: number };

/** The gaps between two boxes: to the inner edges when one holds the other, else across the space between. */
export function gapsBetween(a: Rect, b: Rect): Gap[] {
  const inside = (inner: Rect, outer: Rect) =>
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height;
  const out: Gap[] = [];
  if (inside(a, b) || inside(b, a)) {
    const [inner, outer] = inside(a, b) ? [a, b] : [b, a];
    const cy = inner.y + inner.height / 2;
    const cx = inner.x + inner.width / 2;
    out.push({ axis: "x", at: cy, from: outer.x, to: inner.x });
    out.push({ axis: "x", at: cy, from: inner.x + inner.width, to: outer.x + outer.width });
    out.push({ axis: "y", at: cx, from: outer.y, to: inner.y });
    out.push({ axis: "y", at: cx, from: inner.y + inner.height, to: outer.y + outer.height });
    return out.filter((gap) => gap.to - gap.from > 0.5);
  }
  const overlapY = [Math.max(a.y, b.y), Math.min(a.y + a.height, b.y + b.height)] as const;
  const overlapX = [Math.max(a.x, b.x), Math.min(a.x + a.width, b.x + b.width)] as const;
  const midY = overlapY[0] < overlapY[1] ? (overlapY[0] + overlapY[1]) / 2 : a.y + a.height / 2;
  const midX = overlapX[0] < overlapX[1] ? (overlapX[0] + overlapX[1]) / 2 : a.x + a.width / 2;
  if (a.x + a.width <= b.x) out.push({ axis: "x", at: midY, from: a.x + a.width, to: b.x });
  else if (b.x + b.width <= a.x) out.push({ axis: "x", at: midY, from: b.x + b.width, to: a.x });
  if (a.y + a.height <= b.y) out.push({ axis: "y", at: midX, from: a.y + a.height, to: b.y });
  else if (b.y + b.height <= a.y) out.push({ axis: "y", at: midX, from: b.y + b.height, to: a.y });
  return out;
}

export function MeasureOverlay() {
  const store = useEditor();
  const measuring = useView((view) => view.measuring);
  const selection = useView((view) => view.selection);
  const hover = useView((view) => view.hover);
  const camera = useView((view) => view.camera);
  useView((view) => view.layoutTick);
  if (!measuring || !selection.length) return null;
  const box = store.unionRect(selection);
  const targetId = hover && !selection.includes(hover) ? hover : (store.node(selection[0])?.parentId ?? null);
  const target = targetId ? store.rect(targetId) : null;
  if (!box || !target) return null;
  const gaps = gapsBetween(box, target);
  const toScreen = (value: number, axis: "x" | "y") => value * camera.zoom + (axis === "x" ? camera.x : camera.y);
  return (
    <>
      <div
        className="absolute"
        style={{
          left: toScreen(target.x, "x"),
          top: toScreen(target.y, "y"),
          width: target.width * camera.zoom,
          height: target.height * camera.zoom,
          boxShadow: `inset 0 0 0 1px ${GUIDE}`,
        }}
      />
      {gaps.map((gap) => {
        const horizontal = gap.axis === "x";
        const at = toScreen(gap.at, horizontal ? "y" : "x");
        const from = toScreen(gap.from, horizontal ? "x" : "y");
        const to = toScreen(gap.to, horizontal ? "x" : "y");
        return (
          <div key={`${gap.axis}${gap.from}${gap.to}`}>
            <div
              className="absolute"
              style={
                horizontal
                  ? { left: from, top: at - 0.5, width: to - from, height: 1, background: GUIDE }
                  : { top: from, left: at - 0.5, height: to - from, width: 1, background: GUIDE }
              }
            />
            <div
              className="absolute -translate-x-1/2 -translate-y-1/2 rounded-[5px] px-1.5 py-[3px] font-mono text-[11px] leading-[14px] font-medium text-white"
              style={{
                background: GUIDE,
                left: horizontal ? (from + to) / 2 : at,
                top: horizontal ? at : (from + to) / 2,
              }}
            >
              {Math.round((gap.to - gap.from) * 100) / 100}
            </div>
          </div>
        );
      })}
    </>
  );
}
