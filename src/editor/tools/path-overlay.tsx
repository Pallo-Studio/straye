import { type Anchor, paths as P, type SubPath, type Vec } from "@straye/doc";
import { useEditor, useView } from "../store";
import { applyMatrix, handleAnchors, readPathModels } from "./path-tools";

// What the pen and path edit mode draw over the canvas, in screen space: the path in progress with a rubber band
// to the pointer, and for an SVG being edited its outline, points and control points.

const ACCENT = "var(--color-accent)";

/** Screen-space path data for a list of subpaths already mapped to screen coordinates. */
const toD = (subpaths: SubPath[]) => P.serializePath(subpaths);

export function PathOverlay() {
  const store = useEditor();
  const pen = useView((view) => view.pen);
  const edit = useView((view) => view.pathEdit);
  const camera = useView((view) => view.camera);
  const penEnd = useView((view) => (view.tool === "pen" ? view.penEnd : null));
  useView((view) => view.layoutTick);
  if (!pen && !edit && !penEnd) return null;

  const origin = store.viewport?.getBoundingClientRect() ?? { left: 0, top: 0 };
  const toScreen = (p: Vec): Vec => ({ x: p.x * camera.zoom + camera.x, y: p.y * camera.zoom + camera.y });
  const clientToLocal = (p: Vec): Vec => ({ x: p.x - origin.left, y: p.y - origin.top });

  if (!pen && penEnd) {
    // An open end the pen would carry on from: a ring around the point.
    const at = toScreen(penEnd);
    return (
      <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden>
        <circle cx={at.x} cy={at.y} r={6} fill="none" stroke={ACCENT} strokeWidth={1.5} />
        <Point at={at} selected />
      </svg>
    );
  }

  if (pen) {
    const screen = pen.anchors.map((anchor): Anchor => {
      const out: Anchor = toScreen(anchor);
      if (anchor.in) out.in = toScreen(anchor.in);
      if (anchor.out) out.out = toScreen(anchor.out);
      return out;
    });
    const last = screen[screen.length - 1];
    const hover = pen.hover ? toScreen(pen.hover) : null;
    const first = screen[0];
    const closing = !!(hover && first && screen.length > 1 && Math.hypot(hover.x - first.x, hover.y - first.y) < 9);
    return (
      <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden>
        <path d={toD([{ anchors: screen, closed: false }])} fill="none" stroke={ACCENT} strokeWidth={1.5} />
        {last && hover && (
          <path
            d={toD([
              {
                anchors: [
                  { ...last, in: undefined },
                  { x: hover.x, y: hover.y },
                ],
                closed: false,
              },
            ])}
            fill="none"
            stroke={ACCENT}
            strokeWidth={1}
            strokeDasharray="4 3"
          />
        )}
        {last?.in && <Handle anchor={last} at={last.in} />}
        {last?.out && <Handle anchor={last} at={last.out} />}
        {screen.map((anchor, i) => (
          <Point key={i} at={anchor} selected={i === screen.length - 1 || (closing && i === 0)} />
        ))}
      </svg>
    );
  }

  if (!edit) return null;
  const models = readPathModels(store, edit.id);
  const withHandles = handleAnchors(models, edit.selected);
  const isSelected = (path: number, sub: number, anchor: number) =>
    edit.selected.some((ref) => ref.path === path && ref.sub === sub && ref.anchor === anchor);
  return (
    <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden>
      {models.map((model) => {
        const onClient = P.transformPaths(model.subpaths, model.matrix);
        const local = P.translatePaths(onClient, -origin.left, -origin.top);
        return (
          <g key={model.index}>
            <path d={toD(local)} fill="none" stroke={ACCENT} strokeWidth={1.5} />
            {withHandles
              .filter((ref) => ref.path === model.index)
              .map((ref) => {
                const anchor = model.subpaths[ref.sub]?.anchors[ref.anchor];
                if (!anchor) return null;
                const at = clientToLocal(applyMatrix(model.matrix, anchor));
                return (
                  <g key={`h${ref.sub}:${ref.anchor}`}>
                    {anchor.in && <Handle anchor={at} at={clientToLocal(applyMatrix(model.matrix, anchor.in))} />}
                    {anchor.out && <Handle anchor={at} at={clientToLocal(applyMatrix(model.matrix, anchor.out))} />}
                  </g>
                );
              })}
            {model.subpaths.flatMap((sub, subIndex) =>
              sub.anchors.map((anchor, anchorIndex) => (
                <Point
                  key={`p${subIndex}:${anchorIndex}`}
                  at={clientToLocal(applyMatrix(model.matrix, anchor))}
                  selected={isSelected(model.index, subIndex, anchorIndex)}
                />
              )),
            )}
          </g>
        );
      })}
    </svg>
  );
}

function Point({ at, selected }: { at: Vec; selected: boolean }) {
  return (
    <rect
      x={at.x - 3.5}
      y={at.y - 3.5}
      width={7}
      height={7}
      rx={1.5}
      fill={selected ? ACCENT : "#FFFFFF"}
      stroke={ACCENT}
      strokeWidth={1.5}
    />
  );
}

function Handle({ anchor, at }: { anchor: Vec; at: Vec }) {
  return (
    <>
      <line x1={anchor.x} y1={anchor.y} x2={at.x} y2={at.y} stroke={ACCENT} strokeWidth={1} />
      <circle cx={at.x} cy={at.y} r={3.5} fill="#FFFFFF" stroke={ACCENT} strokeWidth={1.5} />
    </>
  );
}
