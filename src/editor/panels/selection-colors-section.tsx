import { type NodeData, parentKey } from "@straye/doc";
import { useRef, useState } from "react";
import { collectColors, recolor } from "../selection-colors";
import type { EditorStore } from "../store";
import { ColorField } from "./color-picker";
import { Row, Section } from "./controls";
import { useSelection } from "./use-selection";

// Selection colours: every colour used by the selected layers and all they hold, most used first, with how many
// layers use each. Changing one (or picking a token for it in the picker) changes it everywhere in the selection
// in one go; a token-bound colour shows the token and detaches like any colour field.

const SHOWN = 6;

export function SelectionColorsSection() {
  const { store, nodes, readOnly } = useSelection();
  const [all, setAll] = useState(false);
  const memo = useRef<{ deep: NodeData[]; colors: ReturnType<typeof collectColors> } | null>(null);
  if (!nodes.length) return null;
  const deep = nodes.flatMap((node) => subtree(store, node));
  // Colours are worked out again only when a layer in the selection changed: this runs on every edit in the file.
  const previous = memo.current;
  const colors =
    previous && previous.deep.length === deep.length && previous.deep.every((node, i) => node === deep[i])
      ? previous.colors
      : collectColors(deep);
  memo.current = { deep, colors };
  // One plain layer's colours are already in its own sections; the panel earns its place on groups of layers, and
  // on a text whose words have colours of their own.
  if (!colors.length) return null;
  if (deep.length < 2 && !nodes.some((node) => node.type === "svg") && !(nodes[0]?.runs && colors.length > 1))
    return null;
  const shown = all ? colors : colors.slice(0, SHOWN);

  const change = (key: string, ids: string[], next: string) => {
    if (!next || next === key) return;
    store.edit((doc) => {
      for (const id of ids) {
        const node = store.node(id);
        if (!node || store.isLocked(id)) continue;
        const change = recolor(node, key, next);
        if (!change) continue;
        if (Object.keys(change.styles).length) doc.updateStyles(id, change.styles);
        if (change.svg !== undefined) doc.setSvg(id, change.svg);
        if (change.runs) doc.setRichText(id, change.runs);
      }
    });
  };

  return (
    <Section title="Selection colours">
      {shown.map((color, i) => (
        <Row key={i}>
          <ColorField
            value={color.key}
            disabled={readOnly}
            onChange={(next) => change(color.key, color.ids, next)}
            trailing={
              <span
                className="w-6 shrink-0 text-right font-mono text-xs leading-4 text-text-fade"
                title={color.count === 1 ? "Used by 1 layer" : `Used by ${color.count} layers`}
              >
                {color.count}
              </span>
            }
          />
        </Row>
      ))}
      {colors.length > SHOWN && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="self-start text-xs leading-4 text-text-2 hover:text-text"
        >
          {all ? "Show fewer" : `Show all ${colors.length} colours`}
        </button>
      )}
    </Section>
  );
}

/** A layer and everything under it, from the editor's cached children (no walk over the whole doc). */
function subtree(store: EditorStore, node: NodeData): NodeData[] {
  const out: NodeData[] = [node];
  for (let i = 0; i < out.length; i++) {
    for (const id of store.childrenByKey(parentKey((out[i] as NodeData).id, ""))) {
      const child = store.node(id);
      if (child) out.push(child);
    }
  }
  return out;
}
