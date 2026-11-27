import {
  isRunProp,
  type NodeData,
  nodeRuns,
  normalizeValue,
  type RunPatch,
  type RunProp,
  rangeFormats,
  type StyleInput,
  sliceRuns,
  type TextLink,
  type TextRun,
  textLines,
} from "@straye/doc";
import type { EditorStore } from "./store";

// Formatting part of a text layer (@straye/doc rich-text.ts) from the editor: which characters the inspector and the
// shortcuts act on, how they read (Mixed when the runs there differ), and how a style lands on them.

export type TextRange = { id: string; start: number; end: number };

/** The characters selected in the text being typed into, when some are (a caret alone selects none). */
export function selectedRange(store: EditorStore): TextRange | null {
  const { editingText, textRange } = store.view;
  if (!editingText || !textRange || textRange.id !== editingText || textRange.end <= textRange.start) return null;
  return textRange;
}

/**
 * A text layer as the pieces of formatting it shows, each a copy of the node with its run's styles over the layer's:
 * all of it, or only `range`. Sections read these instead of the node, so differing runs read as Mixed. Plain text
 * and other layers are themselves.
 */
export function textPieces(node: NodeData, range: { start: number; end: number } | null = null): NodeData[] {
  if (node.type !== "text" || (!node.runs && !range)) return [node];
  const length = (node.text ?? "").length;
  const pieces = rangeFormats(nodeRuns(node), range?.start ?? 0, range?.end ?? length);
  return pieces.map((piece) => ({ ...node, styles: { ...node.styles, ...piece.styles } }));
}

/** Run props as a run stores them (null removes), dropping a value the layer already has, which the run then shows. */
export function runStyles(node: NodeData | undefined, styles: StyleInput): NonNullable<RunPatch["styles"]> {
  const out: Partial<Record<RunProp, string | null>> = {};
  for (const [prop, value] of Object.entries(styles)) {
    if (!isRunProp(prop)) continue;
    const clean = value === null || value === undefined || value === "" ? null : normalizeValue(prop, value);
    out[prop] = clean !== null && node?.styles[prop] === clean ? null : clean;
  }
  return out;
}

/**
 * Writes styles from the inspector: onto the selected characters when some are selected in the text being typed
 * into (paragraph styles such as alignment still go on the layer), else onto the layers, every run included.
 */
export function writeTextStyles(store: EditorStore, ids: string[], styles: StyleInput) {
  const range = selectedRange(store);
  store.edit((doc) => {
    if (!range || !ids.includes(range.id)) {
      doc.updateStyles(ids, styles);
      return;
    }
    const layer: StyleInput = {};
    for (const [prop, value] of Object.entries(styles)) if (!isRunProp(prop)) layer[prop] = value;
    const run = runStyles(store.node(range.id), styles);
    if (Object.keys(run).length) doc.formatText(range.id, range.start, range.end, { styles: run });
    if (Object.keys(layer).length) doc.updateStyles(ids, layer);
  });
}

/** The link the characters share (all of them in one link), or null. */
export function sharedLink(node: NodeData | undefined, start: number, end: number): TextLink | null {
  if (!node) return null;
  const pieces = sliceRuns(nodeRuns(node), start, Math.max(end, start + 1));
  const first = pieces[0]?.link;
  if (!first || !pieces.every((piece) => JSON.stringify(piece.link) === JSON.stringify(first))) return null;
  return first;
}

/**
 * The linked words between two offsets underlined as a link is (by the run, the layer drawing none), which lose the
 * underline when the link comes off.
 */
export function linkUnderlines(node: NodeData, start: number, end: number): { start: number; end: number }[] {
  if (node.styles.textDecorationLine) return [];
  const out: { start: number; end: number }[] = [];
  let at = start;
  for (const piece of sliceRuns(nodeRuns(node), start, end)) {
    if (piece.link && piece.styles?.textDecorationLine === "underline")
      out.push({ start: at, end: at + piece.text.length });
    at += piece.text.length;
  }
  return out;
}

const WEIGHT_BOLD = 700;
const weightOf = (value: string | undefined) =>
  value === "bold" ? 700 : value === "normal" ? 400 : Number.parseInt(value ?? "400", 10) || 400;

/** The patch Ctrl B, I or U makes on some pieces: on when any piece lacks it, off when all have it. */
export function togglePatch(
  kind: "bold" | "italic" | "underline",
  layer: NodeData,
  pieces: NodeData[],
): NonNullable<RunPatch["styles"]> {
  if (kind === "bold") {
    const on = pieces.every((piece) => weightOf(piece.styles.fontWeight) >= WEIGHT_BOLD);
    const layerBold = weightOf(layer.styles.fontWeight) >= WEIGHT_BOLD;
    // Off on a bold layer is regular said outright; on a regular layer it is the layer's weight again.
    return { fontWeight: on ? (layerBold ? "400" : null) : layerBold ? null : "700" };
  }
  if (kind === "italic") {
    const on = pieces.every((piece) => piece.styles.fontStyle === "italic");
    const layerItalic = layer.styles.fontStyle === "italic";
    return { fontStyle: on ? (layerItalic ? "normal" : null) : layerItalic ? null : "italic" };
  }
  const lines = (piece: NodeData) =>
    (piece.styles.textDecorationLine ?? piece.styles.textDecoration ?? "").split(/\s+/).filter(Boolean);
  const on = pieces.every((piece) => lines(piece).includes("underline"));
  const base = lines(layer).filter((line) => line !== "none");
  const next = on ? base.filter((line) => line !== "underline") : [...new Set([...base, "underline"])];
  const value = next.length ? next.join(" ") : "none";
  return { textDecorationLine: value === (layer.styles.textDecorationLine ?? "none") ? null : value };
}

/**
 * Whether Backspace at this caret takes a list item's list off rather than joining it to the paragraph before: the
 * caret sits, with nothing selected, at the very start of a list item.
 */
export function backspaceEndsList(runs: TextRun[], caret: { start: number; end: number } | null): boolean {
  if (!caret || caret.start !== caret.end) return false;
  const line = textLines(runs).find((each) => each.start <= caret.start && caret.start <= each.end);
  return !!line?.block && line.start === caret.start;
}
