import type { Peer } from "../presence";
import type { Rect } from "../store";

// Where the "is working" tags go, in screen space. Frames that agents work on and that overlap or sit close together
// on screen (nested and adjacent frames, or a whole row at low zoom) share one tag that names every agent on them, so
// agents sharing a name are numbered to tell them apart. A tag too wide for its frames shortens, and tags of separate
// clusters that would still land on each other stack. Pure, so tests can run it.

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

/** An agent as tags name it: its name, and its number among agents sharing that name. */
export type AgentName = { name: string; number?: number };

/** Frames closer than this on screen share a tag: at low zoom a whole row of frames gets one. */
const CLUSTER_GAP = 24;
/** The tag's box (WorkingTag in peers.tsx): 20 px tall, sitting 4 px above the frame. */
export const TAG_HEIGHT = 20;
const TAG_LIFT = 24;
const TAG_SPACING = 4;
/** The tag's padding, robot and gap, and a generous width per character of 11 px semibold text. */
const TAG_CHROME = 32;
const TAG_CHAR = 5.6;
/** How far a tag keeps from the canvas's left edge when its frame runs off it. */
export const EDGE = 4;
/** More agents than this on one cluster are counted rather than named. */
const NAMED = 6;

export const tagWidth = (label: string) => Math.ceil(TAG_CHROME + label.length * TAG_CHAR);

/**
 * Each working agent's name for its tags. Agents connected through different keys can share a name ("Straye"), so
 * those get numbered in a fixed order (their client ids, which every browser derives the same way from the key).
 */
export function agentNames(peers: readonly Peer[]): Map<number, AgentName> {
  const byName = new Map<string, Peer[]>();
  for (const peer of peers) {
    if (peer.state.user.kind !== "agent" || !peer.state.working?.nodeIds.length) continue;
    const list = byName.get(peer.state.user.name) ?? [];
    list.push(peer);
    byName.set(peer.state.user.name, list);
  }
  const names = new Map<number, AgentName>();
  for (const [name, list] of byName) {
    list.sort((a, b) => a.clientId - b.clientId);
    list.forEach((peer, index) => {
      names.set(peer.clientId, list.length > 1 ? { name, number: index + 1 } : { name });
    });
  }
  return names;
}

const listOf = (items: string[]) =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** Session numbers, runs of four or more as a range: 1, 2, 3, 4, 6 is "1–4" and "6". */
function runs(numbers: number[]): string[] {
  const sorted = [...numbers].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === (sorted[j] as number) + 1) j++;
    if (j - i >= 3) out.push(`${sorted[i]}–${sorted[j]}`);
    else for (let k = i; k <= j; k++) out.push(String(sorted[k]));
    i = j + 1;
  }
  return out;
}

/** "Straye 2", "Straye 2 and 4", "Straye 1–4", "Codex and Straye 1, 3": who is on a cluster, by name then number. */
export function namesOf(agents: readonly AgentName[]): string {
  const groups = new Map<string, number[]>();
  for (const agent of agents) {
    const numbers = groups.get(agent.name) ?? [];
    if (agent.number !== undefined) numbers.push(agent.number);
    groups.set(agent.name, numbers);
  }
  if (groups.size === 1) {
    const [[name, numbers]] = groups as unknown as [[string, number[]]];
    return numbers.length ? `${name} ${listOf(runs(numbers))}` : name;
  }
  return listOf(
    Array.from(groups, ([name, numbers]) => (numbers.length ? `${name} ${runs(numbers).join(", ")}` : name)),
  );
}

/** The full label, and the short one for frames too narrow to carry it. */
export function workingLabels(agents: readonly AgentName[]): { full: string; short: string } {
  if (agents.length > NAMED) return { full: `${agents.length} agents are working`, short: `${agents.length} agents` };
  const names = namesOf(agents);
  return { full: `${names} ${agents.length === 1 ? "is" : "are"} working`, short: names };
}

const near = (a: Rect, b: Rect, gap: number) =>
  a.x - gap <= b.x + b.width &&
  b.x - gap <= a.x + a.width &&
  a.y - gap <= b.y + b.height &&
  b.y - gap <= a.y + a.height;

/** Groups rects that overlap or come within `gap` of each other, directly or through others: each bound, and members. */
export function clusterRects(rects: readonly Rect[], gap = CLUSTER_GAP): { bound: Rect; members: number[] }[] {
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
  const clusters = new Map<number, { bound: Rect; members: number[] }>();
  rects.forEach((rect, index) => {
    const root = find(index);
    const cluster = clusters.get(root);
    if (!cluster) {
      clusters.set(root, { bound: { ...rect }, members: [index] });
      return;
    }
    const { bound } = cluster;
    const right = Math.max(bound.x + bound.width, rect.x + rect.width);
    const bottom = Math.max(bound.y + bound.height, rect.y + rect.height);
    bound.x = Math.min(bound.x, rect.x);
    bound.y = Math.min(bound.y, rect.y);
    bound.width = right - bound.x;
    bound.height = bottom - bound.y;
    cluster.members.push(index);
  });
  return Array.from(clusters.values());
}

const boxOf = (tag: WorkingTag): Rect => ({
  x: tag.right - tag.width,
  y: tag.top,
  width: tag.width,
  height: TAG_HEIGHT,
});

const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** A frame's title (overlay.tsx), where it sits on screen: 20 px above the frame, never wider than the frame. */
export function titleBox(frame: Rect, name: string): Rect {
  return { x: frame.x, y: frame.y - 20, width: Math.min(frame.width, Math.ceil(name.length * 6.5)), height: 16 };
}

/**
 * The tags for every agent's working frames: one on the top right of each cluster, naming the agents on it, the
 * higher ones placed first. A tag that would cover a frame's title (`titles`, from titleBox) or a tag already placed
 * moves up above it (or below, if it would leave the top of the canvas).
 */
export function layoutWorkingTags(
  frames: readonly WorkingFrame[],
  peers: readonly Peer[],
  titles: readonly Rect[] = [],
): WorkingTag[] {
  const names = agentNames(peers);
  const colors = new Map(peers.map((peer) => [peer.clientId, peer.state.user.color]));
  const known = frames.filter((frame) => names.has(frame.clientId));
  const wanted: WorkingTag[] = [];
  for (const { bound, members } of clusterRects(known.map((frame) => frame.rect))) {
    const ids = [...new Set(members.map((index) => (known[index] as WorkingFrame).clientId))];
    const agents = ids
      .map((id) => names.get(id) as AgentName)
      .sort((a, b) => a.name.localeCompare(b.name) || (a.number ?? 0) - (b.number ?? 0));
    const { full, short } = workingLabels(agents);
    // The full sentence when it fits over the frames; at low zoom, just who.
    const label = tagWidth(full) <= bound.width ? full : short;
    const width = tagWidth(label);
    const right = bound.x + bound.width;
    const pinned = right - width < EDGE;
    wanted.push({
      // Not by position: a key that changed as the camera moved would remount the tag, and restart its animation.
      key: `${[...ids].sort((a, b) => a - b).join("+")}#${members[0]}`,
      label,
      color: colors.get(ids[0] as number) as string,
      right: pinned ? EDGE + width : right,
      top: bound.y - TAG_LIFT,
      width,
      pinned,
    });
  }
  wanted.sort((a, b) => a.top - b.top || b.right - a.right || a.key.localeCompare(b.key));
  const placed: WorkingTag[] = [];
  const taken: Rect[] = [...titles];
  const step = TAG_HEIGHT + TAG_SPACING;
  const free = (tag: WorkingTag) => !taken.some((box) => overlap(boxOf(tag), box));
  for (const tag of wanted) {
    const at = (top: number) => ({ ...tag, top });
    let candidate = tag;
    for (let tries = 0; tries <= taken.length && !free(candidate); tries++) candidate = at(candidate.top - step);
    if (candidate.top < 0) {
      candidate = at(tag.top);
      for (let tries = 0; tries <= taken.length && !free(candidate); tries++) candidate = at(candidate.top + step);
    }
    placed.push(candidate);
    taken.push(boxOf(candidate));
  }
  return placed;
}
