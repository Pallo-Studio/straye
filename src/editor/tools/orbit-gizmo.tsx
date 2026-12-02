import { has3d, readTransform, type Transform, type TransformPatch } from "@straye/doc";
import { cn } from "@straye/ui";
import type React from "react";
import { type Point, quadOf, toLocal } from "../canvas/geometry";
import { type EditorStore, useEditor, useView } from "../store";

// The orbit gizmo: on a layer drawn in 3D, two rings turn it about X (the upright ring, dragged up and down) and Y (the
// flat ring, dragged sideways), and a crosshair drags its origin. Alt dragging a rotate handle orbits any layer
// freely, both axes at once. Shift snaps the turns to 15 degrees. Everything writes the transform fields
// (@straye/doc transform.ts), so a flip or a 2D turn the layer has stays.

/** Degrees turned per screen pixel dragged. */
const SPEED = 0.5;
const SNAP = 15;

type Axis = "x" | "y" | "free";

const snap = (value: number, on: boolean) => (on ? Math.round(value / SNAP) * SNAP : Math.round(value * 10) / 10);

/** Starts an orbit drag on the selection from a pointer down: `axis` free turns about both X and Y. */
export function startOrbit(store: EditorStore, event: React.PointerEvent, axis: Axis) {
  if (store.view.readOnly) return;
  const ids = store.view.selection.filter((id) => !store.isLocked(id) && store.node(id));
  if (!ids.length) return;
  event.stopPropagation();
  event.preventDefault();
  const start = { x: event.clientX, y: event.clientY };
  const initial = new Map<string, Transform>(ids.map((id) => [id, readTransform(store.node(id) ?? { styles: {} })]));
  store.checkpoint();
  // Pointer moves come far faster than frames; each write redraws the canvas and goes out to everyone in the file, so
  // the latest move is written once a frame, as the inspector's scrub fields do, and the last one on release.
  let waiting: PointerEvent | null = null;
  let frame = 0;
  const write = (e: PointerEvent) => {
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    store.edit((doc) => {
      for (const id of ids) {
        const from = initial.get(id) ?? {};
        const patch: TransformPatch = {};
        // Dragging right turns the near side right (about Y); dragging up tips the top away (about X).
        if (axis !== "x") patch.rotateY = snap((from.rotateY ?? 0) + dx * SPEED, e.shiftKey) || null;
        if (axis !== "y") patch.rotateX = snap((from.rotateX ?? 0) - dy * SPEED, e.shiftKey) || null;
        doc.setTransform([id], patch);
      }
    });
  };
  const flush = () => {
    frame = 0;
    const e = waiting;
    waiting = null;
    if (e) write(e);
  };
  const move = (e: PointerEvent) => {
    waiting = e;
    if (!frame) frame = requestAnimationFrame(flush);
  };
  const end = () => {
    cancelAnimationFrame(frame);
    flush();
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    store.checkpoint();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
}

/** Drags the origin of one layer: the pointer's travel, in the layer's own axes, as fractions of its box. */
function startOrigin(store: EditorStore, event: React.PointerEvent, id: string, angle: number) {
  const node = store.node(id);
  const element = store.elements.get(id);
  if (!node || !element || store.view.readOnly) return;
  event.stopPropagation();
  event.preventDefault();
  const width = element.offsetWidth || 1;
  const height = element.offsetHeight || 1;
  const [ox, oy] = readTransform(node).origin ?? [0.5, 0.5];
  const start = store.toWorld(event.clientX, event.clientY);
  store.checkpoint();
  const move = (e: PointerEvent) => {
    const now = store.toWorld(e.clientX, e.clientY);
    const local = toLocal(angle, now.x - start.x, now.y - start.y);
    let x = ox + local.x / width;
    let y = oy + local.y / height;
    // Shift snaps to the nine presets' lines: edges and middles.
    if (e.shiftKey) {
      x = Math.round(x * 2) / 2;
      y = Math.round(y * 2) / 2;
    }
    const origin: [number, number] = [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000];
    store.edit((doc) => doc.setTransform([id], { origin: origin[0] === 0.5 && origin[1] === 0.5 ? null : origin }));
  };
  const end = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    store.checkpoint();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
}

/** A point at fractions (u, v) of a four-cornered box (bilinear: exact for flat boxes, close under perspective). */
function along(points: Point[], u: number, v: number): Point {
  const [a, b, c, d] = points as [Point, Point, Point, Point];
  const top = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
  const bottom = { x: d.x + (c.x - d.x) * u, y: d.y + (c.y - d.y) * u };
  return { x: top.x + (bottom.x - top.x) * v, y: top.y + (bottom.y - top.y) * v };
}

export function OrbitGizmo() {
  const store = useEditor();
  const camera = useView((view) => view.camera);
  const selection = useView((view) => view.selection);
  const busy = useView((view) => !!(view.marquee || view.ghost || view.draft || view.editingText || view.pathEdit));
  const tool = useView((view) => view.tool);
  const readOnly = useView((view) => view.readOnly);
  useView((view) => view.layoutTick);
  useView((view) => view.docTick);
  if (readOnly || busy || tool !== "move" || selection.length !== 1) return null;
  const id = selection[0] as string;
  const node = store.node(id);
  if (!node || store.isLocked(id)) return null;
  const transform = readTransform(node);
  if (!has3d(transform)) return null;
  const quad = quadOf(store, id);
  if (!quad) return null;
  const screen = (p: Point): Point => ({ x: p.x * camera.zoom + camera.x, y: p.y * camera.zoom + camera.y });
  const [ox, oy] = transform.origin ?? [0.5, 0.5];
  const pivot = screen(quad.points ? along(quad.points, ox, oy) : { x: quad.cx, y: quad.cy });
  const radius = Math.max(28, Math.min(72, (Math.min(quad.width, quad.height) * camera.zoom) / 3));
  const flat = radius * 0.34;
  const size = radius * 2 + 16;
  return (
    <svg
      data-orbit-gizmo=""
      className="absolute overflow-visible"
      style={{ left: pivot.x - size / 2, top: pivot.y - size / 2, width: size, height: size }}
      viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`}
      aria-hidden
    >
      <title>Orbit</title>
      {/* About Y: the flat ring, dragged sideways. */}
      <Ring axis="y" rx={radius} ry={flat} onPointerDown={(event) => startOrbit(store, event, "y")}>
        Turn about Y (Shift snaps to 15°)
      </Ring>
      {/* About X: the upright ring, dragged up and down. */}
      <Ring axis="x" rx={flat} ry={radius} onPointerDown={(event) => startOrbit(store, event, "x")}>
        Turn about X (Shift snaps to 15°)
      </Ring>
      {/* The origin: a crosshair that drags. */}
      <g
        data-orbit="origin"
        className="group pointer-events-auto cursor-move"
        onPointerDown={(event) => startOrigin(store, event, id, quad.angle)}
      >
        <title>Drag the origin (Shift snaps to edges and middles)</title>
        <circle
          r={7}
          fill="white"
          stroke="var(--color-accent)"
          strokeWidth={1.5}
          className="transition-[r] duration-150 ease-out group-hover:[r:8]"
        />
        <path d="M-4 0H4M0 -4V4" stroke="var(--color-accent)" strokeWidth={1.5} />
      </g>
    </svg>
  );
}

/**
 * One ring: the accent line over a white halo, so it reads on a layer of any colour, like the selection's handles. Its
 * wide transparent stroke takes the drag, and hovering it thickens the line, so it is clear which ring will turn.
 */
function Ring({
  axis,
  rx,
  ry,
  onPointerDown,
  children,
}: {
  axis: "x" | "y";
  rx: number;
  ry: number;
  onPointerDown: (event: React.PointerEvent) => void;
  children: string;
}) {
  return (
    <g className="group">
      <ellipse rx={rx} ry={ry} fill="none" stroke="white" strokeWidth={3} opacity={0.85} />
      <ellipse
        rx={rx}
        ry={ry}
        fill="none"
        stroke="var(--color-accent)"
        strokeWidth={1.5}
        className="transition-[stroke-width] duration-150 ease-out group-hover:[stroke-width:2.5]"
      />
      <ellipse
        data-orbit={axis}
        rx={rx}
        ry={ry}
        fill="none"
        stroke="transparent"
        strokeWidth={10}
        className={cn("pointer-events-auto", axis === "x" ? "cursor-ns-resize" : "cursor-ew-resize")}
        onPointerDown={onPointerDown}
      >
        <title>{children}</title>
      </ellipse>
    </g>
  );
}
