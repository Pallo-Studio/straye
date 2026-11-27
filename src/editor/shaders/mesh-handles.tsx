import { meshPoints, type ShaderFill, shaderParams } from "@straye/doc";
import { useRef } from "react";
import { type Quad, quadOf, toLocal, toWorld } from "../canvas/geometry";
import { useEditor, useView } from "../store";
import { useTokenResolver } from "./layer";
import { boxToShader, shaderToBox } from "./mesh-space";

// A mesh gradient's colour spots as handles on the canvas, shown while the shader editor's "Edit points" is on.
// Dragging a spot moves where its colour sits at frame 0; the animation still carries it around that place. Each
// handle wears its colour, so it's clear which spot is which.

export function MeshHandles() {
  const store = useEditor();
  const id = useView((view) => view.meshEdit);
  const camera = useView((view) => view.camera);
  useView((view) => view.layoutTick);
  const resolve = useTokenResolver();
  const drag = useRef<number | null>(null);
  const node = store.node(id);
  const quad = node ? quadOf(store, node.id) : null;
  if (node?.shader?.shader !== "mesh-gradient" || !quad || !store.view.selection.includes(node.id)) return null;
  const fill = node.shader;
  const q: Quad = quad;
  const params = shaderParams(fill);
  const colors = Array.isArray(params.colors) ? params.colors : [];
  const points = meshPoints(fill);

  const toScreen = (x: number, y: number) => {
    const v = toWorld(q.angle, x - q.width / 2, y - q.height / 2);
    return { x: (q.cx + v.x) * camera.zoom + camera.x, y: (q.cy + v.y) * camera.zoom + camera.y };
  };
  const move = (index: number, clientX: number, clientY: number) => {
    const world = store.toWorld(clientX, clientY);
    const v = toLocal(q.angle, world.x - q.cx, world.y - q.cy);
    const current = store.node(node.id)?.shader;
    if (!current) return;
    const place = boxToShader(v.x + q.width / 2, v.y + q.height / 2, shaderParams(current), q.width, q.height);
    const next: ShaderFill = { ...current, points: meshPoints(current) };
    (next.points as [number, number][])[index] = [round(place[0]), round(place[1])];
    store.edit((doc) => doc.setShader([node.id], next));
  };

  return (
    <>
      {points.map((point, i) => {
        const local = shaderToBox(point, params, q.width, q.height);
        const at = toScreen(local.x, local.y);
        return (
          <div
            key={i}
            data-mesh-handle={i}
            title={`Colour ${i + 1}`}
            className="pointer-events-auto absolute size-3.5 cursor-grab rounded-full border-2 border-white shadow-[0_0_0_1px_var(--color-accent),0_2px_6px_rgb(0_0_0/0.3)] active:cursor-grabbing"
            style={{ left: at.x - 7, top: at.y - 7, background: resolve(colors[i] ?? "#000") }}
            onPointerDown={(event) => {
              event.stopPropagation();
              event.preventDefault();
              try {
                event.currentTarget.setPointerCapture(event.pointerId);
              } catch {
                // Synthetic pointers can't be captured; moves still arrive.
              }
              store.checkpoint();
              drag.current = i;
            }}
            onPointerMove={(event) => {
              if (drag.current === i) move(i, event.clientX, event.clientY);
            }}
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

const round = (value: number) => Math.round(value * 1000) / 1000;
