import { splitTopLevel } from "./css";
import type { Styles } from "./types";

// CSS grid as the canvas edits it: track lists (grid-template-columns and rows) read into tracks and written back,
// the arithmetic behind dragging a track's edge, and where a child sits (grid-column, grid-row). The browser lays
// the grid out; these only read and write the declarations, plus a little geometry over the sizes it resolved.
// Pure, so the editor, the MCP server and tests share them.

/** One track size: a flexible fraction, a fixed length, auto, minmax(min, max), or anything else as written. */
export type Track =
  | { kind: "fr"; value: number }
  | { kind: "px"; value: number }
  | { kind: "auto" }
  | { kind: "minmax"; min: string; max: Track }
  | { kind: "raw"; css: string };

/** An entry in a track list: a track, or repeat(count, tracks), where count may be auto-fill or auto-fit. */
export type TrackItem = Track | { kind: "repeat"; count: number | "auto-fill" | "auto-fit"; tracks: Track[] };

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

function parseTrack(css: string): Track {
  const value = css.trim();
  const fr = /^(\d*\.?\d+)fr$/i.exec(value);
  if (fr) return { kind: "fr", value: Number(fr[1]) };
  const length = /^(\d*\.?\d+)(px)?$/i.exec(value);
  if (length) return { kind: "px", value: Number(length[1]) };
  if (value.toLowerCase() === "auto") return { kind: "auto" };
  const minmax = /^minmax\((.*)\)$/i.exec(value);
  if (minmax) {
    const [min = "", max = ""] = splitTopLevel(minmax[1] ?? "", ",").map((part) => part.trim());
    if (min && max) return { kind: "minmax", min, max: parseTrack(max) };
  }
  return { kind: "raw", css: value };
}

/** Splits a track list on spaces outside brackets and parentheses: line names like [full-start] stay one word. */
function words(css: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of css.trim()) {
    if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
    if (/\s/.test(char) && depth === 0) {
      if (current) out.push(current);
      current = "";
    } else current += char;
  }
  if (current) out.push(current);
  return out;
}

/** "repeat(3, 1fr) 200px" as track items. Line names ([a]) are dropped: the canvas neither shows nor edits them. */
export function parseTracks(css: string | undefined): TrackItem[] {
  if (!css || css.trim() === "none") return [];
  const out: TrackItem[] = [];
  for (const word of words(css)) {
    if (word.startsWith("[")) continue;
    const repeat = /^repeat\((.*)\)$/i.exec(word);
    if (repeat) {
      const [count = "", ...rest] = splitTopLevel(repeat[1] ?? "", ",");
      const tracks = words(rest.join(","))
        .filter((part) => !part.startsWith("["))
        .map(parseTrack);
      const n = count.trim().toLowerCase();
      const parsed = n === "auto-fill" || n === "auto-fit" ? n : Number.parseInt(n, 10);
      if (tracks.length && (typeof parsed === "string" || (Number.isFinite(parsed) && parsed > 0)))
        out.push({ kind: "repeat", count: parsed, tracks });
      continue;
    }
    out.push(parseTrack(word));
  }
  return out;
}

export function formatTrack(track: Track): string {
  switch (track.kind) {
    case "fr":
      return `${round(track.value)}fr`;
    case "px":
      return `${round(track.value)}px`;
    case "auto":
      return "auto";
    case "minmax":
      return `minmax(${track.min}, ${formatTrack(track.max)})`;
    default:
      return track.css;
  }
}

export function serializeTracks(items: TrackItem[]): string {
  return items
    .map((item) =>
      item.kind === "repeat" ? `repeat(${item.count}, ${item.tracks.map(formatTrack).join(" ")})` : formatTrack(item),
    )
    .join(" ");
}

/** Whether a list repeats to fill its container (auto-fill or auto-fit), so its track count is the browser's. */
export function autoRepeats(items: TrackItem[]): boolean {
  return items.some((item) => item.kind === "repeat" && typeof item.count === "string");
}

/** Every track, repeats written out. Null for auto-fill and auto-fit lists, whose count only the layout knows. */
export function expandTracks(items: TrackItem[]): Track[] | null {
  if (autoRepeats(items)) return null;
  const out: Track[] = [];
  for (const item of items) {
    if (item.kind !== "repeat") out.push(item);
    else for (let i = 0; i < (item.count as number); i++) out.push(...item.tracks);
  }
  return out;
}

/** Tracks back to a list, folding three or more equal tracks in a row into repeat(). */
export function compressTracks(tracks: Track[]): TrackItem[] {
  const out: TrackItem[] = [];
  let i = 0;
  while (i < tracks.length) {
    const css = formatTrack(tracks[i] as Track);
    let j = i + 1;
    while (j < tracks.length && formatTrack(tracks[j] as Track) === css) j++;
    const run = j - i;
    if (run >= 3) out.push({ kind: "repeat", count: run, tracks: [tracks[i] as Track] });
    else for (let k = i; k < j; k++) out.push(tracks[k] as Track);
    i = j;
  }
  return out;
}

/** How many tracks a list declares, or null when it repeats to fill. */
export function trackCount(css: string | undefined): number | null {
  const tracks = expandTracks(parseTracks(css));
  return tracks ? tracks.length : null;
}

/**
 * A list with `count` tracks. A single repeat changes its count; otherwise tracks are added (copies of the last,
 * 1fr when there is none) or taken off the end.
 */
export function withTrackCount(css: string | undefined, count: number): string {
  const n = Math.max(1, Math.round(count));
  const items = parseTracks(css);
  const only = items[0];
  if (items.length === 1 && only?.kind === "repeat" && typeof only.count === "number" && only.tracks.length === 1)
    return n === 1 ? formatTrack(only.tracks[0] as Track) : serializeTracks([{ ...only, count: n }]);
  const tracks = expandTracks(items) ?? [];
  if (!tracks.length) return n === 1 ? "1fr" : `repeat(${n}, 1fr)`;
  const next = tracks.slice(0, n);
  while (next.length < n) next.push(next[next.length - 1] as Track);
  return serializeTracks(compressTracks(next));
}

/** The flexible part of a track, for fr tracks and minmax(x, Nfr). */
export function flexOf(track: Track | undefined): number | null {
  if (!track) return null;
  if (track.kind === "fr") return track.value;
  if (track.kind === "minmax" && track.max.kind === "fr") return track.max.value;
  return null;
}

function withFlex(track: Track, value: number): Track {
  const fr: Track = { kind: "fr", value: Math.max(0.05, round(value)) };
  return track.kind === "minmax" ? { ...track, max: fr } : fr;
}

/**
 * Drags the edge after track `index` by `delta` px, given the sizes the browser resolved for every track. Two
 * flexible tracks trade fractions so the pair keeps its width; a fixed track grows into a flexible neighbour;
 * anything else becomes a fixed size. A list that repeats to fill changes the repeated track's minimum instead,
 * which is what decides how many tracks fit.
 */
export function resizeTrack(css: string | undefined, index: number, sizes: number[], delta: number): string {
  const items = parseTracks(css);
  const size = sizes[index] ?? 0;
  if (autoRepeats(items)) {
    const next = items.map((item) => {
      if (item.kind !== "repeat" || typeof item.count !== "string" || item.tracks.length !== 1) return item;
      const track = item.tracks[0] as Track;
      const min = `${Math.max(1, Math.round(size + delta))}px`;
      const resized: Track =
        track.kind === "minmax" ? { ...track, min } : { kind: "px", value: Number.parseFloat(min) };
      return { ...item, tracks: [resized] };
    });
    return serializeTracks(next);
  }
  const tracks = expandTracks(items) ?? [];
  const a = tracks[index];
  if (!a) return css ?? "";
  const b = tracks[index + 1];
  const sizeB = sizes[index + 1] ?? 0;
  const fa = flexOf(a);
  const fb = flexOf(b);
  if (fa !== null && fb !== null && b && size + sizeB > 0) {
    const d = Math.max(-size + 1, Math.min(delta, sizeB - 1));
    const perPx = (fa + fb) / (size + sizeB);
    tracks[index] = withFlex(a, (size + d) * perPx);
    tracks[index + 1] = withFlex(b, (sizeB - d) * perPx);
  } else if (fa !== null && b?.kind === "px") {
    tracks[index + 1] = { kind: "px", value: Math.max(1, Math.round(sizeB - delta)) };
  } else if (fa !== null && !b) {
    // The last flexible track's right edge: its width is the container's, so it turns fixed.
    tracks[index] = { kind: "px", value: Math.max(1, Math.round(size + delta)) };
  } else {
    tracks[index] = { kind: "px", value: Math.max(1, Math.round(size + delta)) };
  }
  return serializeTracks(compressTracks(tracks));
}

/** Resolved sizes from getComputedStyle's grid-template-columns ("120px 240px"), or [] for none. */
export function resolvedSizes(computed: string | undefined): number[] {
  if (!computed || computed === "none") return [];
  return words(computed)
    .filter((word) => !word.startsWith("["))
    .map((word) => Number.parseFloat(word))
    .filter((n) => Number.isFinite(n));
}

/** Where each track starts and ends along an axis, from its resolved sizes, the gap and the padding before it. */
export function trackSpans(sizes: number[], gap: number, start = 0): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let at = start;
  for (const size of sizes) {
    out.push({ start: at, end: at + size });
    at += size + gap;
  }
  return out;
}

/** The track a coordinate falls in (the nearest one when it is in a gap or outside), or -1 with no tracks. */
export function trackAt(spans: { start: number; end: number }[], at: number): number {
  let best = -1;
  let distance = Number.POSITIVE_INFINITY;
  spans.forEach((span, i) => {
    const d = at < span.start ? span.start - at : at > span.end ? at - span.end : 0;
    if (d < distance) {
      distance = d;
      best = i;
    }
  });
  return best;
}

// ---- Placement of children ----

/** Where a child sits on one axis: its start line (null for auto placement) and how many tracks it spans. */
export type GridPlacement = { start: number | null; span: number };

/** Reads grid-column or grid-row ("auto", "2", "span 2", "1 / span 3", "1 / 3"). Line names count as auto. */
export function parsePlacement(value: string | undefined): GridPlacement {
  if (!value) return { start: null, span: 1 };
  const [first = "", second] = value.split("/").map((part) => part.trim());
  const spanOf = (part: string) => /^span\s+(\d+)$/i.exec(part)?.[1];
  const line = (part: string) => (/^-?\d+$/.test(part) ? Number(part) : null);
  const firstSpan = spanOf(first);
  if (firstSpan) return { start: null, span: Number(firstSpan) };
  const start = line(first);
  if (second === undefined) return { start, span: 1 };
  const secondSpan = spanOf(second);
  if (secondSpan) return { start, span: Number(secondSpan) };
  const end = line(second);
  if (start !== null && end !== null && start > 0 && end > start) return { start, span: end - start };
  return { start, span: 1 };
}

/** The shortest grid-column or grid-row for a placement, or null when it is plain auto placement. */
export function formatPlacement(placement: GridPlacement): string | null {
  const span = Math.max(1, Math.round(placement.span));
  if (placement.start === null) return span > 1 ? `span ${span}` : null;
  return span > 1 ? `${placement.start} / span ${span}` : String(placement.start);
}

/** A child's column and row placement, from grid-column and grid-row or their longhands. */
export function childPlacement(styles: Styles): { column: GridPlacement; row: GridPlacement } {
  const axis = (short: string, start: string, end: string) => {
    if (styles[short]) return parsePlacement(styles[short]);
    if (styles[start] || styles[end])
      return parsePlacement(`${styles[start] ?? "auto"}${styles[end] ? ` / ${styles[end]}` : ""}`);
    return { start: null, span: 1 };
  };
  return {
    column: axis("gridColumn", "gridColumnStart", "gridColumnEnd"),
    row: axis("gridRow", "gridRowStart", "gridRowEnd"),
  };
}

/** The names a grid-template-areas value defines, in reading order. */
export function areaNames(areas: string | undefined): string[] {
  const names: string[] = [];
  for (const match of (areas ?? "").matchAll(/"([^"]*)"|'([^']*)'/g)) {
    for (const name of (match[1] ?? match[2] ?? "").trim().split(/\s+/))
      if (name && !/^\.+$/.test(name) && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Grid shorthands in pasted CSS, written out as the longhands the canvas edits: `grid-template: rows / columns`,
 * `grid: rows / columns`, `grid-area: row / column` with numbers, and the start and end longhands joined into
 * grid-column and grid-row. Anything the canvas can't edit (areas inside grid-template) stays as written.
 */
export function normalizeGridStyles(styles: Styles): Styles {
  const out: Styles = { ...styles };
  for (const short of ["gridTemplate", "grid"] as const) {
    const value = out[short];
    if (value === undefined || /["']/.test(value) || /auto-flow/.test(value)) continue;
    const [rows, columns] = splitTopLevel(value, "/").map((part) => part.trim());
    if (rows === undefined || columns === undefined) continue;
    out.gridTemplateRows ??= rows;
    out.gridTemplateColumns ??= columns;
    delete out[short];
  }
  const area = out.gridArea;
  if (area && /^[\d\s/span-]+$/i.test(area)) {
    const [rowStart, columnStart, rowEnd, columnEnd] = area.split("/").map((part) => part.trim());
    if (rowStart) out.gridRow ??= rowEnd ? `${rowStart} / ${rowEnd}` : rowStart;
    if (columnStart) out.gridColumn ??= columnEnd ? `${columnStart} / ${columnEnd}` : columnStart;
    delete out.gridArea;
  }
  for (const [short, start, end] of [
    ["gridColumn", "gridColumnStart", "gridColumnEnd"],
    ["gridRow", "gridRowStart", "gridRowEnd"],
  ] as const) {
    if (out[start] === undefined && out[end] === undefined) continue;
    if (out[short] === undefined) out[short] = `${out[start] ?? "auto"}${out[end] ? ` / ${out[end]}` : ""}`;
    delete out[start];
    delete out[end];
  }
  return out;
}

/** Style properties that belong to a grid container. */
export const GRID_CONTAINER_PROPS = [
  "gridTemplateColumns",
  "gridTemplateRows",
  "gridTemplateAreas",
  "gridAutoFlow",
  "gridAutoColumns",
  "gridAutoRows",
  "justifyItems",
  "placeItems",
  "placeContent",
] as const;

/** Style properties that place a child in its grid. */
export const GRID_CHILD_PROPS = [
  "gridColumn",
  "gridRow",
  "gridArea",
  "gridColumnStart",
  "gridColumnEnd",
  "gridRowStart",
  "gridRowEnd",
  "justifySelf",
  "placeSelf",
] as const;
