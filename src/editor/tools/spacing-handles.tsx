import { px } from "@straye/doc";
import { useLayoutEffect, useState } from "react";
import { worldAngle } from "../canvas/geometry";
import { paddingSides, paddingStyles } from "../panels/use-selection";
import { type EditorStore, type Rect, useEditor, useView } from "../store";

// On-canvas gap and padding handles: with one flex frame selected, the space between its
// children and inside its edges can be dragged by compact grips. Hovering a grip shows its band in measuring pink
// with its value; dragging changes it (Alt changes the opposite padding too, Shift all four).

const PINK = "#F2366B";
/** Zones thinner than this on screen are left out: too small to grab, and they would crowd the resize handles. */
const MIN_ZONE = 6;
/** Half a resize handle: the strip along the frame's edge that belongs to resizing. */
const EDGE = 4;

export type Zone = { key: string; kind: "gap" | "top" | "right" | "bottom" | "left"; rect: Rect; value: number };

/** Only the grip receives input; the full band can cover artwork, especially at high zoom. */
export function spacingGrabRect(zone: Zone, axis: "x" | "y"): Rect {
  const vertical = zone.kind === "gap" ? axis === "x" : zone.kind === "left" || zone.kind === "right";
  const width = Math.min(zone.rect.width, vertical ? 8 : 24);
  const height = Math.min(zone.rect.height, vertical ? 24 : 8);
  return {
    x: zone.rect.x + (zone.rect.width - width) / 2,
    y: zone.rect.y + (zone.rect.height - height) / 2,
    width,
    height,
  };
}

/**
 * Where a flex frame's spacing can be grabbed, in screen space: a zone for each gap between neighbouring children
 * along the main axis (single-line layouts only), and one for each padding band. Children are the in-flow ones,
 * in layout order.
 */
export function spacingZones(
  frame: Rect,
  border: [number, number, number, number],
  padding: [number, number, number, number],
  children: Rect[],
  axis: "x" | "y",
  gap: number,
  zoom: number,
): Zone[] {
  const [bt, br, bb, bl] = border.map((value) => value * zoom) as [number, number, number, number];
  const [pt, pr, pb, pl] = padding;
  const inner = { x: frame.x + bl, y: frame.y + bt, width: frame.width - bl - br, height: frame.height - bt - bb };
  const out: Zone[] = [];
  const band = (kind: Zone["kind"], rect: Rect, value: number) => {
    if (rect.width >= MIN_ZONE && rect.height >= MIN_ZONE) out.push({ key: kind, kind, rect, value });
  };
  // Bands stop short of the frame's edge by EDGE, which the resize handles keep.
  band("top", { x: inner.x + EDGE, y: inner.y + EDGE, width: inner.width - 2 * EDGE, height: pt * zoom - EDGE }, pt);
  band(
    "bottom",
    {
      x: inner.x + EDGE,
      y: inner.y + inner.height - pb * zoom,
      width: inner.width - 2 * EDGE,
      height: pb * zoom - EDGE,
    },
    pb,
  );
  band(
    "left",
    { x: inner.x + EDGE, y: inner.y + pt * zoom, width: pl * zoom - EDGE, height: inner.height - (pt + pb) * zoom },
    pl,
  );
  band(
    "right",
    {
      x: inner.x + inner.width - pr * zoom,
      y: inner.y + pt * zoom,
      width: pr * zoom - EDGE,
      height: inner.height - (pt + pb) * zoom,
    },
    pr,
  );
  const ordered = [...children].sort((a, b) => (axis === "x" ? a.x - b.x : a.y - b.y));
  for (let i = 0; i + 1 < ordered.length; i++) {
    const a = ordered[i] as Rect;
    const b = ordered[i + 1] as Rect;
    const content = {
      x: inner.x + pl * zoom,
      y: inner.y + pt * zoom,
      width: inner.width - (pl + pr) * zoom,
      height: inner.height - (pt + pb) * zoom,
    };
    // Never expand a thin or overlapping gap over the children it separates.
    const start = axis === "x" ? a.x + a.width : a.y + a.height;
    const end = axis === "x" ? b.x : b.y;
    const size = end - start;
    if (size < MIN_ZONE) continue;
    const mid = (start + end) / 2;
    const rect =
      axis === "x"
        ? { x: mid - size / 2, y: content.y, width: size, height: content.height }
        : { x: content.x, y: mid - size / 2, width: content.width, height: size };
    if (rect.width > 0 && rect.height > 0) out.push({ key: `gap${i}`, kind: "gap", rect, value: gap });
  }
  return out;
}

type Measured = { id: string; zones: Zone[]; axis: "x" | "y"; reverse: boolean };

type SpacingDrag = {
  id: string;
  pointerId: number;
  zone: Zone;
  start: { x: number; y: number };
  sides: number[];
  gap: number;
};

/** A removed grip may never receive pointerup. Its drag must not survive until that grip returns. */
export class SpacingDragSession {
  current: SpacingDrag | null = null;

  end(pointerId?: number): boolean {
    if (!this.current || (pointerId !== undefined && this.current.pointerId !== pointerId)) return false;
    this.current = null;
    return true;
  }

  reconcile(measured: Pick<Measured, "id" | "zones"> | null): boolean {
    const state = this.current;
    if (state && (measured?.id !== state.id || !measured.zones.some((zone) => zone.key === state.zone.key))) {
      return this.end();
    }
    return false;
  }

  pointer(pointerId: number, buttons: number): SpacingDrag | null {
    if (this.current?.pointerId !== pointerId) return null;
    if (!(buttons & 1)) this.end();
    return this.current;
  }
}

function measure(store: EditorStore): Measured | null {
  const view = store.view;
  const [id] = view.selection;
  const node = store.node(id);
  if (!id || !node || view.selection.length !== 1 || view.readOnly || store.isLocked(id)) return null;
  const layout = node.styles.display;
  if (node.type !== "frame" || (layout !== "flex" && layout !== "grid") || view.tool !== "move" || view.editingText)
    return null;
  if (Math.abs(worldAngle(store, id) % 360) > 0.001) return null;
  const element = store.elements.get(id);
  const viewport = store.viewport;
  if (!element || !viewport) return null;
  const origin = viewport.getBoundingClientRect();
  const local = (box: DOMRect): Rect => ({
    x: box.left - origin.left,
    y: box.top - origin.top,
    width: box.width,
    height: box.height,
  });
  const cs = getComputedStyle(element);
  const direction = cs.flexDirection;
  const axis = direction.startsWith("column") ? "y" : "x";
  const children = store
    .childIds(id)
    .filter((child) => store.inFlow(child) && !store.node(child)?.hidden)
    .map((child) => store.elements.get(child))
    .filter((el): el is HTMLElement => !!el)
    .map((el) => local(el.getBoundingClientRect()));
  const wrapped = cs.flexWrap !== "nowrap";
  const zones = spacingZones(
    local(element.getBoundingClientRect()),
    [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map(
      (value) => Number.parseFloat(value) || 0,
    ) as [number, number, number, number],
    paddingSides(node.styles) as [number, number, number, number],
    // A grid's gaps are its track handles (grid-overlay.tsx); only its padding is grabbed here.
    wrapped || layout === "grid" ? [] : children,
    axis,
    px(node.styles.gap ?? node.styles.columnGap) ?? (Number.parseFloat(axis === "x" ? cs.columnGap : cs.rowGap) || 0),
    view.camera.zoom,
  );
  return { id, zones, axis, reverse: direction.endsWith("reverse") };
}

export function SpacingHandles() {
  const store = useEditor();
  const view = useView((v) => v);
  const [measured, setMeasured] = useState<Measured | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [drag] = useState(() => new SpacingDragSession());

  const finishDrag = (pointerId?: number) => {
    if (!drag.end(pointerId)) return;
    setHover(null);
    store.checkpoint();
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measures on every view change (camera, layout).
  useLayoutEffect(() => {
    const next = view.marquee || view.ghost || view.draft || view.panning ? null : measure(store);
    if (drag.reconcile(next)) {
      setHover(null);
      store.checkpoint();
    }
    setMeasured((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
  }, [store, view]);

  if (!measured || view.marquee || view.ghost || view.draft || view.panning) return null;
  const zoom = view.camera.zoom;

  const onMove = (event: React.PointerEvent, zone: Zone) => {
    const wasDragging = !!drag.current;
    const state = drag.pointer(event.pointerId, event.buttons);
    if (wasDragging && !drag.current) {
      setHover(null);
      store.checkpoint();
    }
    if (!state || state.zone.key !== zone.key) return;
    const dx = (event.clientX - state.start.x) / zoom;
    const dy = (event.clientY - state.start.y) / zoom;
    store.edit((doc) => {
      if (zone.kind === "gap") {
        // Along the main axis, the way the layout runs (reversed layouts run the other way).
        const along = (measured.axis === "x" ? dx : dy) * (measured.reverse ? -1 : 1);
        doc.updateStyles(measured.id, {
          gap: Math.max(0, Math.round(state.gap + along)),
          rowGap: null,
          columnGap: null,
        });
        return;
      }
      const delta = { top: dy, bottom: -dy, left: dx, right: -dx }[zone.kind];
      const index = { top: 0, right: 1, bottom: 2, left: 3 }[zone.kind];
      const next = [...state.sides];
      const value = Math.max(0, Math.round((state.sides[index] ?? 0) + delta));
      if (event.shiftKey) next.fill(value);
      else {
        next[index] = value;
        if (event.altKey) next[(index + 2) % 4] = value;
      }
      const styles = paddingStyles(next.join(" "));
      if (styles) doc.updateStyles(measured.id, styles);
    });
  };

  return (
    <>
      {measured.zones.map((zone) => {
        const active = hover === zone.key || drag.current?.zone.key === zone.key;
        const vertical = zone.kind === "gap" ? measured.axis === "x" : zone.kind === "left" || zone.kind === "right";
        const grab = spacingGrabRect(zone, measured.axis);
        return (
          <div
            key={zone.key}
            data-spacing-zone={zone.kind}
            className="pointer-events-none absolute"
            style={{
              left: zone.rect.x,
              top: zone.rect.y,
              width: zone.rect.width,
              height: zone.rect.height,
              background: active ? "rgb(242 54 107 / 0.16)" : undefined,
            }}
          >
            <div
              data-spacing-handle={zone.kind}
              className="pointer-events-auto absolute"
              style={{
                left: grab.x - zone.rect.x,
                top: grab.y - zone.rect.y,
                width: grab.width,
                height: grab.height,
                cursor: vertical ? "ew-resize" : "ns-resize",
              }}
              onPointerEnter={() => setHover(zone.key)}
              onPointerLeave={() => setHover((current) => (current === zone.key ? null : current))}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.stopPropagation();
                event.preventDefault();
                try {
                  event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                  // Synthetic pointers can't be captured; moves still arrive.
                }
                const node = store.node(measured.id);
                store.checkpoint();
                drag.current = {
                  id: measured.id,
                  pointerId: event.pointerId,
                  zone,
                  start: { x: event.clientX, y: event.clientY },
                  sides: paddingSides(node?.styles ?? {}),
                  gap: zone.kind === "gap" ? zone.value : 0,
                };
              }}
              onPointerMove={(event) => onMove(event, zone)}
              onPointerUp={(event) => finishDrag(event.pointerId)}
              onPointerCancel={(event) => finishDrag(event.pointerId)}
              onLostPointerCapture={(event) => finishDrag(event.pointerId)}
            >
              <span
                className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full"
                style={{
                  width: vertical ? 2 : Math.min(16, grab.width),
                  height: vertical ? Math.min(16, grab.height) : 2,
                  background: PINK,
                  opacity: active ? 1 : 0.6,
                }}
              />
            </div>
            {active && (
              <>
                <span
                  className="pointer-events-none absolute"
                  style={
                    vertical
                      ? {
                          left: "50%",
                          top: "50%",
                          width: 1,
                          height: Math.min(24, zone.rect.height),
                          transform: "translate(-50%, -50%)",
                          background: PINK,
                        }
                      : {
                          left: "50%",
                          top: "50%",
                          height: 1,
                          width: Math.min(24, zone.rect.width),
                          transform: "translate(-50%, -50%)",
                          background: PINK,
                        }
                  }
                />
                <span
                  className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-[5px] px-1.5 py-[3px] font-mono text-[11px] leading-[14px] font-medium whitespace-nowrap text-white"
                  style={{ background: PINK }}
                >
                  {zone.kind === "gap" ? `Gap ${zone.value}` : zone.value}
                </span>
              </>
            )}
          </div>
        );
      })}
    </>
  );
}
