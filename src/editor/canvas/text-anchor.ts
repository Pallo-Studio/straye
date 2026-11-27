import { type CanvasDoc, isVirtualId } from "@straye/doc";
import * as Y from "yjs";

// The text editor's selection held in a stored layer's Y.Text as Yjs relative positions, so someone else typing in
// the same paragraph moves it by exactly what they typed before it. Comparing the words before and after can't tell
// which of two equal neighbouring characters was added, and lands a caret on the wrong side of it.

export type TextOffsets = { start: number; end: number };

export type Anchor = { start: Y.RelativePosition; end: Y.RelativePosition; caret: boolean };

/** A stored layer's Y.Text; a layer inside an instance or a breakpoint (overrides) and an older plain one have none. */
export function textType(doc: CanvasDoc, id: string): Y.Text | null {
  if (isVirtualId(id)) return null;
  const text = doc.nodesMap.get(id)?.get("text");
  return text instanceof Y.Text ? text : null;
}

/**
 * Anchors a range: its start to the character after it and its end to the one before, so words someone else types
 * at either edge stay outside it; a caret goes after words typed where it is.
 */
export function anchorRange(text: Y.Text, range: TextOffsets): Anchor {
  const caret = range.end === range.start;
  return {
    start: Y.createRelativePositionFromTypeIndex(text, range.start),
    end: Y.createRelativePositionFromTypeIndex(text, range.end, caret ? 0 : -1),
    caret,
  };
}

/** Where an anchored range is now; null when its text is gone. */
export function resolveAnchor(ydoc: Y.Doc, anchor: Anchor): TextOffsets | null {
  const start = Y.createAbsolutePositionFromRelativePosition(anchor.start, ydoc)?.index;
  const end = Y.createAbsolutePositionFromRelativePosition(anchor.end, ydoc)?.index;
  if (start === undefined || end === undefined) return null;
  return anchor.caret ? { start, end: start } : { start: Math.min(start, end), end: Math.max(start, end) };
}
