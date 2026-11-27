import { grid } from "@straye/doc";
import { useLayoutEffect, useRef, useState } from "react";
import { worldAngle } from "../canvas/geometry";
import { type EditorStore, type Rect, useEditor, useView } from "../store";

// CSS grid on the canvas: a selected grid (or the grid a selected layer sits in) shows its tracks as translucent
// bands, each column and row labelled with its size as written, and a handle on every edge between tracks that
// drags the track sizes (grid.ts does the arithmetic). Unselected grids show nothing: tinting every grid on the page
// painted coloured blocks into every half-empty cell, which on a dark board read as part of the design. The browser
// lays the grid out; this only reads the sizes it resolved.

const PINK = "#F2366B";

/** A grid as laid out, in world coordinates: its content box and where each track starts and ends. */
export type GridMeasure = {
  id: string;
  content: Rect;
  columns: { start: number; end: number }[];
  rows: { start: number; end: number }[];
  columnSizes: number[];
  rowSizes: number[];
  columnGap: number;
  rowGap: number;
};

/** Measures a grid frame from the DOM, or null when it isn't drawn, isn't a grid, or is rotated. */
export function measureGrid(store: EditorStore, id: string): GridMeasure | null {
  const node = store.node(id);
  const element = store.elements.get(id);
  const rect = store.rect(id);
  if (node?.styles.display !== "grid" || !element || !rect) return null;
  if (Math.abs(worldAngle(store, id) % 360) > 0.001) return null;
  const cs = getComputedStyle(element);
  const n = (value: string) => Number.parseFloat(value) || 0;
  // Computed lengths are CSS pixels, which are world units on the canvas (the camera scales the whole world).
  const scale = element.offsetWidth ? rect.width / element.offsetWidth : 1;
  const left = rect.x + (n(cs.borderLeftWidth) + n(cs.paddingLeft)) * scale;
  const top = rect.y + (n(cs.borderTopWidth) + n(cs.paddingTop)) * scale;
  const content = {
    x: left,
    y: top,
    width: element.clientWidth * scale - (n(cs.paddingLeft) + n(cs.paddingRight)) * scale,
    height: element.clientHeight * scale - (n(cs.paddingTop) + n(cs.paddingBottom)) * scale,
  };
  const columnSizes = grid.resolvedSizes(cs.gridTemplateColumns);
  const rowSizes = grid.resolvedSizes(cs.gridTemplateRows);
  const columnGap = n(cs.columnGap);
  const rowGap = n(cs.rowGap);
  const along = (spans: { start: number; end: number }[], origin: number) =>
    spans.map((span) => ({ start: origin + span.start * scale, end: origin + span.end * scale }));
  return {
    id,
    content,
    columns: along(grid.trackSpans(columnSizes, columnGap), left),
    rows: along(grid.trackSpans(rowSizes, rowGap), top),
    columnSizes,
    rowSizes,
    columnGap,
    rowGap,
  };
}

/**
 * The cell a point falls in (1-based lines), and the box an item spanning `span` cells from there covers. Below
 * the last row is a new row, which the grid makes when the item lands there.
 */
export function gridCellAt(
  measure: GridMeasure,
  point: { x: number; y: number },
  span: { columns: number; rows: number } = { columns: 1, rows: 1 },
): { column: number; row: number; rect: Rect } | null {
  if (!measure.columns.length) return null;
  const columnIndex = grid.trackAt(measure.columns, point.x);
  const lastRow = measure.rows[measure.rows.length - 1];
  let rowIndex = measure.rows.length ? grid.trackAt(measure.rows, point.y) : 0;
  let rows = measure.rows;
  if (!lastRow || point.y > lastRow.end + measure.rowGap) {
    // A new row under the last one, as tall as the last (or the column width when there are none).
    const height = lastRow
      ? lastRow.end - lastRow.start
      : (measure.columns[0]?.end ?? 0) - (measure.columns[0]?.start ?? 0);
    const start = lastRow ? lastRow.end + measure.rowGap : measure.content.y;
    rows = [...measure.rows, { start, end: start + height }];
    rowIndex = rows.length - 1;
  }
  const columnSpan = Math.max(1, Math.min(span.columns, measure.columns.length - columnIndex));
  const first = measure.columns[columnIndex] as { start: number; end: number };
  const last = measure.columns[columnIndex + columnSpan - 1] as { start: number; end: number };
  const rowFirst = rows[rowIndex] as { start: number; end: number };
  const rowLast = rows[Math.min(rows.length - 1, rowIndex + Math.max(1, span.rows) - 1)] as {
    start: number;
    end: number;
  };
  return {
    column: columnIndex + 1,
    row: rowIndex + 1,
    rect: { x: first.start, y: rowFirst.start, width: last.end - first.start, height: rowLast.end - rowFirst.start },
  };
}

/** The grid to show for a selection: a selected grid, or the grid a selected layer is an item of. */
function focusGrid(store: EditorStore, view: EditorStore["view"]): string | null {
  if (view.gridDrop) return view.gridDrop.gridId;
  const [id] = view.selection;
  const node = store.node(id);
  if (!node) return null;
  if (node.styles.display === "grid" && view.selection.length === 1) return node.id;
  if (
    store.isGridParent(node.parentId) &&
    view.selection.every((other) => store.node(other)?.parentId === node.parentId)
  )
    return node.parentId;
  return null;
}

/** Each track's size as written in the template, or its resolved size where the template doesn't say. */
function trackLabels(template: string | undefined, sizes: number[], implicit: string | undefined): string[] {
  const tracks = grid.expandTracks(grid.parseTracks(template));
  return sizes.map((size, i) => {
    const track = tracks?.[i];
    // minmax(0, 1fr) is how a flexible track is usually written: it reads as 1fr.
    if (track?.kind === "minmax" && /^0(px)?$/.test(track.min)) return grid.formatTrack(track.max);
    if (track) return grid.formatTrack(track);
    if (!tracks && template) return `${Math.round(size)}`;
    return implicit && implicit !== "auto" ? implicit : "auto";
  });
}

type Drag = {
  axis: "columns" | "rows";
  index: number;
  start: { x: number; y: number };
  template: string;
  sizes: number[];
};

export function GridOverlay() {
  const store = useEditor();
  const view = useView((v) => v);
  const [measured, setMeasured] = useState<{ focus: GridMeasure | null }>({ focus: null });
  const drag = useRef<Drag | null>(null);
  const [active, setActive] = useState<string | null>(null);

  // Re-measures on every view change (camera, layout).
  useLayoutEffect(() => {
    const focusId = focusGrid(store, view);
    const focus = focusId ? measureGrid(store, focusId) : null;
    const next = { focus };
    setMeasured((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
  }, [store, view]);

  const { camera } = view;
  const sx = (x: number) => x * camera.zoom + camera.x;
  const sy = (y: number) => y * camera.zoom + camera.y;
  const focus = measured.focus;
  const node = focus ? store.node(focus.id) : null;
  const editable = !!focus && !view.readOnly && !store.isLocked(focus.id) && view.tool === "move" && !view.ghost;

  const bands = (m: GridMeasure, opacity: number) =>
    m.columns.map((column, i) => (
      <div
        key={`${m.id}c${i}`}
        className="absolute"
        style={{
          left: sx(column.start),
          top: sy(m.content.y),
          width: (column.end - column.start) * camera.zoom,
          height: m.content.height * camera.zoom,
          background: PINK,
          opacity,
        }}
      />
    ));

  const onMove = (event: React.PointerEvent) => {
    const state = drag.current;
    if (!state || !focus) return;
    const along = state.axis === "columns" ? event.clientX - state.start.x : event.clientY - state.start.y;
    const delta = Math.round(along / camera.zoom);
    const prop = state.axis === "columns" ? "gridTemplateColumns" : "gridTemplateRows";
    store.edit((doc) =>
      doc.updateStyles(focus.id, { [prop]: grid.resizeTrack(state.template, state.index, state.sizes, delta) }),
    );
  };

  const handle = (axis: "columns" | "rows", index: number, x: number, y: number) => {
    const key = `${axis}${index}`;
    const vertical = axis === "columns";
    return (
      <div
        key={key}
        data-grid-handle={key}
        className="pointer-events-auto absolute rounded-full bg-white"
        style={{
          left: x - (vertical ? 4 : 12),
          top: y - (vertical ? 12 : 4),
          width: vertical ? 8 : 24,
          height: vertical ? 24 : 8,
          boxShadow: `0 0 0 1.5px ${PINK}, 0 1px 2px rgb(14 18 27 / 0.2)`,
          cursor: vertical ? "ew-resize" : "ns-resize",
          background: active === key ? PINK : "white",
        }}
        title={vertical ? "Drag to resize the columns" : "Drag to resize the rows"}
        onPointerDown={(event) => {
          if (event.button !== 0 || !focus || !node) return;
          event.stopPropagation();
          event.preventDefault();
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // Synthetic pointers can't be captured; moves still arrive.
          }
          const sizes = vertical ? focus.columnSizes : focus.rowSizes;
          const written = vertical ? node.styles.gridTemplateColumns : node.styles.gridTemplateRows;
          // Rows the grid made itself have no template yet: start from what they are, then size the dragged one.
          const template = written ?? sizes.map(() => "auto").join(" ");
          store.checkpoint();
          drag.current = { axis, index, start: { x: event.clientX, y: event.clientY }, template, sizes };
          setActive(key);
        }}
        onPointerMove={onMove}
        onPointerUp={() => {
          drag.current = null;
          setActive(null);
          store.checkpoint();
        }}
      />
    );
  };

  if (!focus) return null;
  // The Inspect tab measures with its own red lines (inspect/overlay.tsx); track handles and labels over them
  // would read as distances, and Inspect never edits.
  if (view.rightTab === "inspect") return null;
  const columnLabels =
    focus && node ? trackLabels(node.styles.gridTemplateColumns, focus.columnSizes, node.styles.gridAutoColumns) : [];
  const rowLabels =
    focus && node ? trackLabels(node.styles.gridTemplateRows, focus.rowSizes, node.styles.gridAutoRows) : [];
  const busy = !!(view.marquee || view.draft);

  return (
    <>
      {focus && !busy && (
        <>
          {bands(focus, 0.08)}
          {focus.rows.slice(1).map((row, i) => (
            <div
              key={`r${i}`}
              className="absolute"
              style={{
                left: sx(focus.content.x),
                top: sy(row.start - focus.rowGap / 2) - 0.5,
                width: focus.content.width * camera.zoom,
                height: 1,
                background: PINK,
                opacity: 0.35,
              }}
            />
          ))}
          {focus.columns.map((column, i) => (
            <span
              hidden={(column.end - column.start) * camera.zoom < 30}
              key={`cl${i}`}
              className="absolute -translate-x-1/2 rounded-[5px] px-1.5 py-px font-mono text-[11px] leading-[14px] font-medium whitespace-nowrap text-white"
              style={{ left: sx((column.start + column.end) / 2), top: sy(focus.content.y) - 22, background: PINK }}
            >
              {columnLabels[i]}
            </span>
          ))}
          {focus.rows.map((row, i) => (
            <span
              key={`rl${i}`}
              className="absolute -translate-x-full -translate-y-1/2 rounded-[5px] px-1 py-px font-mono text-[10px] leading-[14px] font-medium whitespace-nowrap text-white"
              style={{ left: sx(focus.content.x) - 6, top: sy((row.start + row.end) / 2), background: PINK }}
            >
              {rowLabels[i]}
            </span>
          ))}
          {editable &&
            focus.columns
              .slice(0, -1)
              .map((column, i) => handle("columns", i, sx(column.end + focus.columnGap / 2), sy(focus.content.y) - 15))}
          {editable &&
            focus.rows
              .slice(0, -1)
              .map((row, i) => handle("rows", i, sx(focus.content.x) + 14, sy(row.end + focus.rowGap / 2)))}
        </>
      )}
      {view.gridDrop && (
        <>
          <div
            className="absolute rounded-[4px]"
            style={{
              left: sx(view.gridDrop.rect.x),
              top: sy(view.gridDrop.rect.y),
              width: view.gridDrop.rect.width * camera.zoom,
              height: view.gridDrop.rect.height * camera.zoom,
              background: "rgb(41 111 240 / 0.08)",
              boxShadow: "inset 0 0 0 1.5px var(--color-accent)",
            }}
          />
          <span
            className="absolute -translate-x-1/2 rounded-[5px] bg-accent px-1.5 py-[3px] font-mono text-[11px] leading-[14px] font-medium whitespace-nowrap text-white"
            style={{
              left: sx(view.gridDrop.rect.x + view.gridDrop.rect.width / 2),
              top: sy(view.gridDrop.rect.y + view.gridDrop.rect.height) + 8,
            }}
          >
            {view.gridDrop.label}
          </span>
        </>
      )}
    </>
  );
}
