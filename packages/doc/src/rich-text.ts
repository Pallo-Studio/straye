import * as Y from "yjs";
import { normalizeValue } from "./css";
import { isScriptUrl } from "./url";

// Rich text: a text layer's words as runs, each with its own type over the layer's (a bold word, a word in a token
// colour, an italic phrase) and inline links. The layer's style map stays the base every run starts from, and
// paragraph things (line height, alignment, wrapping) stay on the layer. Plain text is one run with nothing set, so
// a layer without formatting reads exactly as before: `text` alone, no `runs`.
//
// Stored as a Y.Text under the node's "text" key, each run prop a formatting attribute and the link one more, so two
// people typing in one paragraph merge character by character and undo takes back only what each person did. Older
// files hold "text" as a plain string; the first edit turns it into a Y.Text (doc.ts).

/** The CSS a run can set over its layer: what changes inside a line of text, not the paragraph's layout. */
export const RUN_PROPS = [
  "fontFamily",
  "fontWeight",
  "fontStyle",
  "fontSize",
  "color",
  "letterSpacing",
  "textDecorationLine",
  "textDecorationStyle",
  "textDecorationColor",
  "textTransform",
  /** The highlight behind the run's characters. */
  "backgroundColor",
] as const;
export type RunProp = (typeof RUN_PROPS)[number];
export type RunStyles = Partial<Record<RunProp, string>>;

/**
 * An inline link: a URL (`href`), or a frame on the canvas (`nodeId`), which the prototype goes to when it is
 * clicked in present mode and code writes as that page's path. `target` "_blank" opens a new tab.
 */
export type TextLink = { href?: string; nodeId?: string; target?: "_blank"; rel?: string };

/**
 * A paragraph's block format: a bulleted or numbered list item, nested `indent` levels deep (0 to 4). It lives on the
 * line's ending "\n" (a run whose text is only line breaks); the last line, which no "\n" ends, keeps it on an empty
 * run at the very end of the runs (stored as the node's "lastBlock", since a Y.Text can't format nothing).
 */
export type TextBlock = { list: "bullet" | "ordered"; indent?: number };

/**
 * `soft`: line breaks (Shift Enter) that start a new line inside the same paragraph, so a list item can hold more
 * than one line. Only a run of line breaks is soft; it holds no block, since it ends no paragraph. Everything that
 * draws text breaks the line there as at any "\n"; only paragraphs (textLines) and code (a <br> inside the item) tell
 * the two apart.
 */
export type TextRun = { text: string; styles?: RunStyles; link?: TextLink; block?: TextBlock; soft?: true };

/** The Y.Text attribute holding a run's link. */
export const LINK_ATTR = "link";
/** The Y.Text attribute a line's ending "\n" holds its list format in. */
export const BLOCK_ATTR = "block";
/** The Y.Text attribute marking a "\n" as a soft line break inside its paragraph. */
export const SOFT_ATTR = "soft";
export const MAX_INDENT = 4;

/** A block as given, checked; undefined for a plain paragraph. */
export function normalizeBlock(input: unknown): TextBlock | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const raw = input as Record<string, unknown>;
  if (raw.list !== "bullet" && raw.list !== "ordered") return undefined;
  const indent = Math.max(0, Math.min(MAX_INDENT, Math.round(Number(raw.indent ?? 0)) || 0));
  return indent ? { list: raw.list, indent } : { list: raw.list };
}

export const sameBlock = (a: TextBlock | null | undefined, b: TextBlock | null | undefined): boolean =>
  (!a && !b) || (!!a && !!b && a.list === b.list && (a.indent ?? 0) === (b.indent ?? 0));

const RUN_SET = new Set<string>(RUN_PROPS);
export const isRunProp = (prop: string): prop is RunProp => RUN_SET.has(prop);

const REL = /^[a-z-]+( [a-z-]+)*$/;

/** A link as given (a paste, an agent, the link field), made safe to store; undefined when it goes nowhere. */
export function normalizeLink(input: unknown): TextLink | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const raw = input as Record<string, unknown>;
  const out: TextLink = {};
  if (typeof raw.href === "string") {
    const href = raw.href.trim().slice(0, 2048);
    if (href && !isScriptUrl(href)) out.href = href;
  }
  if (typeof raw.nodeId === "string" && raw.nodeId.trim()) out.nodeId = raw.nodeId.trim().slice(0, 200);
  if (!out.href && !out.nodeId) return undefined;
  if (raw.target === "_blank") out.target = "_blank";
  if (typeof raw.rel === "string") {
    const rel = raw.rel.replace(/\s+/g, " ").trim().toLowerCase();
    if (rel && REL.test(rel)) out.rel = rel.slice(0, 100);
  }
  return out;
}

/** A run's styles kept to the props a run can set, values as stored; undefined when none are left. */
export function normalizeRunStyles(input: unknown): RunStyles | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const out: RunStyles = {};
  for (const [prop, value] of Object.entries(input as Record<string, unknown>)) {
    if (!isRunProp(prop) || (typeof value !== "string" && typeof value !== "number")) continue;
    const clean = normalizeValue(prop, value);
    if (clean) out[prop] = clean;
  }
  return Object.keys(out).length ? out : undefined;
}

const sameLink = (a: TextLink | undefined, b: TextLink | undefined) =>
  a === b || (!!a && !!b && a.href === b.href && a.nodeId === b.nodeId && a.target === b.target && a.rel === b.rel);

const sameStyles = (a: RunStyles | undefined, b: RunStyles | undefined) => {
  const left = a ?? {};
  const right = b ?? {};
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length && keys.every((key) => left[key as RunProp] === right[key as RunProp])
  );
};

/** Whether two runs are formatted alike (same styles and link), so they could be one. */
export const sameFormat = (a: TextRun, b: TextRun): boolean =>
  sameStyles(a.styles, b.styles) && sameLink(a.link, b.link) && sameBlock(a.block, b.block) && !a.soft === !b.soft;

/** Only line breaks (or the empty end run) carry a block. */
const holdsBlock = (text: string) => /^\n*$/.test(text);

function run(
  text: string,
  styles: RunStyles | undefined,
  link: TextLink | undefined,
  block?: TextBlock | undefined,
  soft?: boolean,
): TextRun {
  const out: TextRun = { text };
  if (styles && Object.keys(styles).length) out.styles = { ...styles };
  if (link) out.link = { ...link };
  if (soft && text && holdsBlock(text)) out.soft = true;
  else if (block && holdsBlock(text)) out.block = { ...block };
  return out;
}

/** Runs without their end run, and the last line's block it holds. */
export function splitEnd(runs: TextRun[]): { body: TextRun[]; end: TextBlock | null } {
  const last = runs[runs.length - 1];
  if (last && !last.text) return { body: runs.slice(0, -1), end: last.block ?? null };
  return { body: runs, end: null };
}

/** Runs with the last line's block put back as their end run. */
const withEnd = (body: TextRun[], end: TextBlock | null | undefined): TextRun[] =>
  end ? [...body, { text: "", block: { ...end } }] : body;

/**
 * Runs as given (an agent's set_text_content, a paste, an override read back) checked and tidied: unknown props and
 * unsafe links dropped, empty runs dropped, neighbours formatted alike joined. Throws when it isn't a list of runs.
 */
export function normalizeRuns(input: unknown): TextRun[] {
  if (!Array.isArray(input)) throw new Error("Rich text is a list of runs, like [{ text, styles, link }].");
  const out: TextRun[] = [];
  for (const item of input) {
    if (!item || typeof item !== "object" || typeof (item as TextRun).text !== "string")
      throw new Error("Each run needs its text, as a string.");
    const raw = item as { text: string; styles?: unknown; link?: unknown; block?: unknown; soft?: unknown };
    out.push(
      run(raw.text, normalizeRunStyles(raw.styles), normalizeLink(raw.link), normalizeBlock(raw.block), !!raw.soft),
    );
  }
  return mergeRuns(out);
}

/**
 * Joins neighbours formatted alike and drops empty runs, but for an end run holding the last line's block; trusts
 * the values (they came from the doc).
 */
export function mergeRuns(runs: TextRun[]): TextRun[] {
  const out: TextRun[] = [];
  runs.forEach((item, i) => {
    if (!item.text) {
      if (item.block && i === runs.length - 1) out.push({ text: "", block: { ...item.block } });
      return;
    }
    const last = out[out.length - 1];
    if (last && sameFormat(last, item)) last.text += item.text;
    else out.push(run(item.text, item.styles, item.link, item.block, item.soft));
  });
  return out;
}

export const runsText = (runs: TextRun[]): string => runs.map((item) => item.text).join("");

/** Whether any run sets a style, a link or a list: plain text has no runs worth storing. */
export const hasFormatting = (runs: TextRun[]): boolean =>
  runs.some(
    (item) => !!item.link || !!item.block || !!item.soft || (!!item.styles && Object.keys(item.styles).length > 0),
  );

/** Whether any paragraph is a list item. */
export const hasBlocks = (runs: TextRun[] | undefined): boolean => !!runs?.some((item) => !!item.block);

/** The runs a node keeps: tidied, or undefined for plain text. */
export function richRuns(runs: TextRun[] | undefined): TextRun[] | undefined {
  if (!runs) return undefined;
  const merged = mergeRuns(runs);
  return hasFormatting(merged) ? merged : undefined;
}

/** A text node's words as runs: its own, or its plain text as one run. */
export function nodeRuns(node: { text?: string; runs?: TextRun[] }): TextRun[] {
  if (node.runs?.length) return node.runs;
  return node.text ? [{ text: node.text }] : [];
}

/** The runs between two offsets (UTF-16, like string indices), cut at the ends. */
export function sliceRuns(runs: TextRun[], start: number, end: number): TextRun[] {
  const out: TextRun[] = [];
  let at = 0;
  for (const item of runs) {
    const from = at;
    const to = at + item.text.length;
    at = to;
    if (to <= start || from >= end) continue;
    const text = item.text.slice(Math.max(0, start - from), Math.min(item.text.length, end - from));
    if (text) out.push(run(text, item.styles, item.link, item.block, item.soft));
  }
  return out;
}

/**
 * Replaces the text between two offsets with `insert`. The last line keeps its block, unless the insert ends the
 * text and brings a last line of its own.
 */
export function spliceRuns(runs: TextRun[], start: number, end: number, insert: TextRun[]): TextRun[] {
  const { body, end: last } = splitEnd(runs);
  const added = splitEnd(insert);
  const length = runsText(body).length;
  const tail = end >= length && added.end ? added.end : last;
  return mergeRuns(withEnd([...sliceRuns(body, 0, start), ...added.body, ...sliceRuns(body, end, length)], tail));
}

/** What to change on a range: styles to set (null removes one), and the link to set (null removes it). */
export type RunPatch = { styles?: Partial<Record<RunProp, string | null>>; link?: TextLink | null };

/**
 * Plain words typed or pasted as runs, all in `format`. Typed into a list item (`block`), each line of them is an
 * item of that list, as Enter would make it; otherwise the breaks are plain.
 */
export function typedRuns(
  text: string,
  format: { styles?: RunStyles; link?: TextLink },
  block: TextBlock | null | undefined,
): TextRun[] {
  if (!block || !text.includes("\n")) return [{ text, ...format }];
  const lineBreak: TextRun = { text: "\n", block, ...(format.styles ? { styles: format.styles } : {}) };
  return text
    .split("\n")
    .flatMap((part, i) => [...(i ? [lineBreak] : []), ...(part ? [{ text: part, ...format }] : [])]);
}

/** Formats the text between two offsets. */
export function formatRuns(runs: TextRun[], start: number, end: number, patch: RunPatch): TextRun[] {
  const { body, end: last } = splitEnd(runs);
  const length = runsText(body).length;
  const middle = sliceRuns(body, start, end).map((item) => {
    const styles: RunStyles = { ...item.styles };
    for (const [prop, value] of Object.entries(patch.styles ?? {})) {
      if (!isRunProp(prop)) continue;
      if (value === null || value === undefined || value === "") delete styles[prop];
      else styles[prop] = value;
    }
    const link = patch.link === undefined ? item.link : (patch.link ?? undefined);
    return run(item.text, styles, link, item.block, item.soft);
  });
  return mergeRuns(withEnd([...sliceRuns(body, 0, start), ...middle, ...sliceRuns(body, end, length)], last));
}

/** Runs without some props, for a style set on the whole layer, which every run then shows. */
export function stripRunProps(runs: TextRun[], props: string[]): TextRun[] {
  const drop = props.filter(isRunProp);
  if (!drop.length) return runs;
  return mergeRuns(
    runs.map((item) => {
      if (!item.styles) return item;
      const styles = { ...item.styles };
      for (const prop of drop) delete styles[prop];
      return run(item.text, styles, item.link, item.block, item.soft);
    }),
  );
}

/** Characters between words: spaces, line breaks and punctuation. */
const WORD_BREAK = /[\s.,;:!?()[\]"'/-]/;

/**
 * New words for formatted text, given as plain text (set_text_content, an instance's text override): the text that
 * stayed the same at the start and the end keeps its runs, and only what changed between them is replaced. Each new
 * line there takes the formatting of the old line it stands in for, in order: the styles of its first character, its
 * link when one link covered all of that line, and the list format (or soft break) of the break that ended it. New
 * lines beyond the old ones take the format of the line they were typed into. So words swapped in a list stay list
 * items, a bold heading line stays bold, and a link around a whole line stays on it.
 */
export function retextRuns(runs: TextRun[], text: string): TextRun[] {
  const before = runsText(runs);
  if (text === before) return runs;
  if (!text) return [];
  if (!runs.length) return [{ text }];
  const max = Math.min(before.length, text.length);
  let prefix = 0;
  while (prefix < max && before.charCodeAt(prefix) === text.charCodeAt(prefix)) prefix++;
  prefix = pairSafe(before, prefix);
  let suffix = 0;
  while (
    suffix < max - prefix &&
    before.charCodeAt(before.length - 1 - suffix) === text.charCodeAt(text.length - 1 - suffix)
  )
    suffix++;
  if (suffix > 0 && pairSafe(text, text.length - suffix) !== text.length - suffix) suffix--;
  // What is kept ends and starts between words, so a letter two words happen to share keeps no formatting.
  const edge = (value: string, at: number) => at <= 0 || at >= value.length || WORD_BREAK.test(value[at] as string);
  const after = (value: string, at: number) => at <= 0 || WORD_BREAK.test(value[at - 1] as string);
  while (prefix > 0 && !after(before, prefix) && !(edge(before, prefix) && edge(text, prefix))) prefix--;
  const keeps = (n: number) =>
    n === 0 ||
    WORD_BREAK.test(before[before.length - n] as string) ||
    (after(before, before.length - n) && after(text, text.length - n));
  while (!keeps(suffix)) suffix--;
  const end = before.length - suffix;
  // The old lines being replaced (their words) and the breaks between them.
  const segments: TextRun[][] = [[]];
  const breaks: TextRun[] = [];
  for (const item of sliceRuns(splitEnd(runs).body, prefix, end)) {
    item.text.split("\n").forEach((part, i) => {
      if (i > 0) {
        breaks.push(run("\n", item.styles, undefined, item.block, item.soft));
        segments.push([]);
      }
      if (part) (segments[segments.length - 1] as TextRun[]).push(run(part, item.styles, item.link));
    });
  }
  // A break added past the old ones ends a line of the paragraph the change is in: it takes that paragraph's format.
  const lines = textLines(runs);
  const here = lines.find((line) => line.start <= end && end <= line.end) ?? lines[lines.length - 1];
  const insert: TextRun[] = [];
  let format = formatAt(runs, prefix);
  text
    .slice(prefix, text.length - suffix)
    .split("\n")
    .forEach((part, i) => {
      if (i > 0) insert.push(breaks[i - 1] ?? run("\n", format.styles, undefined, here?.block ?? undefined));
      const old = segments[Math.min(i, segments.length - 1)] as TextRun[];
      const first = old[0];
      if (first) {
        const link = old.every((item) => sameLink(item.link, first.link)) ? first.link : undefined;
        format = { ...(first.styles ? { styles: first.styles } : {}), ...(link ? { link } : {}) };
      } else if (i > 0) format = { ...(format.styles ? { styles: format.styles } : {}) };
      if (part) insert.push(run(part, format.styles, format.link));
    });
  return spliceRuns(runs, prefix, end, insert);
}

/**
 * The formatting typing at an offset continues: the run before it (the one after at the very start). A link ends
 * where its run ends, so typing after a link isn't more link.
 */
export function formatAt(runs: TextRun[], offset: number): { styles?: RunStyles; link?: TextLink } {
  const { before, after } = around(runs, offset);
  const source = before ?? after;
  if (!source) return {};
  const out: { styles?: RunStyles; link?: TextLink } = {};
  if (source.styles) out.styles = { ...source.styles };
  if (before?.link && after?.link && sameLink(before.link, after.link)) out.link = { ...before.link };
  return out;
}

/** The runs holding the characters before and after an offset. */
function around(runs: TextRun[], offset: number): { before?: TextRun; after?: TextRun } {
  let at = 0;
  let before: TextRun | undefined;
  let after: TextRun | undefined;
  for (const item of runs) {
    const end = at + item.text.length;
    if (offset - 1 >= at && offset - 1 < end) before = item;
    if (offset >= at && offset < end) after = item;
    at = end;
  }
  return { before, after };
}

/** The link at an offset: the one the caret is in or touching, for the link field to edit. */
export function linkAt(runs: TextRun[], offset: number): TextLink | undefined {
  const { before, after } = around(runs, offset);
  return before?.link ?? after?.link;
}

/** Where the link touching an offset starts and ends, so editing it changes all of it. */
export function linkRange(runs: TextRun[], offset: number): { start: number; end: number; link: TextLink } | null {
  const link = linkAt(runs, offset);
  if (!link) return null;
  let at = 0;
  let found: { start: number; end: number } | null = null;
  for (const item of runs) {
    const end = at + item.text.length;
    if (sameLink(item.link, link) && at <= offset && offset <= end) found = { start: at, end };
    at = end;
  }
  return found ? { ...found, link } : null;
}

/**
 * The formatted pieces a range covers, for the inspector to show what they share (or Mixed). A collapsed range
 * reads as the formatting typing there would take.
 */
export function rangeFormats(runs: TextRun[], start: number, end: number): { styles: RunStyles; link?: TextLink }[] {
  if (end <= start) {
    const at = formatAt(runs, start);
    return [{ styles: at.styles ?? {}, ...(at.link ? { link: at.link } : {}) }];
  }
  const pieces = sliceRuns(runs, start, end);
  if (!pieces.length) return [{ styles: {} }];
  return pieces.map((item) => ({ styles: item.styles ?? {}, ...(item.link ? { link: item.link } : {}) }));
}

// ---- Yjs ----

/** A run's formatting as Y.Text attributes, every prop named (null for unset), so an insert inherits nothing. */
export function runAttributes(item: {
  text?: string;
  styles?: RunStyles;
  link?: TextLink;
  block?: TextBlock;
  soft?: boolean;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const prop of RUN_PROPS) out[prop] = item.styles?.[prop] ?? null;
  out[LINK_ATTR] = item.link ? { ...item.link } : null;
  const breaks = holdsBlock(item.text ?? "\n");
  out[SOFT_ATTR] = item.soft && breaks ? true : null;
  out[BLOCK_ATTR] = item.block && breaks && !item.soft ? { ...item.block } : null;
  return out;
}

type DeltaOp = { insert?: unknown; attributes?: Record<string, unknown> };

/** A Y.Text's delta as runs. */
export function runsFromDelta(delta: DeltaOp[]): TextRun[] {
  const out: TextRun[] = [];
  for (const op of delta) {
    if (typeof op.insert !== "string") continue;
    const attrs = op.attributes ?? {};
    const styles: RunStyles = {};
    for (const prop of RUN_PROPS) {
      const value = attrs[prop];
      if (typeof value === "string" && value) styles[prop] = value;
    }
    const block = normalizeBlock(attrs[BLOCK_ATTR]);
    const link = normalizeLink(attrs[LINK_ATTR]);
    const soft = attrs[SOFT_ATTR] === true;
    if ((!block && !soft) || holdsBlock(op.insert)) {
      out.push(run(op.insert, styles, link, block, soft));
      continue;
    }
    // Words typed into a list item as it was listed can share its format: only its "\n" holds it.
    for (const part of op.insert.split(/(\n+)/)) if (part) out.push(run(part, styles, link, block, soft));
  }
  return mergeRuns(out);
}

/** A Y.Text's content as runs, with the last line's block (kept beside it, as "lastBlock") as their end run. */
export const yTextRuns = (text: Y.Text, lastBlock?: unknown): TextRun[] =>
  mergeRuns(withEnd(runsFromDelta(text.toDelta() as DeltaOp[]), normalizeBlock(lastBlock)));

/** The delta that writes runs into an empty Y.Text. */
function deltaOf(runs: TextRun[]): DeltaOp[] {
  return runs.map((item) => {
    const attributes: Record<string, unknown> = {};
    for (const [prop, value] of Object.entries(item.styles ?? {})) attributes[prop] = value;
    if (item.link) attributes[LINK_ATTR] = { ...item.link };
    if (item.block) attributes[BLOCK_ATTR] = { ...item.block };
    if (item.soft) attributes[SOFT_ATTR] = true;
    return Object.keys(attributes).length ? { insert: item.text, attributes } : { insert: item.text };
  });
}

/** A new Y.Text holding runs, ready to set into a map; the end run's block goes in the map's "lastBlock". */
export function yTextFrom(runs: TextRun[]): Y.Text {
  const text = new Y.Text();
  const delta = deltaOf(splitEnd(mergeRuns(runs)).body);
  if (delta.length) text.applyDelta(delta);
  return text;
}

/** A UTF-16 index that doesn't split a surrogate pair, moved back when it would. */
function pairSafe(text: string, index: number): number {
  const code = text.charCodeAt(index - 1);
  return index > 0 && code >= 0xd800 && code <= 0xdbff ? index - 1 : index;
}

/**
 * Makes a Y.Text hold `runs` with the smallest change: the text that differs between the common start and end is
 * replaced, and only the ranges whose formatting differs are formatted. Someone typing elsewhere in the same text at
 * the same time keeps their words.
 */
export function applyRuns(text: Y.Text, runs: TextRun[]): void {
  const want = splitEnd(mergeRuns(runs)).body;
  const before = text.toString();
  const after = runsText(want);
  const max = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < max && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;
  prefix = pairSafe(before, prefix);
  let suffix = 0;
  while (
    suffix < max - prefix &&
    before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)
  )
    suffix++;
  if (suffix > 0 && pairSafe(after, after.length - suffix) !== after.length - suffix) suffix--;
  const removed = before.length - prefix - suffix;
  if (removed > 0) text.delete(prefix, removed);
  let at = prefix;
  for (const piece of sliceRuns(want, prefix, after.length - suffix)) {
    text.insert(at, piece.text, runAttributes(piece));
    at += piece.text.length;
  }
  // Formatting: walk what is there now against what is wanted, and patch where they differ.
  const have = runsFromDelta(text.toDelta() as DeltaOp[]);
  const edges = new Set<number>([0, after.length]);
  for (const list of [have, want]) {
    let offset = 0;
    for (const item of list) {
      offset += item.text.length;
      edges.add(offset);
    }
  }
  const points = [...edges].filter((point) => point <= after.length).sort((a, b) => a - b);
  for (let i = 0; i + 1 < points.length; i++) {
    const start = points[i] as number;
    const end = points[i + 1] as number;
    if (end <= start) continue;
    // Between two edges both sides are one run each.
    const currentRun = sliceRuns(have, start, end)[0] ?? { text: "" };
    const wanted = sliceRuns(want, start, end)[0];
    if (!wanted || sameFormat(currentRun, wanted)) continue;
    const patch: Record<string, unknown> = {};
    for (const prop of RUN_PROPS) {
      const next = wanted.styles?.[prop] ?? null;
      if ((currentRun.styles?.[prop] ?? null) !== next) patch[prop] = next;
    }
    if (!sameLink(currentRun.link, wanted.link)) patch[LINK_ATTR] = wanted.link ? { ...wanted.link } : null;
    if (!sameBlock(currentRun.block, wanted.block)) patch[BLOCK_ATTR] = wanted.block ? { ...wanted.block } : null;
    if (!currentRun.soft !== !wanted.soft) patch[SOFT_ATTR] = wanted.soft ? true : null;
    if (Object.keys(patch).length) text.format(start, end - start, patch);
  }
}

/** A patch as Y.Text attributes for format(). */
export function patchAttributes(patch: RunPatch): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [prop, value] of Object.entries(patch.styles ?? {}))
    if (isRunProp(prop)) out[prop] = value === undefined || value === "" ? null : value;
  if (patch.link !== undefined) out[LINK_ATTR] = patch.link ? { ...patch.link } : null;
  return out;
}

// ---- Paragraphs and lists ----

/**
 * One paragraph of formatted text: its runs (without the "\n" that ends it), its block (null for a plain
 * paragraph) and where its words start and end in the text.
 */
export type TextLine = { runs: TextRun[]; block: TextBlock | null; start: number; end: number };

/**
 * Formatted text as paragraphs, split at its line breaks; the last one takes the end run's block. A soft break stays
 * inside its paragraph, as a run of its own.
 */
export function textLines(runs: TextRun[]): TextLine[] {
  const { body, end } = splitEnd(runs);
  const lines: TextLine[] = [];
  let current: TextRun[] = [];
  let start = 0;
  let offset = 0;
  for (const item of body) {
    if (item.soft) {
      current.push(run(item.text, item.styles, undefined, undefined, true));
      offset += item.text.length;
      continue;
    }
    const parts = item.text.split("\n");
    parts.forEach((part, i) => {
      if (i > 0) {
        lines.push({ runs: current, block: item.block ?? null, start, end: offset });
        offset += 1;
        start = offset;
        current = [];
      }
      if (part) {
        current.push(run(part, item.styles, item.link));
        offset += part.length;
      }
    });
  }
  lines.push({ runs: current, block: end, start, end: offset });
  return lines;
}

/** Paragraphs back to runs, each list item's block on its ending "\n" (or the end run). */
export function fromLines(lines: TextLine[]): TextRun[] {
  const out: TextRun[] = [];
  lines.forEach((line, i) => {
    out.push(...line.runs);
    if (i < lines.length - 1) out.push(line.block ? { text: "\n", block: { ...line.block } } : { text: "\n" });
    else if (line.block) out.push({ text: "", block: { ...line.block } });
  });
  return mergeRuns(out);
}

const BULLETS = ["\u2022", "\u25e6", "\u25aa"];

/**
 * Each paragraph's list marker, or null: a bullet by its depth, or its number in the run of numbered items at its
 * depth (a shallower item or a plain paragraph starts the count again, as nested HTML lists number).
 */
export function listMarkers(lines: TextLine[]): (string | null)[] {
  const counts: number[] = [];
  return lines.map((line) => {
    const block = line.block;
    if (!block) {
      counts.length = 0;
      return null;
    }
    const depth = block.indent ?? 0;
    counts.length = depth + 1;
    if (block.list === "bullet") {
      counts[depth] = 0;
      return BULLETS[depth % BULLETS.length] as string;
    }
    counts[depth] = (counts[depth] ?? 0) + 1;
    return `${counts[depth]}.`;
  });
}

/**
 * The paragraphs a range touches (a caret touches its own). A selection ending where a paragraph starts, as a triple
 * click or Shift Down leaves it, holds none of that paragraph.
 */
export function linesIn(lines: TextLine[], start: number, end: number): number[] {
  const out: number[] = [];
  lines.forEach((line, i) => {
    if ((end > start ? line.start < end : line.start <= end) && line.end >= start) out.push(i);
  });
  return out.length ? out : [lines.length - 1];
}

/**
 * The list format an edit that takes out the line breaks between `from` and `to` leaves the joined paragraph: the
 * first paragraph's, as Backspace at the start of a paragraph keeps the one above's in a word processor. A paragraph's
 * format sits on the break ending it, so without this the joined one would take the last paragraph's. Undefined when
 * no paragraph break goes, or when the edit starts at its paragraph's start and so takes all of it.
 */
export function joinedBlock(runs: TextRun[], from: number, to: number): { block: TextBlock | null } | undefined {
  if (to <= from || !runsText(runs).slice(from, to).includes("\n")) return undefined;
  const lines = textLines(runs);
  const first = lines.find((line) => line.start <= from && from <= line.end);
  const last = lines.find((line) => line.start <= to && to <= line.end);
  if (!first || !last || first === last || from === first.start || sameBlock(first.block, last.block)) return undefined;
  return { block: first.block };
}

/** Sets the block of every paragraph a range touches, from what each has now (null makes it plain). */
export function setLineBlocks(
  runs: TextRun[],
  start: number,
  end: number,
  next: (current: TextBlock | null) => TextBlock | null,
): TextRun[] {
  const lines = textLines(runs);
  for (const i of linesIn(lines, start, end)) {
    const line = lines[i] as TextLine;
    line.block = next(line.block);
  }
  return fromLines(lines);
}
