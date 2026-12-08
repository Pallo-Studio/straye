import type { PresenceState } from "~/lib/sync/presence-wire";
import type { Peer } from "./presence";

/**
 * Only explicit work counts. An agent may stay on a page after finishing its task. `pageForNode` gets the agent's
 * presence too: a paged file holds only the open page's layers, so an agent working elsewhere is placed by the page
 * its presence names.
 */
export function pageWork(
  peers: readonly Peer[],
  pageForNode: (id: string, state: PresenceState) => string | undefined,
): Map<string, string> {
  const pages = new Map<string, Map<string, string>>();
  for (const { state } of peers) {
    if (state.user.kind !== "agent") continue;
    for (const id of state.working?.nodeIds ?? []) {
      const page = pageForNode(id, state);
      if (!page) continue;
      let agents = pages.get(page);
      if (!agents) {
        agents = new Map();
        pages.set(page, agents);
      }
      agents.set(state.user.id, state.user.name);
    }
  }
  return new Map(
    Array.from(pages, ([page, agents]) => {
      // Several sessions of one agent are one name here: the canvas tags number them (canvas/working-tags.ts).
      const names = [...new Set(agents.values())].sort((a, b) => a.localeCompare(b));
      return [page, `${names.join(", ")} ${names.length === 1 ? "is" : "are"} working on this page`];
    }),
  );
}
