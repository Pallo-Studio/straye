import type { IconSetId } from "@straye/doc";

// The icon library's data and search, shared by the editor's search worker and the MCP server. A set is the JSON
// scripts/icon-data.ts writes: its licence and package, and one row per icon [name, search words, React component,
// inner SVG]. Search runs over a small index built once per set: each icon's name parts and words, lowercased.

export type IconRow = [name: string, words: string, component: string, body: string];

export type IconSetData = {
  set: IconSetId;
  label: string;
  version: string;
  license: string;
  package: string;
  strokeWidth: number;
  icons: IconRow[];
};

export type IconHit = { set: IconSetId; name: string; component: string; tags: string[]; body: string };

export type IconIndex = {
  data: IconSetData;
  /** Per icon: its name parts ("arrow", "up", "right") and its search words. */
  terms: { name: string[]; words: string[] }[];
  byName: Map<string, number>;
};

/** The set's JSON, loaded on first use (a chunk of its own in the editor and the Worker). */
export async function loadIconSet(set: IconSetId): Promise<IconSetData> {
  const module =
    set === "lucide"
      ? await import("./data/lucide.json")
      : set === "tabler"
        ? await import("./data/tabler.json")
        : set === "reicon"
          ? await import("./data/reicon.json")
          : await import("./data/hugeicons.json");
  return (module.default ?? module) as unknown as IconSetData;
}

const split = (text: string) =>
  text
    .toLowerCase()
    .split(/[\s\-_]+/)
    .filter(Boolean);

export function buildIndex(data: IconSetData): IconIndex {
  const byName = new Map<string, number>();
  const terms = data.icons.map(([name, words], i) => {
    byName.set(name, i);
    return { name: split(name), words: split(words) };
  });
  return { data, terms, byName };
}

/**
 * How well an icon matches the query's terms, or 0 when one of them matches nothing. A term matches a name part
 * or a search word it starts; the whole name, the name's start and name parts outrank search words.
 */
export function scoreIcon(name: string, terms: { name: string[]; words: string[] }, query: string[]): number {
  if (!query.length) return 1;
  const joined = query.join("-");
  if (name === joined) return 1000;
  let score = name.startsWith(joined) ? 400 : 0;
  for (const term of query) {
    const inName = terms.name.findIndex((part) => part.startsWith(term));
    if (inName >= 0) {
      score += terms.name[inName] === term ? 60 : 40;
      // Earlier parts say more about what the icon is: "user" in user-plus beats it in circle-user.
      score += Math.max(0, 10 - inName * 3);
      continue;
    }
    const inWords = terms.words.findIndex((word) => word.startsWith(term));
    if (inWords >= 0) {
      score += terms.words.includes(term) ? 25 : 15;
      // A set lists an icon's words most telling first: "home" leads house's, and trails dock's.
      score += Math.max(0, 10 - inWords * 2);
      continue;
    }
    if (name.includes(term)) {
      score += 5;
      continue;
    }
    return 0;
  }
  return score;
}

/** Icons for a query, best first (then shorter, then alphabetical); `offset` and `limit` page through them. */
export function searchIcons(
  index: IconIndex,
  query: string,
  options: { limit?: number; offset?: number } = {},
): { hits: IconHit[]; total: number } {
  const terms = split(query);
  const scored: { i: number; score: number }[] = [];
  index.data.icons.forEach(([name], i) => {
    const score = scoreIcon(name, index.terms[i] as IconIndex["terms"][number], terms);
    if (score > 0) scored.push({ i, score });
  });
  if (terms.length)
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const an = index.data.icons[a.i]?.[0] ?? "";
      const bn = index.data.icons[b.i]?.[0] ?? "";
      return an.length - bn.length || an.localeCompare(bn);
    });
  const offset = Math.max(0, options.offset ?? 0);
  const limit = Math.max(1, Math.min(options.limit ?? 120, 1000));
  return {
    total: scored.length,
    hits: scored.slice(offset, offset + limit).map(({ i }) => hitAt(index, i)),
  };
}

function hitAt(index: IconIndex, i: number): IconHit {
  const [name, words, component, body] = index.data.icons[i] as IconRow;
  return { set: index.data.set, name, component, tags: words ? words.split(" ") : [], body };
}

/** One icon by its exact name, or null. */
export function iconByName(index: IconIndex, name: string): IconHit | null {
  const i = index.byName.get(name.trim().toLowerCase());
  return i === undefined ? null : hitAt(index, i);
}

/** Close names for one that isn't there, for "did you mean". */
export function nearNames(index: IconIndex, name: string, count = 5): string[] {
  // A typo past the start ("rockett") matches nothing as typed: drop letters from the end until something does.
  for (let query = name.trim(); query.length >= 3; query = query.slice(0, -1)) {
    const hits = searchIcons(index, query, { limit: count }).hits;
    if (hits.length) return hits.map((hit) => hit.name);
  }
  return [];
}
