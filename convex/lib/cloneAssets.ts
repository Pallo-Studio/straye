import * as Y from "yjs";

// A copy of a file owns its images (docClone.ts): every upload its original's docs point at (assets/<fromId>/...) is
// copied under the copy's own prefix (assets/<toId>/..., same name), and the copy's docs point at those. Otherwise
// deleting the original for good, which purges its assets, would blank the copy. Pure: Yjs only, no Convex.
//
// An asset URL ends in its key whatever base it has (the public asset origin, the Convex site's /assets route, or a
// bare /assets path), and a key holds the file id it belongs to, so the rewrite looks for the key alone.

const keyPattern = (fileId: string) =>
  new RegExp(`(?<=/)assets/${fileId.replace(/[^\w-]/g, "")}/([a-f0-9]{24}\\.[a-z0-9]+)`, "g");

/** `text` with the original's asset keys moved to the copy's, and the keys (of the original) it named. */
export function moveAssetKeys(text: string, from: string, to: string): { text: string; keys: string[] } {
  const keys = new Set<string>();
  const out = text.replace(keyPattern(from), (_whole, name: string) => {
    keys.add(`assets/${from}/${name}`);
    return `assets/${to}/${name}`;
  });
  return { text: out, keys: [...keys] };
}

/** Rewrites one value; answers the new value, or undefined when it holds none of the original's keys. */
function rewriteValue(value: unknown, from: string, to: string, keys: Set<string>): unknown {
  if (typeof value === "string") {
    const moved = moveAssetKeys(value, from, to);
    if (!moved.keys.length) return undefined;
    for (const key of moved.keys) keys.add(key);
    return moved.text;
  }
  if (value && typeof value === "object" && !(value instanceof Y.AbstractType) && !(value instanceof Uint8Array)) {
    // Plain JSON kept in a map (a node's fills, a video fill's settings, a page's SEO).
    const moved = moveAssetKeys(JSON.stringify(value), from, to);
    if (!moved.keys.length) return undefined;
    for (const key of moved.keys) keys.add(key);
    return JSON.parse(moved.text);
  }
  return undefined;
}

function rewriteType(type: Y.AbstractType<unknown>, from: string, to: string, keys: Set<string>) {
  if (type instanceof Y.Map) {
    for (const [name, value] of [...type.entries()]) {
      if (value instanceof Y.AbstractType) rewriteType(value, from, to, keys);
      else {
        const next = rewriteValue(value, from, to, keys);
        if (next !== undefined) type.set(name, next);
      }
    }
  } else if (type instanceof Y.Array) {
    const items = type.toArray();
    items.forEach((value, index) => {
      if (value instanceof Y.AbstractType) rewriteType(value, from, to, keys);
      else {
        const next = rewriteValue(value, from, to, keys);
        if (next === undefined) return;
        type.delete(index, 1);
        type.insert(index, [next]);
      }
    });
  } else if (type instanceof Y.Text) {
    const moved = moveAssetKeys(type.toString(), from, to);
    if (moved.keys.length) {
      for (const key of moved.keys) keys.add(key);
      type.delete(0, type.length);
      type.insert(0, moved.text);
    }
  }
}

/**
 * Moves every asset key of `from` in a doc to `to`, in place, and answers the original's keys it found. Top-level
 * types are typed by what they hold (a map has keys, an array has items), as a doc loaded from updates leaves them
 * untyped until read.
 */
export function moveDocAssets(ydoc: Y.Doc, from: string, to: string): string[] {
  const keys = new Set<string>();
  ydoc.transact(() => {
    for (const [name, raw] of [...ydoc.share.entries()]) {
      const untyped = raw as unknown as { _map: Map<string, unknown>; _start: unknown };
      const type =
        raw instanceof Y.Map || raw instanceof Y.Array || raw instanceof Y.Text
          ? raw
          : untyped._map.size
            ? ydoc.getMap(name)
            : untyped._start
              ? ydoc.getArray(name)
              : null;
      if (type) rewriteType(type as Y.AbstractType<unknown>, from, to, keys);
    }
  }, "clone");
  return [...keys];
}
