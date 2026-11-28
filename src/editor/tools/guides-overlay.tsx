import { guideRects } from "@straye/doc";
import { useMemo } from "react";
import { quadOf } from "../canvas/geometry";
import { useEditor, useView } from "../store";

// Layout guides (Shift G, or Layout guides in the zoom menu): each frame's columns, rows or grid, drawn over it in
// screen space and turned with it. Columns and rows are translucent bands; a grid is thin lines.

export function GuidesOverlay() {
  const store = useEditor();
  const on = useView((view) => view.settings.layoutGuides);
  const camera = useView((view) => view.camera);
  const pageId = useView((view) => view.pageId);
  useView((view) => view.layoutTick);
  const docTick = useView((view) => view.docTick);
  // Which frames have guides changes with the doc, not with the camera: one pass over the page's layers per edit
  // instead of one per frame of a pan or drag.
  // biome-ignore lint/correctness/useExhaustiveDependencies: docTick follows the doc.
  const frames = useMemo(
    () =>
      on
        ? Array.from(store.allNodes()).filter(
            (node) => node.pageId === pageId && node.type === "frame" && node.guides?.length && !node.hidden,
          )
        : [],
    [store, on, pageId, docTick],
  );
  if (!on) return null;
  return (
    <>
      {frames.map((frame) => {
        const quad = quadOf(store, frame.id);
        if (!quad) return null;
        const zoom = camera.zoom;
        const width = quad.width;
        const height = quad.height;
        return (
          <div
            key={frame.id}
            className="absolute overflow-hidden"
            style={{
              left: quad.cx * zoom + camera.x - (width * zoom) / 2,
              top: quad.cy * zoom + camera.y - (height * zoom) / 2,
              width: width * zoom,
              height: height * zoom,
              transform: quad.angle ? `rotate(${quad.angle}deg)` : undefined,
            }}
          >
            {(frame.guides ?? [])
              .filter((guide) => !guide.hidden)
              .flatMap((guide, g) =>
                guideRects(guide, width, height).map((rect, i) => {
                  const line = rect.width === 0 || rect.height === 0;
                  return (
                    <div
                      key={`${g}:${i}`}
                      className="absolute"
                      style={{
                        left: rect.x * zoom - (line && rect.width === 0 ? 0.5 : 0),
                        top: rect.y * zoom - (line && rect.height === 0 ? 0.5 : 0),
                        width: line && rect.width === 0 ? 1 : rect.width * zoom,
                        height: line && rect.height === 0 ? 1 : rect.height * zoom,
                        background: guide.color,
                        opacity: line ? 0.35 : 0.1,
                      }}
                    />
                  );
                }),
              )}
          </div>
        );
      })}
    </>
  );
}
