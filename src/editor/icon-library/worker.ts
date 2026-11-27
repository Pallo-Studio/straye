/// <reference lib="webworker" />
import type { IconSetId } from "@straye/doc";
import { buildIndex, type IconHit, type IconIndex, iconByName, loadIconSet, searchIcons } from "../../lib/icons/search";

// The icon library's search, off the main thread: the set's data (half a megabyte for Lucide, almost four for
// Hugeicons) is loaded, parsed and indexed here on first use, and the panel only ever receives the icons it shows.

export type IconRequest =
  | { id: number; kind: "search"; set: IconSetId; query: string; limit: number; offset: number }
  | { id: number; kind: "names"; set: IconSetId; names: string[] };

export type IconResponse = { id: number; hits: IconHit[]; total: number } | { id: number; error: string };

const indexes = new Map<IconSetId, Promise<IconIndex>>();
const indexFor = (set: IconSetId) => {
  let index = indexes.get(set);
  if (!index) {
    index = loadIconSet(set).then(buildIndex);
    indexes.set(set, index);
  }
  return index;
};

self.onmessage = async (event: MessageEvent<IconRequest>) => {
  const request = event.data;
  try {
    const index = await indexFor(request.set);
    if (request.kind === "names") {
      const hits = request.names.map((name) => iconByName(index, name)).filter((hit): hit is IconHit => !!hit);
      postMessage({ id: request.id, hits, total: hits.length } satisfies IconResponse);
      return;
    }
    const { hits, total } = searchIcons(index, request.query, { limit: request.limit, offset: request.offset });
    postMessage({ id: request.id, hits, total } satisfies IconResponse);
  } catch (error) {
    postMessage({
      id: request.id,
      error: error instanceof Error ? error.message : String(error),
    } satisfies IconResponse);
  }
};
