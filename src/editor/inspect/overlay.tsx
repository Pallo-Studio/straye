import { useEditor, useView } from "../store";
import { inspectMeasures } from "./measure";

// The Inspect tab's spacing on the canvas (12 Inspect and media, "Inspect, spacing on canvas"): red lines with the
// distance on a pill from the selected layer to its parent's edges, or to the layer under the pointer. Shown while
// the Inspect tab is open; Alt still measures in the Design tab (tools/measure-overlay.tsx).

const RED = "#F2366B";

export function InspectOverlay() {
  const store = useEditor();
  const tab = useView((view) => view.rightTab);
  const selection = useView((view) => view.selection);
  const hover = useView((view) => view.hover);
  const measuring = useView((view) => view.measuring);
  const camera = useView((view) => view.camera);
  useView((view) => view.layoutTick);
  if (tab !== "inspect" || measuring || selection.length !== 1) return null;
  const id = selection[0] as string;
  const box = store.rect(id);
  const parentId = store.node(id)?.parentId ?? null;
  const parent = parentId ? store.rect(parentId) : null;
  const hovered = hover && hover !== id ? store.rect(hover) : null;
  if (!box) return null;
  const measures = inspectMeasures(box, parent, hovered);
  if (!measures) return null;
  const toScreen = (value: number, axis: "x" | "y") => value * camera.zoom + (axis === "x" ? camera.x : camera.y);
  const target = measures.target;
  return (
    <div data-inspect-overlay="" className="pointer-events-none absolute inset-0">
      <div
        className="absolute"
        style={{
          left: toScreen(target.x, "x"),
          top: toScreen(target.y, "y"),
          width: target.width * camera.zoom,
          height: target.height * camera.zoom,
          boxShadow: `inset 0 0 0 1px ${RED}`,
          opacity: measures.parent ? 0.45 : 1,
        }}
      />
      {measures.lines.map((line) => {
        const horizontal = line.axis === "x";
        const at = toScreen(line.at, horizontal ? "y" : "x");
        const from = toScreen(line.from, horizontal ? "x" : "y");
        const to = toScreen(line.to, horizontal ? "x" : "y");
        return (
          <div key={`${line.axis}${line.from}${line.to}`}>
            <div
              className="absolute"
              style={
                horizontal
                  ? { left: from, top: at - 0.5, width: to - from, height: 1, background: RED }
                  : { top: from, left: at - 0.5, height: to - from, width: 1, background: RED }
              }
            />
            <div
              className="absolute flex h-5 -translate-x-1/2 -translate-y-1/2 items-center rounded-[5px] px-1.5 font-mono text-[11px] leading-[14px] font-medium text-white"
              style={{
                background: RED,
                left: horizontal ? (from + to) / 2 : at,
                top: horizontal ? at : (from + to) / 2,
              }}
            >
              {line.label}
            </div>
          </div>
        );
      })}
    </div>
  );
}
