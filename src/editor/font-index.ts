import type { NodeData } from "@straye/doc";
import { primaryFamily } from "./fonts";

const EMPTY: readonly string[] = [];

/** Page fonts follow changed layers, so moving a layer never rescans the whole file. */
export class PageFontIndex {
  private pages = new Map<string, Map<string, number>>();
  private snapshots = new Map<string, readonly string[]>();

  clear() {
    this.pages.clear();
    this.snapshots.clear();
  }

  families(pageId: string): readonly string[] {
    let snapshot = this.snapshots.get(pageId);
    if (!snapshot) {
      const counts = this.pages.get(pageId);
      snapshot = counts?.size ? [...counts.keys()] : EMPTY;
      this.snapshots.set(pageId, snapshot);
    }
    return snapshot;
  }

  replace(before: NodeData | undefined, after: NodeData | undefined) {
    const previous = familiesOf(before);
    const next = familiesOf(after);
    for (const family of previous) {
      if (before?.pageId === after?.pageId && next.has(family)) continue;
      if (before) this.adjust(before.pageId, family, -1);
    }
    for (const family of next) {
      if (before?.pageId === after?.pageId && previous.has(family)) continue;
      if (after) this.adjust(after.pageId, family, 1);
    }
  }

  private adjust(pageId: string, family: string, delta: number) {
    let counts = this.pages.get(pageId);
    if (!counts) {
      counts = new Map();
      this.pages.set(pageId, counts);
    }
    const previous = counts.get(family) ?? 0;
    const next = previous + delta;
    if (next > 0) counts.set(family, next);
    else counts.delete(family);
    if (!previous || !next) this.snapshots.delete(pageId);
    if (!counts.size) this.pages.delete(pageId);
  }
}

function familiesOf(node: NodeData | undefined): Set<string> {
  const families = new Set<string>();
  const add = (value: string | undefined) => {
    const family = primaryFamily(value);
    if (family) families.add(family);
  };
  add(node?.styles.fontFamily);
  for (const run of node?.runs ?? []) add(run.styles?.fontFamily);
  return families;
}
