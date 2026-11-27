import { BOOLEAN_NAMES, BOOLEAN_OPS, type BooleanOp } from "@straye/doc";
import { Tooltip } from "@straye/ui";
import { useEditor, useView } from "../store";
import { booleanSelection, canBoolean, canFlatten, flattenSelection, setBooleanOp } from "../tools/booleans";
import { Section, Seg } from "./controls";
import { useInspectedSelection } from "./use-selection";

// The inspector's Boolean section: the four operations (they make a group from the selected layers, or switch the
// selected groups) and Flatten, which bakes a group or shapes into one path. They live in the inspector, next to the
// other layer actions.

export const BOOLEAN_KEYS: Record<BooleanOp, string> = {
  union: "Ctrl Alt U",
  subtract: "Ctrl Alt S",
  intersect: "Ctrl Alt I",
  exclude: "Ctrl Alt X",
};

/** Two overlapping squares, the part each operation keeps filled. */
export function BooleanIcon({ op, size = 14 }: { op: BooleanOp; size?: number }) {
  const back = "M3.5 3.5h11v11h-11z";
  const front = "M9.5 9.5h11v11h-11z";
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0">
      {op === "union" && <path d="M3.5 3.5h11v6h6v11h-11v-6h-6z" fill="currentColor" />}
      {op === "subtract" && (
        <>
          <path d="M3.5 3.5h11v6h-5v5h-6z" fill="currentColor" />
          <path d={front} fill="none" stroke="currentColor" strokeWidth={1.4} strokeDasharray="2 1.6" />
        </>
      )}
      {op === "intersect" && (
        <>
          <path d="M9.5 9.5h5v5h-5z" fill="currentColor" />
          <path d={`${back}${front}`} fill="none" stroke="currentColor" strokeWidth={1.4} strokeDasharray="2 1.6" />
        </>
      )}
      {op === "exclude" && <path d={`${back}${front}`} fill="currentColor" fillRule="evenodd" />}
    </svg>
  );
}

export function BooleanSection() {
  const store = useEditor();
  const selection = useInspectedSelection();
  const readOnly = useView((view) => view.readOnly);
  useView((view) => view.docTick);
  if (readOnly || !canBoolean(store)) return null;
  const groups = selection.map((id) => store.node(id)?.boolean);
  const ops = new Set(groups.map((group) => group?.op));
  const current = ops.size === 1 ? ([...ops][0] ?? null) : null;
  const allGroups = groups.every(Boolean);
  return (
    <Section
      title="Boolean"
      action={
        canFlatten(store) && (
          <Tooltip label="Flatten" shortcut="Ctrl E">
            <button
              type="button"
              onClick={() => void flattenSelection(store)}
              className="flex h-6 items-center rounded-[6px] px-1.5 text-xs leading-4 text-text-2 hover:bg-hover hover:text-text"
            >
              Flatten
            </button>
          </Tooltip>
        )
      }
    >
      <Seg<BooleanOp>
        label="Boolean operation"
        value={allGroups ? current : null}
        options={BOOLEAN_OPS.map((op) => ({
          value: op,
          label: `${BOOLEAN_NAMES[op]} (${BOOLEAN_KEYS[op]})`,
          icon: <BooleanIcon op={op} />,
        }))}
        onChange={(op) => {
          if (allGroups) setBooleanOp(store, selection, op);
          else void booleanSelection(store, op);
        }}
      />
    </Section>
  );
}
