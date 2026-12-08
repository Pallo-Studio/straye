import type { Peer } from "../presence";
import type { Rect } from "../store";

// Where the "is working" tags go, in screen space. One tag per agent for each cluster of frames it works on (frames
// that overlap or sit close together on screen, as nested and adjacent frames do), named so agents sharing a name
// can be told apart, and stacked upward where two tags would land on top of each other. Pure, so tests can run it.

/** A frame an agent is working on, already in screen coordinates. */
export type WorkingFrame = { clientId: number; rect: Rect };

/** right: the tag's right edge, or with `pinned`, its left edge is the canvas's (EDGE in) so it isn't cut off. */
export type WorkingTag = {
  key: string;
  label: string;
  color: string;
  right: number;
  top: number;
  width: number;
  pinned: boolean;
};

/** Frames closer than this on screen share a tag: at low zoom a whole row of frames gets one. */
const CLUSTER_GAP = 24;
/** The tag's box (WorkingTag in peers.tsx): 20 px tall, sitting 4 px above the frame. */
export const TAG_HEIGHT = 20;
const TAG_LIFT = 24;
const TAG_SPACING = 2;
/** The tag's padding, spinner and gap, and a generous width per character of 11 px semibold text. */
const TAG_CHROME = 26;
const TAG_CHAR = 5.6;
/** How far a tag keeps from the canvas's left edge when its frame runs off it. */
export const EDGE = 4;

export const tagWidth = (label: string) => Math.ceil(TAG_CHROME + label.length * TAG_CHAR);

/**
 * Each agent's name as its tags say it. Agents connected through different keys can share a name ("Straye"), so
 * those get numbered in a fixed order (their client ids, which every browser derives the same way from the key).
 */
export function agentLabels(peers: readonly Peer[]): Map<number, string> {
  const byName = new Map<string, Peer[]>();
  for (const peer of peers) {
    if (peer.state.user.kind !== "agent" || !peer.state.working?.nodeIds.length) continue;
    const list = byName.get(peer.state.user.name) ?? [];
    list.push(peer);
    byName.set(peer.state.user.name, list);
  }
  const labels = new Map<number, string>();
  for (const [name, list] of byName) {
    list.sort((a, b) => a.clientId - b.clientId);
    list.forEach((peer, index) => {
      labels.set(peer.clientId, list.length > 1 ? `${name} ${index + 1}` : name);
    });
  }
  return labels;
}

const near = (a: Rect, b: Rect, gap: number) =>
  a.x - gap <= b.x + b.width &&
  b.x - gap <= a.x + a.width &&
  a.y - gap <= b.y + b.height &&
  b.y - gap <= a.y + a.height;

/** Groups rects that overlap or come within `gap` of each other, directly or through others; returns each bound. */
export function clusterRects(rects: readonly Rect[], gap = CLUSTER_GAP): Rect[] {
  const parent = rects.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index] as number] as number;
      index = parent[index] as number;
    }
    return index;
  };
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      if (near(rects[i] as Rect, rects[j] as Rect, gap)) parent[find(i)] = find(j);
    }
  }
  const bounds = new Map<number, Rect>();
  rects.forEach((rect, index) => {
    const root = find(index);
    const bound = bounds.get(root);
    if (!bound) {
      bounds.set(root, { ...rect });
      return;
    }
    const right = Math.max(bound.x + bound.width, rect.x + rect.width);
    const bottom = Math.max(bound.y + bound.height, rect.y + rect.height);
    bound.x = Math.min(bound.x, rect.x);
    bound.y = Math.min(bound.y, rect.y);
    bound.width = right - bound.x;
    bound.height = bottom - bound.y;
  });
  return Array.from(bounds.values());
}

const collide = (a: WorkingTag, b: WorkingTag) =>
  a.right - a.width < b.right &&
  b.right - b.width < a.right &&
  a.top < b.top + TAG_HEIGHT &&
  b.top < a.top + TAG_HEIGHT;

/**
 * The tags for every agent's working frames: on the top right of each cluster, the higher ones placed first, and a
 * tag that would cover one already placed moves up above it (or below, if it would leave the top of the canvas).
 */
export function layoutWorkingTags(
  frames: readonly WorkingFrame[],
  peers: readonly Peer[],
  wording = (name: string) => `${name} is working`,
): WorkingTag[] {
  const labels = agentLabels(peers);
  const byPeer = new Map<number, Rect[]>();
  for (const frame of frames) {
    const list = byPeer.get(frame.clientId) ?? [];
    list.push(frame.rect);
    byPeer.set(frame.clientId, list);
  }
  const wanted: WorkingTag[] = [];
  for (const peer of peers) {
    const rects = byPeer.get(peer.clientId);
    const name = labels.get(peer.clientId);
    if (!rects || name === undefined) continue;
    const label = wording(name);
    const width = tagWidth(label);
    for (const bound of clusterRects(rects)) {
      const right = bound.x + bound.width;
      const pinned = right - width < EDGE;
      wanted.push({
        key: `${peer.clientId}@${Math.round(bound.x)},${Math.round(bound.y)}`,
        label,
        color: peer.state.user.color,
        right: pinned ? EDGE + width : right,
        top: bound.y - TAG_LIFT,
        width,
        pinned,
      });
    }
  }
  wanted.sort((a, b) => a.top - b.top || b.right - a.right || a.key.localeCompare(b.key));
  const placed: WorkingTag[] = [];
  const step = TAG_HEIGHT + TAG_SPACING;
  for (const tag of wanted) {
    const at = (top: number) => ({ ...tag, top });
    let candidate = tag;
    for (let tries = 0; tries <= placed.length && placed.some((other) => collide(candidate, other)); tries++) {
      candidate = at(candidate.top - step);
    }
    if (candidate.top < 0) {
      candidate = at(tag.top);
      for (let tries = 0; tries <= placed.length && placed.some((other) => collide(candidate, other)); tries++) {
        candidate = at(candidate.top + step);
      }
    }
    placed.push(candidate);
  }
  return placed;
}
