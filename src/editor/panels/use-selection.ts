import { type NodeData, px, readTransform, type StyleInput } from "@straye/doc";
import { createContext, useContext } from "react";
import { mainAxis } from "../canvas/layout";
import { type EditorStore, useEditor, useView } from "../store";
import { selectedRange, textPieces, writeTextStyles } from "../text-format";

// What the inspector sections share: the selected nodes, a writer that changes all of them in one undo step, and
// the sizing modes (Fixed, Fit, Fill) read from and written to plain CSS.

/**
 * The selection the inspector shows. The inspector renders from a deferred copy of it (inspector.tsx), so a click
 * outlines the layer on the canvas and in the layers tree first and the sections follow a moment later, without
 * holding up the frame. Outside the inspector this is the live selection.
 */
export const InspectedSelection = createContext<string[] | null>(null);

export function useInspectedSelection(): string[] {
  const inspected = useContext(InspectedSelection);
  const live = useView((view) => view.selection);
  return inspected ?? live;
}

export function useSelection() {
  const store = useEditor();
  // Doc changes, not layout frames: a section that measures the DOM (Layout) follows layoutTick itself.
  useView((view) => view.docTick);
  const ids = useInspectedSelection();
  const readOnly = useView((view) => view.readOnly);
  const nodes = ids.map((id) => store.node(id)).filter((node): node is NodeData => !!node);
  const set = (styles: StyleInput, only: string[] = ids) => {
    store.edit((doc) => doc.updateStyles(only, styles));
  };
  // Text sections read and write the characters selected in the text being typed into, or every run of the
  // layers: `texts` holds one copy of a text layer per formatting it shows there (Mixed where they differ), and
  // `setText` writes onto those characters (@straye/doc rich-text.ts).
  useView((view) => view.textRange);
  const range = selectedRange(store);
  const texts = nodes.flatMap((node) => textPieces(node, range?.id === node.id ? range : null));
  const setText = (styles: StyleInput) => writeTextStyles(store, ids, styles);
  return { store, ids, nodes, readOnly, set, texts, setText, range };
}

/** The value every node shares, or null when they differ ("Mixed"). */
export function common<I, T>(items: I[], read: (item: I) => T): T | null {
  if (!items.length) return null;
  const first = read(items[0] as I);
  return items.every((item) => read(item) === first) ? first : null;
}

/** Sizing modes; relative is a percentage of the parent's content box. */
export type SizeMode = "fixed" | "fit" | "fill" | "relative";

export function sizeMode(store: EditorStore, node: NodeData, axis: "width" | "height"): SizeMode {
  const value = node.styles[axis];
  const parent = store.node(node.parentId);
  const inFlex = store.isFlexParent(node.parentId) && node.styles.position !== "absolute";
  // A grid item with no size stretches across its cell, unless it or its grid aligns it.
  if (store.isGridParent(node.parentId) && node.styles.position !== "absolute" && parent && !value) {
    const self = axis === "width" ? node.styles.justifySelf : node.styles.alignSelf;
    const items = axis === "width" ? parent.styles.justifyItems : parent.styles.alignItems;
    const align = self && self !== "auto" ? self : (items ?? "normal");
    if (align === "normal" || align === "stretch") return "fill";
  }
  if (inFlex && parent) {
    const main = mainAxis(store, parent.id) === (axis === "width" ? "x" : "y");
    if (main && Number(node.styles.flexGrow ?? 0) >= 1) return "fill";
    if (!main) {
      if (node.styles.alignSelf === "stretch") return "fill";
      const align = node.styles.alignSelf ?? parent.styles.alignItems ?? "normal";
      if (!value && (align === "normal" || align === "stretch")) return "fill";
    }
  }
  if (value === "100%") return "fill";
  if (value?.endsWith("%")) return "relative";
  if (px(value) !== null) return "fixed";
  return "fit";
}

export function sizeStyles(
  store: EditorStore,
  node: NodeData,
  axis: "width" | "height",
  mode: SizeMode,
  measured: number,
): StyleInput {
  const parent = store.node(node.parentId);
  const inFlex = store.isFlexParent(node.parentId) && node.styles.position !== "absolute";
  const main = inFlex && parent ? mainAxis(store, parent.id) === (axis === "width" ? "x" : "y") : false;
  const out: StyleInput = {};
  if (store.isGridParent(node.parentId) && node.styles.position !== "absolute") {
    // In a grid, fill is the cell's own stretch: no size, and no alignment of its own.
    const self = axis === "width" ? "justifySelf" : "alignSelf";
    out[self] = null;
    if (mode === "fill") {
      out[axis] = null;
      out[self] = "stretch";
      return out;
    }
  }
  if (inFlex) {
    if (main) {
      out.flexGrow = null;
      out.flexBasis = null;
    } else out.alignSelf = null;
  }
  if (mode === "fixed") out[axis] = Math.round(measured);
  else if (mode === "relative") {
    // The share of the parent's content box it takes now, so switching mode doesn't move anything.
    const box = contentSize(store, node.parentId, axis);
    out[axis] = box ? `${Math.round((measured / box) * 1000) / 10}%` : "100%";
  } else if (mode === "fit") {
    out[axis] = node.type === "text" && axis === "height" ? null : "fit-content";
    // A cross-axis child with no size stretches by default; fit has to say so.
    if (inFlex && !main) out.alignSelf = "flex-start";
  } else if (inFlex && main) {
    out[axis] = null;
    out.flexGrow = 1;
    out.flexBasis = 0;
  } else if (inFlex) {
    out[axis] = null;
    out.alignSelf = "stretch";
  } else out[axis] = "100%";
  return out;
}

/** A frame's content box size on one axis (its size less padding and borders), in canvas pixels. */
export function contentSize(store: EditorStore, id: string | null, axis: "width" | "height"): number | null {
  const element = id ? store.elements.get(id) : null;
  if (!element) return null;
  const cs = getComputedStyle(element);
  const pad =
    axis === "width"
      ? Number.parseFloat(cs.paddingLeft) + Number.parseFloat(cs.paddingRight)
      : Number.parseFloat(cs.paddingTop) + Number.parseFloat(cs.paddingBottom);
  return (axis === "width" ? element.clientWidth : element.clientHeight) - (pad || 0);
}

/** A layer's own turn in degrees, from its transform fields (a legacy rotate() string reads the same). */
export function rotation(node: Pick<NodeData, "styles" | "transform">): number {
  return readTransform(node).rotate ?? 0;
}

/** Padding as the numbers typed: "32 48", from the shorthand or the longhands. */
export function readPadding(styles: Record<string, string>): string {
  if (styles.padding) return styles.padding.replace(/px/g, "");
  const sides = [styles.paddingTop, styles.paddingRight, styles.paddingBottom, styles.paddingLeft].map(
    (value) => px(value) ?? 0,
  );
  if (sides.every((side) => side === 0)) return "0";
  const [t, r, b, l] = sides;
  if (t === b && r === l) return t === r ? `${t}` : `${t} ${r}`;
  return sides.join(" ");
}

/** Padding as four numbers, top, right, bottom, left, from the shorthand (one to four values) or the longhands. */
export function paddingSides(styles: Record<string, string>): number[] {
  if (styles.padding) {
    const values = styles.padding
      .trim()
      .split(/\s+/)
      .map((value) => px(value) ?? 0);
    const [t = 0, r = t, b = t, l = r] = values;
    return [t, r, b, l];
  }
  return [styles.paddingTop, styles.paddingRight, styles.paddingBottom, styles.paddingLeft].map(
    (value) => px(value) ?? 0,
  );
}

export function paddingStyles(text: string): StyleInput | null {
  const numbers = text
    .trim()
    .split(/[\s,]+/)
    .map((part) => Number.parseFloat(part));
  if (!numbers.length || numbers.length > 4 || numbers.some((n) => !Number.isFinite(n))) return null;
  return {
    padding: numbers.every((n) => n === 0) ? null : numbers.map((n) => `${n}px`).join(" "),
    paddingTop: null,
    paddingRight: null,
    paddingBottom: null,
    paddingLeft: null,
  };
}
