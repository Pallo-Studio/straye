import {
  canvasLines,
  capName,
  escapeAttr,
  formatAt,
  hasBlocks,
  htmlToRuns,
  linesIn,
  linkRange,
  MAX_INDENT,
  type NodeData,
  nodeRuns,
  type RunStyles,
  runsHtml,
  sliceRuns,
  type TextBlock,
  type TextRun,
  textLines,
  typedRuns,
} from "@straye/doc";
import { type CSSProperties, useLayoutEffect, useRef } from "react";
import { hasMod } from "~/lib/platform";
import { useEditor } from "../store";
import { backspaceEndsList, runStyles, sharedLink, textPieces, togglePatch } from "../text-format";
import { textStepKey } from "../tools/commands";
import { type Anchor, anchorRange, resolveAnchor, textType } from "./text-anchor";

// Typing straight into the text on the canvas, formatting included (@straye/doc rich-text.ts). The element's content
// is drawn from the layer's runs and never edited by the browser: every keystroke, deletion and paste arrives as a
// beforeinput event, becomes a change to the doc's Y.Text at those offsets (so collaborators typing in the same
// paragraph merge), and the content is drawn again with the caret put back. Only an input method's composition
// (accents, CJK) is left to the browser while it runs, then read back as one insert.

type Range = { start: number; end: number };

/** Formatted runs as spans (or bare text) inside a box. */
function paintRuns(box: HTMLElement, runs: TextRun[]) {
  for (const run of runs) {
    if (!run.styles && !run.link) {
      box.appendChild(document.createTextNode(run.text));
      continue;
    }
    const span = document.createElement("span");
    span.dataset.run = "";
    if (run.link) span.dataset.link = JSON.stringify(run.link);
    for (const [prop, value] of Object.entries(run.styles ?? {}))
      (span.style as unknown as Record<string, string>)[prop] = value;
    span.textContent = run.text;
    box.appendChild(span);
  }
}

const applyStyle = (element: HTMLElement, styles: Record<string, string>) => {
  for (const [prop, value] of Object.entries(styles))
    (element.style as unknown as Record<string, string>)[prop] = value;
};

/**
 * Draws runs into the element: a span per formatted run, a <br> holding the last line when the text ends with one.
 * Text holding lists draws a row per paragraph as the canvas does (@straye/doc canvasLines), its marker not editable.
 */
function paint(element: HTMLElement, runs: TextRun[]) {
  element.replaceChildren();
  if (hasBlocks(runs)) {
    for (const { line, marker, style, markerStyle, contentStyle } of canvasLines(runs)) {
      const row = document.createElement("div");
      row.dataset.line = "";
      applyStyle(row, style);
      if (marker !== null) {
        const mark = document.createElement("span");
        mark.dataset.marker = "";
        mark.contentEditable = "false";
        mark.textContent = marker;
        applyStyle(mark, markerStyle);
        row.appendChild(mark);
      }
      const content = document.createElement("div");
      content.dataset.content = "";
      applyStyle(content, contentStyle);
      paintRuns(content, line.runs);
      // An empty paragraph, or one ending in a soft break, needs a <br> to hold its last line (and the caret there).
      if (!line.runs.length || line.runs[line.runs.length - 1]?.text.endsWith("\n"))
        content.appendChild(document.createElement("br"));
      row.appendChild(content);
      element.appendChild(row);
    }
    return;
  }
  paintRuns(element, runs);
  const text = runs.map((run) => run.text).join("");
  if (!text || text.endsWith("\n")) {
    const end = document.createElement("br");
    end.dataset.end = "";
    element.appendChild(end);
  }
}

/** The paragraph rows of text drawn with lists, or null for text drawn as one box. */
function rows(root: HTMLElement): HTMLElement[] | null {
  const list = Array.from(root.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement && child.dataset.line !== undefined,
  );
  return list.length ? list : null;
}

const contentOf = (row: HTMLElement) => row.querySelector<HTMLElement>(":scope > [data-content]") ?? row;

/** The words a row holds (its marker isn't text). */
const rowText = (row: HTMLElement) => contentOf(row).textContent ?? "";

/** The text the element shows, paragraphs joined with line breaks, markers left out. */
function domText(root: HTMLElement): string {
  const lines = rows(root);
  return lines ? lines.map(rowText).join("\n") : (root.textContent ?? "");
}

/** A DOM position as an offset into the text. */
function offsetOf(root: HTMLElement, container: Node, offset: number): number {
  const lines = rows(root);
  if (!lines) {
    const range = document.createRange();
    range.setStart(root, 0);
    try {
      range.setEnd(container, offset);
    } catch {
      return 0;
    }
    return range.toString().length;
  }
  const startOf = (index: number) => lines.slice(0, index).reduce((sum, row) => sum + rowText(row).length + 1, 0);
  if (container === root) return offset >= lines.length ? Math.max(0, startOf(lines.length) - 1) : startOf(offset);
  const element = container instanceof Element ? container : container.parentElement;
  const row = element?.closest<HTMLElement>("[data-line]");
  const index = row ? lines.indexOf(row) : -1;
  if (!row || index === -1) return 0;
  const content = contentOf(row);
  if (!content.contains(container) && container !== content) {
    // The marker, or the row itself: before the words, or after them past the marker.
    const after = container === row && offset > Array.from(row.childNodes).indexOf(content as ChildNode);
    return startOf(index) + (after ? rowText(row).length : 0);
  }
  const range = document.createRange();
  range.setStart(content, 0);
  try {
    range.setEnd(container, offset);
  } catch {
    return startOf(index);
  }
  return startOf(index) + range.toString().length;
}

/** An offset as a DOM position in one box of text, at the end of the earlier text node on a boundary (unless after). */
function pointIn(box: HTMLElement, offset: number, after: boolean): [Node, number] {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  let left = offset;
  let last: Text | null = null;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    // On a boundary, the start of the next node (where a range starting there draws) when `after`.
    if (left < node.data.length || (left === node.data.length && !after)) return [node, left];
    left -= node.data.length;
    last = node;
  }
  return last ? [last, last.data.length] : [box, 0];
}

/** An offset as a DOM position; with lists, in the row that offset falls in. */
export function pointAt(root: HTMLElement, offset: number, after = false): [Node, number] {
  const lines = rows(root);
  if (!lines) return pointIn(root, offset, after);
  let left = offset;
  for (const row of lines) {
    const length = rowText(row).length;
    if (left <= length) return pointIn(contentOf(row), left, after);
    left -= length + 1;
  }
  const last = lines[lines.length - 1] as HTMLElement;
  return pointIn(contentOf(last), rowText(last).length, false);
}
function readSelection(root: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const start = offsetOf(root, range.startContainer, range.startOffset);
  const end = offsetOf(root, range.endContainer, range.endOffset);
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

export function writeSelection(root: HTMLElement, range: Range) {
  const selection = window.getSelection();
  if (!selection) return;
  const [startNode, startOffset] = pointAt(root, range.start);
  const [endNode, endOffset] = pointAt(root, range.end);
  selection.setBaseAndExtent(startNode, startOffset, endNode, endOffset);
}

/** Longer texts fall back to selecting everything rather than measuring every character. */
const MAX_MEASURED = 5000;

/**
 * The text offset under a point on screen, from the characters' own boxes. Not caretPositionFromPoint: the
 * selection's handles and outline sit over the text and would be hit instead. Null when the point isn't near it.
 */
export function offsetAtPoint(root: HTMLElement, x: number, y: number): number | null {
  const text = domText(root);
  const length = text.length;
  if (!length || length > MAX_MEASURED) return null;
  const range = document.createRange();
  let best: { offset: number; distance: number } | null = null;
  for (let at = 0; at < length; at++) {
    // A line break has no box of its own (and between list rows, the range would span both).
    if (text[at] === "\n") continue;
    const [startNode, startOffset] = pointAt(root, at, true);
    const [endNode, endOffset] = pointAt(root, at + 1);
    try {
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset);
    } catch {
      continue;
    }
    const box = range.getBoundingClientRect();
    if (!box.width && !box.height) continue;
    // Rows count before columns: a point level with a line belongs to that line, however far along it is.
    const dy = y < box.top ? box.top - y : y > box.bottom ? y - box.bottom : 0;
    const dx = x < box.left ? box.left - x : x > box.right ? x - box.right : 0;
    const distance = dy * 10_000 + dx;
    if (!best || distance < best.distance) best = { offset: x < box.left + box.width / 2 ? at : at + 1, distance };
    if (distance === 0) break;
  }
  return best ? best.offset : null;
}

/** The word around an offset, as a double click picks it; a caret there when it falls between words. */
export function wordAt(text: string, offset: number): Range {
  const Segmenter = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (Segmenter) {
    let ending: Range | null = null;
    for (const piece of new Segmenter(undefined, { granularity: "word" }).segment(text)) {
      if (!piece.isWordLike) continue;
      const start = piece.index;
      const end = start + piece.segment.length;
      if (start <= offset && offset < end) return { start, end };
      if (end === offset) ending = { start, end };
    }
    if (ending) return ending;
    return { start: offset, end: offset };
  }
  const isWord = (char: string | undefined) => !!char && /[\p{L}\p{N}_'’-]/u.test(char);
  let start = offset;
  let end = offset;
  while (start > 0 && isWord(text[start - 1])) start--;
  while (end < text.length && isWord(text[end])) end++;
  return { start, end };
}

/** Moves a range through a change it didn't make (someone else typing, an undo): text before it shifts it. */
function mapRange(before: string, after: string, range: Range): Range {
  if (before === after) return range;
  const max = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < max && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < max - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
  const shift = after.length - before.length;
  const map = (offset: number) =>
    offset <= prefix ? offset : offset >= before.length - suffix ? offset + shift : after.length - suffix;
  return { start: map(range.start), end: map(range.end) };
}

/** The highlight standing in for the selection while focus is in the inspector or the link field. */
const HIGHLIGHT = "straye-text-range";

function showHighlight(root: HTMLElement | null, range: Range | null) {
  const registry = (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights;
  const Highlight = (globalThis as unknown as { Highlight?: new (...ranges: globalThis.Range[]) => unknown }).Highlight;
  if (!registry || !Highlight) return;
  if (!root || !range || range.end <= range.start) {
    registry.delete(HIGHLIGHT);
    return;
  }
  const dom = document.createRange();
  const [startNode, startOffset] = pointAt(root, range.start, true);
  const [endNode, endOffset] = pointAt(root, range.end);
  dom.setStart(startNode, startOffset);
  dom.setEnd(endNode, endOffset);
  registry.set(HIGHLIGHT, new Highlight(dom));
}

/** Focus going here keeps the text in edit mode: the inspector and the link field act on its selection. */
export const KEEPS_TEXT_EDIT = "[data-keeps-text-edit]";

export function TextEditor({
  id,
  node,
  style,
  register,
}: {
  id: string;
  node: NodeData;
  style: CSSProperties;
  register: (element: HTMLElement | null) => void;
}) {
  const store = useEditor();
  const ref = useRef<HTMLDivElement | null>(null);
  // The layer's text when editing began: an undo back to it ends editing, and it tells whether the name follows it.
  const startText = useRef(node.text ?? "");
  /** The layer is named for its words (or still "Text"): its name follows what is typed, in the same undo step. */
  const followsWords = useRef(false);
  /** Editing ended by undoing past its start: what is left is the undo's to decide, so nothing is deleted. */
  const undoneOut = useRef(false);
  /** What is drawn now, to draw only when the runs change, and the text it says, to map the caret through. */
  const drawn = useRef<{ key: string; text: string } | null>(null);
  /** Where the caret goes after this person's own change, once it is drawn. */
  const caretAfter = useRef<Range | null>(null);
  /** Formatting Ctrl B, I or U set at a caret, for what is typed next there. */
  const typing = useRef<{ at: number; styles: NonNullable<ReturnType<typeof runStyles>> } | null>(null);
  const composing = useRef(false);
  const plainPaste = useRef(false);
  /** The selection as last published, held in the Y.Text so someone else's edit moves it exactly. */
  const anchored = useRef<Anchor | null>(null);
  /** Where an input method's composition began, to find that place again after other people's edits. */
  const composeFrom = useRef<{ range: Range; anchor: Anchor } | null>(null);

  const runs = () => nodeRuns(store.node(id) ?? node);
  const range = (): Range | null => {
    const element = ref.current;
    if (element && document.activeElement === element) return readSelection(element);
    const kept = store.view.textRange;
    return kept && kept.id === id ? { start: kept.start, end: kept.end } : null;
  };
  /** The range held in the Y.Text, when the text drawn is the doc's (offsets on an older drawing would mislead). */
  const anchor = (at: Range | null): Anchor | null => {
    const text = textType(store.doc, id);
    if (!at || !text || text.toString() !== drawn.current?.text) return null;
    return anchorRange(text, at);
  };
  const publish = (next: Range | null) => {
    anchored.current = anchor(next);
    store.set({ textRange: next ? { id, ...next } : null });
  };

  // Draw when the runs change: on the first render, after every edit, and when someone else's edit or an undo
  // arrives. The caret goes where this edit left it, or through the change when it came from elsewhere.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || composing.current) return;
    const current = nodeRuns(node);
    const key = JSON.stringify(current);
    if (drawn.current?.key === key) return;
    const focused = document.activeElement === element;
    const before = drawn.current;
    let next = caretAfter.current;
    if (!next && before) {
      const held = anchored.current ? resolveAnchor(store.ydoc, anchored.current) : null;
      const was = held ? null : focused ? readSelection(element) : range();
      next = held ?? (was ? mapRange(before.text, node.text ?? "", was) : null);
    }
    paint(element, current);
    drawn.current = { key, text: node.text ?? "" };
    caretAfter.current = null;
    if (!before) return;
    if (next) {
      if (focused) writeSelection(element, next);
      else showHighlight(element, next);
      publish(next);
    }
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: editing starts once per layer; later text comes from the doc.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    startText.current = node.text ?? "";
    followsWords.current =
      !node.source &&
      (node.name === "Text" ||
        node.name === capName(startText.current.replace(/\s+/g, " ").trim()) ||
        node.name === startText.current.replace(/\s+/g, " ").trim().slice(0, 50));
    element.focus();
    const text = node.text ?? "";
    // Where the caret starts. The same layer mounting again while still being edited (moved to another frame, say)
    // keeps the selection it had. A double click selects the word under the pointer and a text-tool click puts the
    // caret there, as in any text field; Enter, or a point that can't be placed, selects all the words.
    const kept = store.view.textRange;
    const hint = store.caretHint;
    store.caretHint = null;
    let start: Range = { start: 0, end: text.length };
    if (kept?.id === id && kept.end <= text.length) start = { start: kept.start, end: kept.end };
    else if (hint) {
      const at = offsetAtPoint(element, hint.x, hint.y);
      if (at !== null) start = hint.word ? wordAt(text, at) : { start: at, end: at };
    }
    writeSelection(element, start);
    publish(start);
    store.checkpoint();
    const onSelection = () => {
      if (document.activeElement !== element || composing.current) return;
      const next = readSelection(element);
      if (!next) return;
      const kept = store.view.textRange;
      if (kept?.id === id && kept.start === next.start && kept.end === next.end) return;
      if (typing.current && typing.current.at !== next.start) typing.current = null;
      publish(next);
    };
    document.addEventListener("selectionchange", onSelection);
    const onInput = (event: Event) => inputHandler.current(event as InputEvent);
    element.addEventListener("beforeinput", onInput);
    return () => {
      document.removeEventListener("selectionchange", onSelection);
      element.removeEventListener("beforeinput", onInput);
      showHighlight(null, null);
      // Editing ended (a blur, Escape, a click on the canvas while focus was in the inspector): tidy up the layer.
      if (store.view.editingText !== id) wrapUp();
    };
  }, [id]);

  /** The formatting new words at a range take: what they replace (or follow), with Ctrl B, I or U on top. */
  const formatFor = (at: Range): { styles?: RunStyles; link?: TextRun["link"] } => {
    const all = runs();
    const replaced = at.end > at.start ? sliceRuns(all, at.start, at.start + 1)[0] : null;
    const base = replaced ? { styles: replaced.styles } : formatAt(all, at.start);
    const link = at.end > at.start ? (sharedLink(store.node(id), at.start, at.end) ?? undefined) : base.link;
    const styles: Record<string, string> = { ...(base.styles ?? {}) };
    if (typing.current && typing.current.at === at.start)
      for (const [prop, value] of Object.entries(typing.current.styles)) {
        if (value === null) delete styles[prop];
        else styles[prop] = value;
      }
    return { ...(Object.keys(styles).length ? { styles: styles as RunStyles } : {}), ...(link ? { link } : {}) };
  };

  /**
   * Draws this person's own change at once, caret included, rather than waiting for React: the next key can arrive
   * before it renders, and must find the caret where this one left it.
   */
  const redraw = (next: Range) => {
    const element = ref.current;
    const layer = store.node(id);
    if (!element || !layer) return;
    const current = nodeRuns(layer);
    paint(element, current);
    drawn.current = { key: JSON.stringify(current), text: layer.text ?? "" };
    caretAfter.current = null;
    if (document.activeElement === element) writeSelection(element, next);
    else showHighlight(element, next);
    publish(next);
  };

  /** Replaces a range with runs, and puts the caret after them. */
  const replace = (at: Range, insert: TextRun[]) => {
    const length = insert.reduce((sum, run) => sum + run.text.length, 0);
    typing.current = null;
    store.edit((doc) => {
      doc.editText(id, at.start, at.end, insert);
      // Renamed with each change rather than when editing ends: a rename at the end landed in an undo step of its
      // own (or in the last keystrokes'), so the first Ctrl Z afterwards seemed to do nothing.
      if (!followsWords.current) return;
      const name = capName((textType(doc, id)?.toString() ?? "").replace(/\s+/g, " ").trim());
      if (name && store.node(id)?.name !== name) doc.rename(id, name);
    });
    redraw({ start: at.start + length, end: at.start + length });
  };

  const type = (at: Range, text: string) => {
    if (!text && at.end === at.start) return;
    if (!text) {
      replace(at, []);
      return;
    }
    const block = text.includes("\n") ? lineAt(at.start)?.block : null;
    replace(at, typedRuns(text, formatFor(at), block));
  };

  /** Ends editing; the editor unmounts and wrapUp runs. */
  const finish = () => {
    showHighlight(null, null);
    store.set({ editingText: null, textRange: null, linkEdit: null });
  };

  /** An emptied layer goes (its name already followed its words as they were typed, see replace). */
  const wrapUp = () => {
    if (!store.node(id)) return;
    const text = store.node(id)?.text ?? "";
    // A text layer inside an instance is the main's: emptying it overrides the text rather than deleting it.
    const inInstance = !!store.node(id)?.source;
    if (text.trim() === "" && !inInstance && !undoneOut.current) store.edit((doc) => doc.deleteNodes([id]));
    store.checkpoint();
  };

  /** Ctrl B, I and U: the selected characters, or what is typed next at a caret. */
  /** The paragraph a caret is in (rich-text.ts textLines). */
  const lineAt = (offset: number) => {
    const lines = textLines(runs());
    return lines.find((line) => line.start <= offset && offset <= line.end) ?? lines[lines.length - 1];
  };

  /** Sets the list format of the paragraphs the selection touches, keeping the selection. */
  const setBlocks = (at: Range, next: (current: TextBlock | null) => TextBlock | null) => {
    store.edit((doc) => doc.setTextBlocks(id, at.start, at.end, next));
    redraw(at);
    store.checkpoint();
  };

  /**
   * Shift Enter: inside a list item, a soft break, so the item goes on over another line; elsewhere a line break as
   * Enter makes.
   */
  const lineBreak = (at: Range) => {
    const line = lineAt(at.start);
    if (!line?.block) {
      newParagraph(at);
      return;
    }
    const { styles } = formatFor(at);
    replace(at, [{ text: "\n", soft: true, ...(styles ? { styles } : {}) }]);
  };

  /** Enter: a new paragraph, a new list item in a list, or out of the list on an empty item. */
  const newParagraph = (at: Range) => {
    const line = lineAt(at.start);
    if (line?.block && at.end === at.start && line.start === line.end) {
      setBlocks(at, () => null);
      return;
    }
    const { styles } = formatFor(at);
    replace(at, [{ text: "\n", ...(styles ? { styles } : {}), ...(line?.block ? { block: line.block } : {}) }]);
  };

  /** Ctrl Shift 8 and 7: bullets or numbers on the touched paragraphs, or off when all of them already are. */
  const toggleList = (list: TextBlock["list"]) => {
    const at = range();
    if (!at) return;
    const lines = textLines(runs());
    const touched = linesIn(lines, at.start, at.end).map((i) => lines[i]);
    const on = touched.every((line) => line?.block?.list === list);
    setBlocks(at, (current) => (on ? null : { list, ...(current?.indent ? { indent: current.indent } : {}) }));
  };

  /** Tab and Shift Tab: list items one level deeper or shallower. */
  const indent = (delta: number) => {
    const at = range();
    if (!at) return;
    setBlocks(at, (current) => {
      if (!current) return null;
      const depth = Math.max(0, Math.min(MAX_INDENT, (current.indent ?? 0) + delta));
      return depth ? { list: current.list, indent: depth } : { list: current.list };
    });
  };

  const toggle = (kind: "bold" | "italic" | "underline") => {
    const at = range();
    const layer = store.node(id);
    if (!at || !layer) return;
    if (at.end === at.start) {
      const piece = { ...layer, styles: { ...layer.styles, ...(formatFor(at).styles ?? {}) } };
      const patch = togglePatch(kind, layer, [piece]);
      typing.current = { at: at.start, styles: { ...(typing.current?.styles ?? {}), ...patch } };
      return;
    }
    const patch = togglePatch(kind, layer, textPieces(layer, at));
    store.edit((doc) => doc.formatText(id, at.start, at.end, { styles: patch }));
    redraw(at);
    store.checkpoint();
  };

  /** Ctrl K: the link field, over the selection or the link the caret is in. */
  const openLink = () => {
    const at = range();
    if (!at) return;
    const around = at.end === at.start ? linkRange(runs(), at.start) : null;
    const target = around ? { start: around.start, end: around.end } : at;
    if (target.end <= target.start) {
      store.notify?.("Select the words to link first");
      return;
    }
    publish(target);
    showHighlight(ref.current, target);
    store.set({ linkEdit: { id, ...target } });
  };

  const copy = (event: React.ClipboardEvent, cut: boolean) => {
    const at = range();
    if (!at || at.end <= at.start) return;
    event.preventDefault();
    const piece = sliceRuns(runs(), at.start, at.end);
    const text = piece.map((run) => run.text).join("");
    event.clipboardData.setData("text/plain", text);
    const html = runsHtml(piece, (link) => ({
      href: link.href ?? "#",
      ...(link.target ? { target: link.target } : {}),
    }));
    event.clipboardData.setData(
      "text/html",
      `<meta charset="utf-8"><div data-straye-runs="${escapeAttr(JSON.stringify(piece))}">${html}</div>`,
    );
    if (cut) replace(at, []);
  };

  const paste = (event: React.ClipboardEvent) => {
    event.preventDefault();
    const at = range();
    if (!at) return;
    const plain = plainPaste.current;
    plainPaste.current = false;
    const html = event.clipboardData.getData("text/html");
    const text = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
    if (plain || !html) {
      type(at, text);
      store.checkpoint();
      return;
    }
    // Formatting from the HTML (or from this editor) comes along; what matches this layer's own type is dropped,
    // so pasted words only differ where the source did.
    const layer = store.node(id);
    const pasted = htmlToRuns(html).map((run) => {
      const styles = run.styles ? runStyles(layer, run.styles) : {};
      const kept = Object.fromEntries(Object.entries(styles).filter(([, value]) => value !== null));
      return { ...run, styles: kept as RunStyles };
    });
    if (!pasted.length) type(at, text);
    else replace(at, pasted);
    store.checkpoint();
  };

  /** Every change to the words arrives here, as the native beforeinput (React's onBeforeInput is a different event). */
  const beforeInput = (native: InputEvent) => {
    if (native.inputType === "insertCompositionText" || composing.current) return;
    native.preventDefault();
    const element = ref.current;
    if (!element) return;
    const target = native.getTargetRanges?.()[0];
    const at = target
      ? (() => {
          const start = offsetOf(element, target.startContainer, target.startOffset);
          const end = offsetOf(element, target.endContainer, target.endOffset);
          return { start: Math.min(start, end), end: Math.max(start, end) };
        })()
      : range();
    if (!at) return;
    switch (native.inputType) {
      case "insertText":
      case "insertReplacementText":
        type(at, native.data ?? native.dataTransfer?.getData("text/plain") ?? "");
        return;
      case "insertParagraph":
        newParagraph(at);
        return;
      case "insertLineBreak":
        lineBreak(at);
        return;
      default:
        if (native.inputType === "deleteContentBackward") {
          // At the start of a list item, Backspace takes the list off first. The target range is what the browser
          // would delete (the break before the item), so the caret itself says where Backspace was pressed.
          const caret = range();
          if (caret && backspaceEndsList(runs(), caret)) {
            setBlocks(caret, () => null);
            return;
          }
        }
        if (native.inputType.startsWith("delete")) {
          if (at.end > at.start) replace(at, []);
          else if (native.inputType === "deleteContentBackward" && at.start > 0) {
            const text = store.node(id)?.text ?? "";
            const pair = /[\udc00-\udfff]/.test(text[at.start - 1] ?? "") && at.start > 1 ? 2 : 1;
            replace({ start: at.start - pair, end: at.start }, []);
          } else if (native.inputType === "deleteContentForward") {
            const text = store.node(id)?.text ?? "";
            if (at.start < text.length) {
              const pair = /[\ud800-\udbff]/.test(text[at.start] ?? "") ? 2 : 1;
              replace({ start: at.start, end: at.start + pair }, []);
            }
          }
        }
    }
  };
  const inputHandler = useRef(beforeInput);
  inputHandler.current = beforeInput;

  return (
    <div
      role="textbox"
      tabIndex={0}
      aria-multiline="true"
      ref={(element) => {
        ref.current = element;
        register(element);
      }}
      data-node-id={id}
      data-editing
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      style={{ ...style, outline: "none", cursor: "text", minWidth: "1px", userSelect: "text" }}
      onFocus={() => showHighlight(null, null)}
      onCompositionStart={() => {
        composing.current = true;
        const at = range();
        const held = anchor(at);
        composeFrom.current = at && held ? { range: at, anchor: held } : null;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        const element = ref.current;
        if (!element) return;
        // The browser wrote the composed characters into the element: read them back as one insert.
        const before = drawn.current?.text ?? "";
        const after = domText(element).replace(/\u200b/g, "");
        const caret = readSelection(element);
        const max = Math.min(before.length, after.length);
        let prefix = 0;
        while (prefix < max && before[prefix] === after[prefix]) prefix++;
        let suffix = 0;
        while (suffix < max - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix])
          suffix++;
        drawn.current = null;
        let at = { start: prefix, end: before.length - suffix };
        // The drawing stood still while composing; someone else's edits before the composition move where it goes.
        const from = composeFrom.current;
        composeFrom.current = null;
        const now = from ? resolveAnchor(store.ydoc, from.anchor) : null;
        if (from && now && now.start !== from.range.start) {
          const shift = now.start - from.range.start;
          const length = (store.node(id)?.text ?? "").length;
          const move = (offset: number) => Math.max(0, Math.min(length, offset + shift));
          at = { start: move(at.start), end: move(at.end) };
        }
        const inserted = after.slice(prefix, after.length - suffix);
        if (inserted || at.end > at.start) type(at, inserted);
        else redraw(caret ?? at);
      }}
      onCopy={(event) => copy(event, false)}
      onCut={(event) => copy(event, true)}
      onPaste={paste}
      onDrop={(event) => event.preventDefault()}
      onBlur={(event) => {
        // Into the inspector or the link field: still editing, the selection kept as a highlight.
        const next = event.relatedTarget as Element | null;
        if (next?.closest?.(KEEPS_TEXT_EDIT)) {
          showHighlight(ref.current, range());
          return;
        }
        // The window lost focus (another app, DevTools, the address bar): still editing. The browser puts focus
        // back here when the window is active again; ending now would delete a text that was just started.
        if (!document.hasFocus()) return;
        finish();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        const mod = hasMod(event);
        const lower = event.key.toLowerCase();
        if (event.key === "Escape") {
          event.preventDefault();
          event.currentTarget.blur();
          finish();
          return;
        }
        if (event.key === "Tab" && !mod && !event.altKey) {
          // Tab nests list items (and never leaves the text).
          event.preventDefault();
          indent(event.shiftKey ? -1 : 1);
          return;
        }
        if (mod && event.shiftKey && (event.code === "Digit8" || event.code === "Digit7")) {
          event.preventDefault();
          toggleList(event.code === "Digit8" ? "bullet" : "ordered");
          return;
        }
        // Font size, weight, letter spacing and line height step as they do on a selected layer: on the selected
        // characters, or on the whole text with only a caret.
        const step = textStepKey(event, mod);
        if (step) {
          event.preventDefault();
          publish(range());
          step(store);
          return;
        }
        if (!mod || event.altKey) return;
        if (lower === "z" || lower === "y") {
          event.preventDefault();
          const redo = lower === "y" || event.shiftKey;
          // Undone back to the words editing began with: the next step back is a canvas change (a move, a style,
          // the text's own creation), so editing ends first rather than undoing it under the caret.
          if (!redo && (textType(store.doc, id)?.toString() ?? "") === startText.current) {
            undoneOut.current = true;
            event.currentTarget.blur();
            finish();
          }
          if (redo) store.undo.redo();
          else store.undo.undo();
          return;
        }
        if (lower === "v" && event.shiftKey) {
          // Ctrl Shift V: the paste event that follows keeps only the words.
          plainPaste.current = true;
          return;
        }
        if (event.shiftKey) return;
        const kind = lower === "b" ? "bold" : lower === "i" ? "italic" : lower === "u" ? "underline" : null;
        if (kind) {
          event.preventDefault();
          toggle(kind);
          return;
        }
        if (lower === "k") {
          event.preventDefault();
          openLink();
        }
      }}
      // A press inside the text places the caret, so the canvas mustn't start a drag; a middle-button press still
      // reaches it and pans.
      onPointerDown={(event) => {
        if (event.button !== 1) event.stopPropagation();
      }}
    />
  );
}
