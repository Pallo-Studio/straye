import { grid, type NodeData, px, type StyleInput } from "@straye/doc";
import { setFlex } from "../actions";
import { MinusIcon } from "../icons";
import { IconAction, NumberField, Row, Section, Seg, SelectField, TextField, Toggle } from "./controls";
import { common, useSelection } from "./use-selection";

// The Grid and Grid item sections: a frame laid out as a CSS grid (tracks, gaps, alignment, flow, named areas),
// and where a child sits in its grid (start line and span on each axis, an area, its own alignment). On the canvas
// the tracks show with handles to drag (tools/grid-overlay.tsx), and dragging a child moves it between cells.

const ALIGN = [
  { value: "normal", label: "Stretch" },
  { value: "start", label: "Start" },
  { value: "center", label: "Center" },
  { value: "end", label: "End" },
] as const;
type Align = (typeof ALIGN)[number]["value"];

const SELF = [{ value: "auto", label: "Auto" }, ...ALIGN.slice(1), { value: "stretch", label: "Stretch" }] as const;
type Self = (typeof SELF)[number]["value"];

const alignOf = (value: string | undefined): Align =>
  value === "start" || value === "flex-start"
    ? "start"
    : value === "center"
      ? "center"
      : value === "end" || value === "flex-end"
        ? "end"
        : "normal";

const selfOf = (value: string | undefined): Self =>
  value === "start" || value === "center" || value === "end" || value === "stretch" ? value : "auto";

/** A gap as its two axes, from the shorthand ("24px", "16px 24px") or the longhands. */
function gaps(styles: Record<string, string>): { row: number; column: number } {
  const [row = "0", column = row] = (styles.gap ?? "").split(/\s+/).filter(Boolean);
  return {
    row: px(styles.rowGap ?? row) ?? 0,
    column: px(styles.columnGap ?? column) ?? 0,
  };
}

export function GridSection() {
  const { store, nodes, readOnly, set } = useSelection();
  if (!nodes.length || !nodes.every((node) => node.type === "frame" && node.styles.display === "grid")) return null;
  const first = nodes[0] as NodeData;
  const columns = common(nodes, (node) => node.styles.gridTemplateColumns ?? "");
  const rows = common(nodes, (node) => node.styles.gridTemplateRows ?? "");
  const columnCount = columns === null ? null : grid.trackCount(columns || undefined);
  const rowCount = rows === null ? null : rows ? grid.trackCount(rows) : null;
  const gap = gaps(first.styles);
  const columnGap = common(nodes, (node) => gaps(node.styles).column);
  const rowGap = common(nodes, (node) => gaps(node.styles).row);
  const flow = common(nodes, (node) => node.styles.gridAutoFlow ?? "row");
  const dense = !!flow?.includes("dense");
  const direction = flow?.startsWith("column") ? "column" : "row";
  const autoFill = !!columns && grid.autoRepeats(grid.parseTracks(columns));
  const areas = common(nodes, (node) => node.styles.gridTemplateAreas ?? "");

  const setGaps = (next: { row: number; column: number }) =>
    set(
      next.row === next.column
        ? { gap: next.row || null, rowGap: null, columnGap: null }
        : { gap: null, rowGap: next.row, columnGap: next.column },
    );
  const setFlow = (nextDirection: string, nextDense: boolean) => {
    const value = `${nextDirection === "column" ? "column" : "row"}${nextDense ? " dense" : ""}`;
    set({ gridAutoFlow: value === "row" ? null : value });
  };
  const toggleAutoFill = (on: boolean) => {
    store.edit((doc) => {
      for (const node of nodes) {
        if (on) {
          // Each track keeps about the width it has now, and as many fit as the frame allows.
          const element = store.elements.get(node.id);
          const sizes = element ? grid.resolvedSizes(getComputedStyle(element).gridTemplateColumns) : [];
          const min = Math.max(40, Math.round(sizes[0] ?? 200));
          doc.updateStyles(node.id, { gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))` });
        } else {
          const element = store.elements.get(node.id);
          const count = element ? grid.resolvedSizes(getComputedStyle(element).gridTemplateColumns).length : 3;
          doc.updateStyles(node.id, { gridTemplateColumns: `repeat(${Math.max(1, count)}, minmax(0, 1fr))` });
        }
      }
    });
  };

  return (
    <Section
      title="Grid"
      action={
        <IconAction label="Remove grid" onClick={() => setFlex(store, false)} disabled={readOnly}>
          <MinusIcon size={13} />
        </IconAction>
      }
    >
      <Seg
        label="Layout"
        value="grid"
        disabled={readOnly}
        options={[
          { value: "flex", label: "Flex" },
          { value: "grid", label: "Grid" },
        ]}
        onChange={(value) => {
          if (value === "flex") setFlex(store, true);
        }}
      />
      <Row>
        <span className="w-[52px] shrink-0 text-xs leading-4 text-text-2">Columns</span>
        <NumberField
          className="w-[52px] shrink-0"
          title="Number of columns"
          value={columnCount}
          min={1}
          max={48}
          disabled={readOnly || autoFill}
          placeholder={autoFill ? "Auto" : "Mixed"}
          onChange={(v) => set({ gridTemplateColumns: grid.withTrackCount(columns || undefined, v) })}
        />
        <TextField
          className="min-w-0 flex-1"
          value={columns ?? ""}
          placeholder={columns === null ? "Mixed" : "none"}
          disabled={readOnly}
          onCommit={(text) => set({ gridTemplateColumns: text.trim() || null })}
        />
      </Row>
      <Row>
        <span className="w-[52px] shrink-0 text-xs leading-4 text-text-2">Rows</span>
        <NumberField
          className="w-[52px] shrink-0"
          title="Number of rows"
          value={rowCount}
          min={1}
          max={48}
          disabled={readOnly}
          placeholder="Auto"
          onChange={(v) => set({ gridTemplateRows: grid.withTrackCount(rows || "auto", v) })}
        />
        <TextField
          className="min-w-0 flex-1"
          value={rows ?? ""}
          placeholder={rows === null ? "Mixed" : "auto"}
          disabled={readOnly}
          onCommit={(text) => set({ gridTemplateRows: text.trim() || null })}
        />
      </Row>
      <Row>
        <NumberField
          label="Col"
          title="Column gap"
          value={columnGap}
          min={0}
          disabled={readOnly}
          placeholder="Mixed"
          onChange={(v) => setGaps({ row: gap.row, column: v })}
        />
        <NumberField
          label="Row"
          title="Row gap"
          value={rowGap}
          min={0}
          disabled={readOnly}
          placeholder="Mixed"
          onChange={(v) => setGaps({ row: v, column: gap.column })}
        />
      </Row>
      <Row>
        <span className="w-[52px] shrink-0 text-xs leading-4 text-text-2">Items</span>
        <SelectField
          label="Align items horizontally"
          className="min-w-0 flex-1"
          value={common(nodes, (node) => alignOf(node.styles.justifyItems))}
          options={ALIGN}
          disabled={readOnly}
          placeholder="Mixed"
          onChange={(value) => set({ justifyItems: value === "normal" ? null : value })}
        />
        <SelectField
          label="Align items vertically"
          className="min-w-0 flex-1"
          value={common(nodes, (node) => alignOf(node.styles.alignItems))}
          options={ALIGN}
          disabled={readOnly}
          placeholder="Mixed"
          onChange={(value) => set({ alignItems: value === "normal" ? null : value })}
        />
      </Row>
      <Row>
        <span className="w-[52px] shrink-0 text-xs leading-4 text-text-2">Flow</span>
        <Seg
          label="Auto flow"
          className="min-w-0 flex-1"
          value={flow === null ? null : direction}
          disabled={readOnly}
          options={[
            { value: "row", label: "Row" },
            { value: "column", label: "Column" },
          ]}
          onChange={(value) => setFlow(value, dense)}
        />
      </Row>
      <Row>
        <span className="w-[52px] shrink-0 text-xs leading-4 text-text-2">Areas</span>
        <TextField
          className="min-w-0 flex-1"
          value={areas ?? ""}
          placeholder={areas === null ? "Mixed" : `"hero hero" "a b"`}
          disabled={readOnly}
          onCommit={(text) => set({ gridTemplateAreas: text.trim() || null })}
        />
      </Row>
      <Row className="flex-wrap gap-x-4 gap-y-1.5">
        <Toggle label="Dense" checked={dense} disabled={readOnly} onChange={(on) => setFlow(direction, on)} />
        <Toggle label="Auto fill" checked={autoFill} disabled={readOnly} onChange={toggleAutoFill} />
      </Row>
    </Section>
  );
}

export function GridItemSection() {
  const { store, nodes, readOnly } = useSelection();
  if (!nodes.length || !nodes.every((node) => store.inFlow(node.id) && store.isGridParent(node.parentId))) return null;
  const places = nodes.map((node) => grid.childPlacement(node.styles));
  const parent = store.node(nodes[0]?.parentId);
  const areas = grid.areaNames(parent?.styles.gridTemplateAreas);
  const area = common(nodes, (node) => node.styles.gridArea ?? "");
  const write = (fn: (node: NodeData, place: ReturnType<typeof grid.childPlacement>) => StyleInput) =>
    store.edit((doc) => {
      nodes.forEach((node, i) => {
        doc.updateStyles(node.id, fn(node, places[i] as ReturnType<typeof grid.childPlacement>));
      });
    });
  const axis = (key: "column" | "row") => {
    const prop = key === "column" ? "gridColumn" : "gridRow";
    const clear: StyleInput =
      key === "column" ? { gridColumnStart: null, gridColumnEnd: null } : { gridRowStart: null, gridRowEnd: null };
    const start = common(places, (place) => place[key].start);
    const span = common(places, (place) => place[key].span);
    return (
      <Row>
        <span className="w-[52px] shrink-0 text-xs leading-4 text-text-2">{key === "column" ? "Column" : "Row"}</span>
        <NumberField
          label="Start"
          title={`${key === "column" ? "Column" : "Row"} line it starts at (0 places it automatically)`}
          value={start}
          min={0}
          disabled={readOnly || !!area}
          placeholder={start === null && places.every((place) => place[key].start === null) ? "Auto" : "Mixed"}
          onChange={(v) =>
            write((_, place) => ({
              ...clear,
              gridArea: null,
              [prop]: grid.formatPlacement({ start: v >= 1 ? Math.round(v) : null, span: place[key].span }),
            }))
          }
        />
        <NumberField
          label="Span"
          title={`${key === "column" ? "Columns" : "Rows"} it spans`}
          value={span}
          min={1}
          max={48}
          disabled={readOnly || !!area}
          placeholder="Mixed"
          onChange={(v) =>
            write((_, place) => ({
              ...clear,
              gridArea: null,
              [prop]: grid.formatPlacement({ start: place[key].start, span: Math.round(v) }),
            }))
          }
        />
      </Row>
    );
  };
  return (
    <Section
      title="Grid item"
      action={
        readOnly ? undefined : (
          <button
            type="button"
            className="text-xs leading-4 text-text-2 hover:text-text"
            title="Let the grid place it"
            onClick={() =>
              write(() => ({
                gridColumn: null,
                gridRow: null,
                gridArea: null,
                gridColumnStart: null,
                gridColumnEnd: null,
                gridRowStart: null,
                gridRowEnd: null,
              }))
            }
          >
            Auto place
          </button>
        )
      }
    >
      {axis("column")}
      {axis("row")}
      {areas.length > 0 && (
        <Row>
          <span className="w-[52px] shrink-0 text-xs leading-4 text-text-2">Area</span>
          <SelectField
            label="Grid area"
            className="min-w-0 flex-1"
            value={area}
            options={[{ value: "", label: "None" }, ...areas.map((name) => ({ value: name, label: name }))]}
            disabled={readOnly}
            placeholder="Mixed"
            onChange={(value) => write(() => ({ gridArea: value || null, gridColumn: null, gridRow: null }))}
          />
        </Row>
      )}
      <Row>
        <span className="w-[52px] shrink-0 text-xs leading-4 text-text-2">Align</span>
        <SelectField
          label="Align horizontally in its cell"
          className="min-w-0 flex-1"
          value={common(nodes, (node) => selfOf(node.styles.justifySelf))}
          options={SELF}
          disabled={readOnly}
          placeholder="Mixed"
          onChange={(value) => write(() => ({ justifySelf: value === "auto" ? null : value }))}
        />
        <SelectField
          label="Align vertically in its cell"
          className="min-w-0 flex-1"
          value={common(nodes, (node) => selfOf(node.styles.alignSelf))}
          options={SELF}
          disabled={readOnly}
          placeholder="Mixed"
          onChange={(value) => write(() => ({ alignSelf: value === "auto" ? null : value }))}
        />
      </Row>
    </Section>
  );
}
