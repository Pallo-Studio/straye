import { breakpointFrames, counterpartIds, type NodeData, rangeLabel } from "@straye/doc";
import { type CSSProperties, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ComponentGlyph, ComponentSetGlyph, InstanceGlyph, SlotGlyph } from "../panels/component-icons";
import { type Camera, type Rect, useEditor, useView } from "../store";
import { BoardLabels } from "./board-labels";
import { corners, groupQuad, type Point, type Quad, quadOf } from "./geometry";
import { type Handle, type Interactions, naturalSize } from "./interactions";
import { ToolOverlays } from "./tool-overlays";

// Everything drawn over the canvas in screen space, so it stays crisp at any zoom: artboard labels, the hover and
// selection outlines, resize handles, the size badge, marquee, snapping guides, distances and drop lines.

const GUIDE = "#F2366B";

type Measured = {
  boards: {
    id: string;
    name: string;
    rect: Rect;
    selected: boolean;
    kind: ReturnType<typeof componentKind>;
    /** The screens a frame of a responsive design applies to, and whether it is the base. */
    responsive: { range: string; base: boolean } | null;
  }[];
  /** The selected layers in the other frames of their responsive design (breakpoints.ts), outlined dashed. */
  mirrors: Quad[];
  /** Outlines follow each node's own rotation (geometry.ts). */
  hover: Quad | null;
  selected: Quad[];
  /** One node's box, or the selection's upright bounds. */
  box: Quad | null;
  dropTarget: Rect | null;
};

type Label = Omit<Measured["boards"][number], "rect" | "selected">;

const EMPTY: Measured = { boards: [], mirrors: [], hover: null, selected: [], box: null, dropTarget: null };

function toScreen(rect: Rect, camera: Camera): Rect {
  return {
    x: rect.x * camera.zoom + camera.x,
    y: rect.y * camera.zoom + camera.y,
    width: rect.width * camera.zoom,
    height: rect.height * camera.zoom,
  };
}

const fmt = (value: number) => String(Math.round(value * 100) / 100);

export function Overlay({ interactions }: { interactions: Interactions }) {
  const store = useEditor();
  const view = useView((v) => v);
  const [measured, setMeasured] = useState<Measured>(EMPTY);
  const { camera } = view;

  const { selection, hover, dropTarget, layoutTick, pageId, widthPreview, editingText, preview, docTick } = view;
  // What each artboard's label says only depends on the top-level nodes: worked out again when one of them changes,
  // not on every edit inside an artboard (a drag) and never per layout tick.
  const labelCache = useRef<{ roots: (NodeData | undefined)[]; labels: Label[] } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: docTick follows the doc.
  const labels = useMemo(() => {
    const ids = store.childIds(null);
    const roots = ids.map((id) => store.node(id));
    const cached = labelCache.current;
    if (cached && cached.roots.length === roots.length && cached.roots.every((node, i) => node === roots[i]))
      return cached.labels;
    // Breakpoints are top-level frames naming their base: the responsive designs on the page, from the cache.
    const responsiveBases = new Set<string>();
    for (const node of roots) if (node?.breakpoint) responsiveBases.add(node.breakpoint.baseId);
    const next = roots.flatMap((node): Label[] => {
      if (node?.type !== "frame" || node.hidden) return [];
      const frame =
        node.breakpoint || responsiveBases.has(node.id)
          ? breakpointFrames(store.doc, node.id).find((each) => each.id === node.id)
          : undefined;
      const responsive = frame ? { range: rangeLabel(frame), base: frame.base } : null;
      return [{ id: node.id, name: node.name, kind: componentKind(node), responsive }];
    });
    labelCache.current = { roots, labels: next };
    return next;
  }, [store, docTick, pageId]);
  // Boxes come from the layout cache (layout-cache.ts): from the model where the doc says where a layer is, else
  // read from the DOM once and kept until an edit moves it, so a drag doesn't make the browser lay out the page again
  // halfway through each frame. Measured once the world is drawn, so DOM reads match what is on screen. Boxes are in
  // world units, which panning and zooming don't change: the camera is applied when drawing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: layoutTick, pageId, widthPreview, editingText and preview (token values) change what is on screen.
  useLayoutEffect(() => {
    const picked = new Set(selection);
    const boards = labels
      .map((label) => {
        const rect = store.rect(label.id);
        return rect ? { ...label, rect, selected: picked.has(label.id) } : null;
      })
      .filter((board): board is Measured["boards"][number] => board !== null);
    const selected = selection.map((id) => quadOf(store, id)).filter((quad): quad is Quad => quad !== null);
    // A selected image fill's natural size is read ahead, so Ctrl can crop from the first resize.
    const image = /url\(["']?(.*?)["']?\)/.exec(store.node(selection[0])?.styles.backgroundImage ?? "")?.[1];
    if (image && selection.length === 1) naturalSize(image);
    const box =
      selected.length === 1 ? (selected[0] as Quad) : selected.length > 1 ? groupQuad(store, selection) : null;
    const hovered = hover && !picked.has(hover) ? quadOf(store, hover) : null;
    const target = dropTarget ? store.rect(dropTarget) : null;
    // Selecting a layer of a responsive design marks the same layer in its other frames.
    // Only a layer in a responsive design has counterparts; finding them reads the doc, so others skip it.
    const responsive = new Set(labels.filter((label) => label.responsive).map((label) => label.id));
    const mirrors =
      selection.length <= 8 && responsive.size && selection.some((id) => responsive.has(store.layout.rootOf(id)))
        ? selection
            .flatMap((id) => (store.node(id) ? counterpartIds(store.doc, id) : []))
            .map((id) => quadOf(store, id))
            .filter((quad): quad is Quad => quad !== null)
        : [];
    const next: Measured = { boards, mirrors, hover: hovered, selected, box, dropTarget: target };
    setMeasured((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
  }, [store, labels, selection, hover, dropTarget, layoutTick, pageId, widthPreview, editingText, preview]);

  const screen = (rect: Rect) => toScreen(rect, camera);
  const screenQuad = (quad: Quad): Quad => ({
    cx: quad.cx * camera.zoom + camera.x,
    cy: quad.cy * camera.zoom + camera.y,
    width: quad.width * camera.zoom,
    height: quad.height * camera.zoom,
    angle: quad.angle,
    ...(quad.points
      ? { points: quad.points.map((p) => ({ x: p.x * camera.zoom + camera.x, y: p.y * camera.zoom + camera.y })) }
      : {}),
  });
  // The same function while the canvas is, so a pan doesn't render the labels again.
  const label = useCallback(
    (board: Measured["boards"][number], place: { left: number; top: number; maxWidth: number }) => (
      <div
        key={board.id}
        // The spare pixel keeps the last letter whole: the clip's edge falls on a whole pixel, the text's may not.
        className="pointer-events-auto absolute w-max cursor-default truncate pr-px text-xs leading-4 tracking-[-0.01em] select-none"
        style={{
          // Never wider than its frame: zoomed out, a phone frame's label would run over its neighbour's.
          ...place,
          color: board.kind
            ? "var(--color-violet)"
            : board.selected
              ? "var(--color-accent-text)"
              : "var(--color-text-2)",
        }}
        onPointerDown={(event) => interactions.pressLabel(event, board.id)}
        onPointerEnter={() => store.set({ hover: board.id })}
        onPointerLeave={() => store.set({ hover: null })}
      >
        {board.kind && (
          <span className="mr-1 inline-flex align-[-1px]">
            {board.kind === "main" ? (
              <ComponentGlyph size={11} />
            ) : board.kind === "set" ? (
              <ComponentSetGlyph size={11} />
            ) : (
              <InstanceGlyph size={10} />
            )}
          </span>
        )}
        {board.name}
        {board.responsive && (
          <span className="ml-1.5 font-mono text-[11px] text-text-2">
            {board.responsive.range}
            {board.responsive.base && <span className="ml-1.5 font-sans text-text-3">Base</span>}
          </span>
        )}
      </div>
    ),
    [store, interactions],
  );
  const showHandles =
    !view.readOnly &&
    view.selection.length > 0 &&
    view.selection.every((id) => !store.isLocked(id)) &&
    !view.editingText &&
    !view.ghost &&
    view.tool === "move" &&
    !view.pathEdit;
  const busy = !!(view.marquee || view.ghost || view.draft);
  // Components, sets, instances and the layers inside instances are outlined in violet, as their layer rows are.
  const violet = (id: string | null) => !!id && componentKind(store.node(id)) !== null;
  const selectionTone = view.selection.some(violet) ? VIOLET : undefined;
  const hoverTone = violet(view.hover) ? VIOLET : undefined;
  const slot = view.selection.length === 1 ? store.node(view.selection[0])?.slot?.name : undefined;

  return (
    // On a layer of its own: outlines and handles repaint without repainting the canvas under them.
    <div
      data-overlay
      className="pointer-events-none absolute inset-0 overflow-hidden will-change-transform"
      aria-hidden
    >
      <BoardLabels boards={measured.boards}>{label}</BoardLabels>

      {measured.dropTarget && <Outline rect={screen(measured.dropTarget)} width={2} />}
      {!busy &&
        measured.mirrors.map((quad, i) => {
          const q = screenQuad(quad);
          if (q.points) return <PolygonOutline key={i} points={q.points} width={1.5} dashed />;
          return (
            <div
              // Keyed by place: the same layer can show in several breakpoints at one size.
              key={i}
              data-mirror-outline=""
              className="absolute rounded-[1px]"
              style={{
                left: q.cx - q.width / 2 - 1,
                top: q.cy - q.height / 2 - 1,
                width: q.width + 2,
                height: q.height + 2,
                transform: q.angle ? `rotate(${q.angle}deg)` : undefined,
                outline: "1.5px dashed var(--color-accent-light)",
              }}
            />
          );
        })}
      {measured.hover && !busy && (
        <div className="contents" style={hoverTone}>
          <QuadOutline quad={screenQuad(measured.hover)} width={1.5} />
        </div>
      )}
      <div className="contents" style={selectionTone}>
        {measured.selected.length > 1 &&
          // Keyed by place in the selection: two layers can share a box exactly (a paste on top), and keys made
          // from the box collided, leaving an outline behind on the screen after the selection changed.
          measured.selected.map((quad, i) => <QuadOutline key={i} quad={screenQuad(quad)} width={1} />)}
        {measured.box && !view.ghost && <QuadOutline quad={screenQuad(measured.box)} width={1.5} />}

        {measured.box && showHandles && <Handles quad={screenQuad(measured.box)} interactions={interactions} />}
        {measured.box && slot && !view.ghost && (
          // A selected slot is named on its top left, as the 08 Components boards show it.
          <div
            className="absolute flex items-center gap-1 rounded-[5px] bg-violet px-1.5 py-0.5 text-[11px] leading-[14px] font-semibold text-white"
            style={{ left: boundsOf(screenQuad(measured.box)).x + 4, top: boundsOf(screenQuad(measured.box)).y + 4 }}
          >
            <SlotGlyph size={10} />
            {slot}
          </div>
        )}
        {measured.box && !view.ghost && !view.editingText && (
          <SizeBadge
            rect={boundsOf(screenQuad(measured.box))}
            width={measured.box.width}
            height={measured.box.height}
          />
        )}
      </div>

      {view.marquee && (
        <div className="absolute border border-accent bg-accent/10" style={rectStyle(screen(view.marquee))} />
      )}
      {view.draft && (
        <>
          <div className="absolute border-[1.5px] border-accent" style={rectStyle(screen(view.draft))} />
          <SizeBadge rect={screen(view.draft)} width={view.draft.width} height={view.draft.height} />
        </>
      )}
      {view.ghost && (
        <div
          className="absolute border-[1.5px] border-dashed border-accent bg-accent/5"
          style={rectStyle(screen(view.ghost))}
        />
      )}
      {view.dropLine && (
        <div
          className="absolute rounded-full bg-accent"
          style={lineStyle(
            view.dropLine.x1 * camera.zoom + camera.x,
            view.dropLine.y1 * camera.zoom + camera.y,
            view.dropLine.x2 * camera.zoom + camera.x,
            view.dropLine.y2 * camera.zoom + camera.y,
            3,
          )}
        />
      )}

      {view.guides.map((guide) => {
        const at = guide.axis === "x" ? guide.at * camera.zoom + camera.x : guide.at * camera.zoom + camera.y;
        const from = guide.axis === "x" ? guide.from * camera.zoom + camera.y : guide.from * camera.zoom + camera.x;
        const to = guide.axis === "x" ? guide.to * camera.zoom + camera.y : guide.to * camera.zoom + camera.x;
        const style: CSSProperties =
          guide.axis === "x"
            ? { left: at - 0.5, top: from, width: 1, height: to - from }
            : { top: at - 0.5, left: from, height: 1, width: to - from };
        return (
          <div
            key={`${guide.axis}${guide.at}${guide.from}`}
            className="absolute"
            style={{ ...style, background: GUIDE }}
          />
        );
      })}

      {view.measures.map((measure) => {
        const horizontal = measure.axis === "x";
        const at = horizontal ? measure.at * camera.zoom + camera.y : measure.at * camera.zoom + camera.x;
        const from = horizontal ? measure.from * camera.zoom + camera.x : measure.from * camera.zoom + camera.y;
        const to = horizontal ? measure.to * camera.zoom + camera.x : measure.to * camera.zoom + camera.y;
        const length = measure.to - measure.from;
        return (
          <div key={`${measure.axis}${measure.at}${measure.from}`}>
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
              {fmt(length)}
            </div>
          </div>
        );
      })}
      <ToolOverlays />
    </div>
  );
}

const VIOLET = { "--color-accent": "var(--color-violet)" } as CSSProperties;

/** Which component mark a layer gets, if any: a main, a component set, or an instance (or a layer inside one). */
function componentKind(node: NodeData | undefined): "main" | "set" | "instance" | null {
  if (!node) return null;
  if (node.component) return "main";
  if (node.componentSet) return "set";
  // A breakpoint draws its base design's layers, which are no component's.
  if (node.source?.breakpoint && !node.instance) return null;
  if (node.instance || node.source || node.slot) return "instance";
  return null;
}

function rectStyle(rect: Rect): CSSProperties {
  return { left: rect.x, top: rect.y, width: rect.width, height: rect.height };
}

function lineStyle(x1: number, y1: number, x2: number, y2: number, thickness: number): CSSProperties {
  if (x1 === x2)
    return { left: x1 - thickness / 2, top: Math.min(y1, y2), width: thickness, height: Math.abs(y2 - y1) };
  return { top: y1 - thickness / 2, left: Math.min(x1, x2), height: thickness, width: Math.abs(x2 - x1) };
}

function Outline({ rect, width }: { rect: Rect; width: number }) {
  return (
    <div
      className="absolute"
      style={{
        left: rect.x - width / 2,
        top: rect.y - width / 2,
        width: rect.width + width,
        height: rect.height + width,
        boxShadow: `inset 0 0 0 ${width}px var(--color-accent)`,
      }}
    />
  );
}

function SizeBadge({ rect, width, height }: { rect: Rect; width: number; height: number }) {
  return (
    <div
      className="absolute -translate-x-1/2 rounded-[5px] bg-accent px-1.5 py-[3px] font-mono text-[11px] leading-[14px] font-medium whitespace-nowrap text-white"
      style={{ left: rect.x + rect.width / 2, top: rect.y + rect.height + 8 }}
    >
      {fmt(width)} × {fmt(height)}
    </div>
  );
}

const CURSORS: Record<Handle, string> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
};

/** The upright bounds of a quad, for placing the size badge under it. */
function boundsOf(quad: Quad): Rect {
  const points = corners(quad);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
}

/** An outline through four projected corners: a layer drawn in 3D (geometry.ts projectedQuad). */
function PolygonOutline({ points, width, dashed }: { points: Point[]; width: number; dashed?: boolean }) {
  const bounds = {
    x: Math.min(...points.map((p) => p.x)) - width,
    y: Math.min(...points.map((p) => p.y)) - width,
    width: Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x)) + width * 2,
    height: Math.max(...points.map((p) => p.y)) - Math.min(...points.map((p) => p.y)) + width * 2,
  };
  return (
    <svg
      data-quad-outline=""
      className="absolute overflow-visible"
      style={{ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }}
      aria-hidden
    >
      <polygon
        points={points.map((p) => `${p.x - bounds.x},${p.y - bounds.y}`).join(" ")}
        fill="none"
        stroke={dashed ? "var(--color-accent-light)" : "var(--color-accent)"}
        strokeWidth={width}
        strokeDasharray={dashed ? "4 3" : undefined}
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** An outline that turns with its node. */
function QuadOutline({ quad, width }: { quad: Quad; width: number }) {
  if (quad.points) return <PolygonOutline points={quad.points} width={width} />;
  if (!quad.angle) {
    return (
      <Outline
        rect={{ x: quad.cx - quad.width / 2, y: quad.cy - quad.height / 2, width: quad.width, height: quad.height }}
        width={width}
      />
    );
  }
  return (
    <div
      className="absolute"
      style={{
        left: quad.cx - quad.width / 2 - width / 2,
        top: quad.cy - quad.height / 2 - width / 2,
        width: quad.width + width,
        height: quad.height + width,
        transform: `rotate(${quad.angle}deg)`,
        boxShadow: `inset 0 0 0 ${width}px var(--color-accent)`,
      }}
    />
  );
}

/** The resize cursor for a handle, turned with the box to the nearest of the four resize cursors. */
function cursorFor(handle: Handle, angle: number): string {
  const order: Handle[] = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];
  const step = Math.round((((angle % 360) + 360) % 360) / 45);
  const turned = order[(order.indexOf(handle) + step) % 8] as Handle;
  return CURSORS[turned];
}

// Rotating: a curved arrow, drawn as an SVG cursor (no native one exists).
const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><path d="M4 9a6 6 0 1 1 3 5.2" fill="none" stroke="white" stroke-width="3.5" stroke-linecap="round"/><path d="M4 9a6 6 0 1 1 3 5.2" fill="none" stroke="black" stroke-width="1.5" stroke-linecap="round"/><path d="M1.5 7.5 4 10.5 6.8 7.8" fill="none" stroke="black" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>')}") 10 10, grab`;

/** On screen, a box narrower or shorter than this keeps its edge handles outside it (see Handles). */
const SMALL_BOX = 32;
/** On screen, a box narrower or shorter than this shows no corner handles (see Handles). */
const TINY_BOX = 12;

/**
 * Handles on a box drawn in 3D: at its projected corners, turned with nothing. Resizing still edits the layer's own
 * width and height, as Figma does; the edges have no strips, since a projected edge has no one direction.
 */
function ProjectedHandles({
  points,
  angle,
  interactions,
}: {
  points: Point[];
  angle: number;
  interactions: Interactions;
}) {
  const order: Handle[] = ["nw", "ne", "se", "sw"];
  return (
    <>
      {points.map((point, i) => (
        <div
          key={`r${order[i]}`}
          data-rotate={order[i]}
          className="pointer-events-auto absolute size-4"
          style={{
            left: point.x - 8 + (i === 1 || i === 2 ? 8 : -8),
            top: point.y - 8 + (i >= 2 ? 8 : -8),
            cursor: ROTATE_CURSOR,
          }}
          onPointerDown={(event) => interactions.beginRotate(event)}
        />
      ))}
      {points.map((point, i) => (
        <div
          key={order[i]}
          data-handle={order[i]}
          className="pointer-events-auto absolute size-2 border-[1.5px] border-accent bg-white"
          style={{ left: point.x - 4, top: point.y - 4, cursor: cursorFor(order[i] as Handle, angle) }}
          onPointerDown={(event) => interactions.beginResize(event, order[i] as Handle)}
        />
      ))}
    </>
  );
}

function Handles({ quad, interactions }: { quad: Quad; interactions: Interactions }) {
  if (quad.points) return <ProjectedHandles points={quad.points} angle={quad.angle} interactions={interactions} />;
  const edge = 8;
  const { cx, cy, width: w, height: h, angle } = quad;
  // The edge strips straddle the outline, half inside. On a small box that inner half covers most of it (a button,
  // a tag, a one-line label at low zoom), so there they sit just outside and a click inside reaches the layer.
  const inside = w < SMALL_BOX || h < SMALL_BOX ? 0 : edge / 2;
  // A box only a few pixels across on screen gets no corner handles or rotation zones: they would cover it whole.
  // Zooming in brings them back; the edge strips still resize it.
  const tiny = w < TINY_BOX || h < TINY_BOX;
  // Everything is laid out upright in a box centred on the node, and the box is turned by the node's rotation.
  const frame: CSSProperties = {
    left: cx - w / 2,
    top: cy - h / 2,
    width: w,
    height: h,
    transform: angle ? `rotate(${angle}deg)` : undefined,
  };
  const edges: { handle: Handle; style: CSSProperties }[] = [
    { handle: "n", style: { left: 0, top: inside - edge, width: w, height: edge } },
    { handle: "s", style: { left: 0, top: h - inside, width: w, height: edge } },
    { handle: "w", style: { left: inside - edge, top: 0, width: edge, height: h } },
    { handle: "e", style: { left: w - inside, top: 0, width: edge, height: h } },
  ];
  const cornerHandles: { handle: Handle; x: number; y: number }[] = tiny
    ? []
    : [
        { handle: "nw", x: 0, y: 0 },
        { handle: "ne", x: w, y: 0 },
        { handle: "sw", x: 0, y: h },
        { handle: "se", x: w, y: h },
      ];
  return (
    <div className="absolute" style={frame}>
      {cornerHandles.map(({ handle, x, y }) => (
        <div
          key={`r${handle}`}
          data-rotate={handle}
          className="pointer-events-auto absolute size-4"
          style={{
            left: x - (x === 0 ? 16 : 0),
            top: y - (y === 0 ? 16 : 0),
            cursor: ROTATE_CURSOR,
          }}
          onPointerDown={(event) => interactions.beginRotate(event)}
        />
      ))}
      {edges.map(({ handle, style }) => (
        <div
          key={handle}
          data-handle={handle}
          className="pointer-events-auto absolute"
          style={{ ...style, cursor: cursorFor(handle, angle) }}
          onPointerDown={(event) => interactions.beginResize(event, handle)}
        />
      ))}
      {cornerHandles.map(({ handle, x, y }) => (
        <div
          key={handle}
          data-handle={handle}
          className="pointer-events-auto absolute size-2 border-[1.5px] border-accent bg-white"
          style={{ left: x - 4, top: y - 4, cursor: cursorFor(handle, angle) }}
          onPointerDown={(event) => interactions.beginResize(event, handle)}
        />
      ))}
    </div>
  );
}
