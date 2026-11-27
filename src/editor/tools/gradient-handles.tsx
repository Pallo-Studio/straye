import { useRef } from "react";
import { type Quad, quadOf, toLocal, toWorld } from "../canvas/geometry";
import { formatGradient, formatLayers, type Gradient, parseLayers } from "../panels/css-values";
import { type EditorStore, useEditor, useView } from "../store";

// On-canvas gradient handles, shown while a gradient fill's editor is open. Linear: the first and last stops sit
// on the CSS gradient line and dragging either one turns and stretches the gradient; the stops between them slide
// along it. Radial: the centre and the radius. Conic: the centre and the start angle. Everything writes plain CSS
// (angle and stop positions, `circle Rpx at X% Y%`, `from Adeg at X% Y%`), so the fill stays exportable.

type Local = { x: number; y: number };

const r1 = (value: number) => Math.round(value * 10) / 10;

/** The CSS gradient line of a linear gradient in a box: its start, direction and length. */
export function gradientLine(angle: number, width: number, height: number) {
  const rad = (angle * Math.PI) / 180;
  const dir = { x: Math.sin(rad), y: -Math.cos(rad) };
  const length = Math.abs(width * dir.x) + Math.abs(height * dir.y);
  const start = { x: width / 2 - (dir.x * length) / 2, y: height / 2 - (dir.y * length) / 2 };
  return { start, dir, length };
}

/** A linear gradient whose first and last stops move to `first` and `last` (box coordinates). */
export function relinear(gradient: Gradient, first: Local, last: Local, width: number, height: number): Gradient {
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  if (Math.hypot(dx, dy) < 1) return gradient;
  const angle = ((((Math.atan2(dx, -dy) * 180) / Math.PI) % 360) + 360) % 360;
  const line = gradientLine(angle, width, height);
  const offset = (p: Local) =>
    line.length > 0 ? (((p.x - line.start.x) * line.dir.x + (p.y - line.start.y) * line.dir.y) / line.length) * 100 : 0;
  const stops = [...gradient.stops];
  const oldFirst = stops[0]?.at ?? 0;
  const oldLast = stops[stops.length - 1]?.at ?? 100;
  const newFirst = offset(first);
  const newLast = offset(last);
  const span = oldLast - oldFirst || 1;
  return {
    ...gradient,
    angle: r1(angle),
    stops: stops.map((stop) => ({ ...stop, at: r1(newFirst + ((stop.at - oldFirst) / span) * (newLast - newFirst)) })),
  };
}

function write(store: EditorStore, layer: number, gradient: Gradient) {
  store.edit((doc) => {
    for (const id of store.view.selection) {
      const node = store.node(id);
      if (!node) continue;
      const layers = parseLayers(node.styles.backgroundImage);
      if (layers[layer]?.kind !== "gradient") continue;
      layers[layer] = { kind: "gradient", gradient, raw: formatGradient(gradient) };
      doc.updateStyles(id, { backgroundImage: formatLayers(layers) });
    }
  });
}

export function GradientHandles() {
  const store = useEditor();
  const edit = useView((view) => view.gradientEdit);
  const camera = useView((view) => view.camera);
  useView((view) => view.layoutTick);
  const drag = useRef<{ kind: string; index?: number } | null>(null);
  // The editor closes without saying so when the selection changes under it.
  if (!edit || !store.view.selection.includes(edit.id)) return null;
  const node = store.node(edit.id);
  const quad = node ? quadOf(store, node.id) : null;
  const layer = node ? parseLayers(node.styles.backgroundImage)[edit.layer] : undefined;
  if (!node || !quad || layer?.kind !== "gradient") return null;
  const gradient = layer.gradient;
  const q: Quad = quad;
  const { width, height } = q;

  const toScreen = (p: Local) => {
    const v = toWorld(q.angle, p.x - width / 2, p.y - height / 2);
    return { x: (q.cx + v.x) * camera.zoom + camera.x, y: (q.cy + v.y) * camera.zoom + camera.y };
  };
  const fromClient = (clientX: number, clientY: number): Local => {
    const world = store.toWorld(clientX, clientY);
    const v = toLocal(q.angle, world.x - q.cx, world.y - q.cy);
    return { x: v.x + width / 2, y: v.y + height / 2 };
  };

  const center: Local = gradient.at
    ? { x: (gradient.at.x / 100) * width, y: (gradient.at.y / 100) * height }
    : { x: width / 2, y: height / 2 };

  const handles: { key: string; at: Local; kind: string; index?: number; color?: string }[] = [];
  let line: [Local, Local] | null = null;
  if (gradient.kind === "linear") {
    const l = gradientLine(gradient.angle, width, height);
    const point = (at: number) => ({
      x: l.start.x + (l.dir.x * l.length * at) / 100,
      y: l.start.y + (l.dir.y * l.length * at) / 100,
    });
    const stops = gradient.stops;
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (first && last) line = [point(first.at), point(last.at)];
    stops.forEach((stop, i) => {
      handles.push({
        key: `s${i}`,
        at: point(stop.at),
        kind: i === 0 ? "first" : i === stops.length - 1 ? "last" : "stop",
        index: i,
        color: stop.color,
      });
    });
  } else if (gradient.kind === "radial") {
    const radius =
      gradient.radius ??
      Math.max(
        ...[center.x, width - center.x].flatMap((dx) => [center.y, height - center.y].map((dy) => Math.hypot(dx, dy))),
      );
    line = [center, { x: center.x + radius, y: center.y }];
    handles.push(
      { key: "c", at: center, kind: "center" },
      { key: "r", at: { x: center.x + radius, y: center.y }, kind: "radius" },
    );
  } else {
    const reach = Math.min(width, height) / 3;
    const rad = (gradient.angle * Math.PI) / 180;
    const tip = { x: center.x + Math.sin(rad) * reach, y: center.y - Math.cos(rad) * reach };
    line = [center, tip];
    handles.push({ key: "c", at: center, kind: "center" }, { key: "a", at: tip, kind: "angle" });
  }

  const onMove = (clientX: number, clientY: number, shift: boolean) => {
    const state = drag.current;
    if (!state) return;
    let p = fromClient(clientX, clientY);
    const current = parseLayers(store.node(edit.id)?.styles.backgroundImage)[edit.layer];
    if (current?.kind !== "gradient") return;
    const g = current.gradient;
    if (g.kind === "linear") {
      const l = gradientLine(g.angle, width, height);
      const point = (at: number) => ({
        x: l.start.x + (l.dir.x * l.length * at) / 100,
        y: l.start.y + (l.dir.y * l.length * at) / 100,
      });
      const firstAt = point(g.stops[0]?.at ?? 0);
      const lastAt = point(g.stops[g.stops.length - 1]?.at ?? 100);
      if (state.kind === "stop" && state.index !== undefined) {
        const at = l.length > 0 ? (((p.x - l.start.x) * l.dir.x + (p.y - l.start.y) * l.dir.y) / l.length) * 100 : 0;
        write(store, edit.layer, {
          ...g,
          stops: g.stops.map((s, i) => (i === state.index ? { ...s, at: r1(at) } : s)),
        });
        return;
      }
      // Shift keeps the line on 45 degree steps.
      const anchor = state.kind === "first" ? lastAt : firstAt;
      if (shift) {
        const dx = p.x - anchor.x;
        const dy = p.y - anchor.y;
        const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
        const length = Math.hypot(dx, dy);
        p = { x: anchor.x + Math.cos(a) * length, y: anchor.y + Math.sin(a) * length };
      }
      write(
        store,
        edit.layer,
        state.kind === "first" ? relinear(g, p, lastAt, width, height) : relinear(g, firstAt, p, width, height),
      );
      return;
    }
    const c = g.at ? { x: (g.at.x / 100) * width, y: (g.at.y / 100) * height } : { x: width / 2, y: height / 2 };
    if (state.kind === "center") {
      write(store, edit.layer, { ...g, at: { x: r1((p.x / width) * 100), y: r1((p.y / height) * 100) } });
    } else if (state.kind === "radius") {
      write(store, edit.layer, { ...g, radius: r1(Math.max(1, Math.hypot(p.x - c.x, p.y - c.y))) });
    } else if (state.kind === "angle") {
      let angle = (Math.atan2(p.x - c.x, -(p.y - c.y)) * 180) / Math.PI;
      if (shift) angle = Math.round(angle / 15) * 15;
      write(store, edit.layer, { ...g, angle: r1(((angle % 360) + 360) % 360) });
    }
  };

  const screenLine = line ? line.map(toScreen) : null;
  return (
    <>
      {screenLine && (
        <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" aria-hidden>
          <line
            x1={screenLine[0]?.x}
            y1={screenLine[0]?.y}
            x2={screenLine[1]?.x}
            y2={screenLine[1]?.y}
            stroke="white"
            strokeWidth={3}
          />
          <line
            x1={screenLine[0]?.x}
            y1={screenLine[0]?.y}
            x2={screenLine[1]?.x}
            y2={screenLine[1]?.y}
            stroke="var(--color-accent)"
            strokeWidth={1.5}
          />
        </svg>
      )}
      {handles.map((handle) => {
        const at = toScreen(handle.at);
        const size = handle.kind === "stop" ? 12 : 16;
        return (
          <div
            key={handle.key}
            data-gradient-handle={handle.kind}
            className="pointer-events-auto absolute cursor-grab rounded-full border-2 border-white shadow-[0_0_0_1px_var(--color-accent),0_2px_6px_rgb(0_0_0/0.3)]"
            style={{
              left: at.x - size / 2,
              top: at.y - size / 2,
              width: size,
              height: size,
              background: handle.color ?? "var(--color-accent)",
            }}
            onPointerDown={(event) => {
              event.stopPropagation();
              event.preventDefault();
              try {
                event.currentTarget.setPointerCapture(event.pointerId);
              } catch {
                // A pointer that isn't active (synthetic events) can't be captured; moves still arrive.
              }
              store.checkpoint();
              drag.current = { kind: handle.kind, index: handle.index };
            }}
            onPointerMove={(event) => onMove(event.clientX, event.clientY, event.shiftKey)}
            onPointerUp={() => {
              drag.current = null;
              store.checkpoint();
            }}
          />
        );
      })}
    </>
  );
}
