import type * as Y from "yjs";
import { type Interaction, renameTargets } from "./prototype-model";

/**
 * After nodes are copied in one insert (duplicate, paste), their interactions that point at layers copied along with
 * them point at the copies instead, like Figma: a duplicated page's "scroll to" lands in the duplicate, and two
 * frames copied together keep linking to each other. `created` maps copied ids to new ones.
 */
export function remapInteractionTargets(doc: { nodesMap: Y.Map<Y.Map<unknown>> }, created: Map<string, string>) {
  if (!created.size) return;
  for (const id of created.values()) {
    const map = doc.nodesMap.get(id);
    const interactions = map?.get("interactions") as Interaction[] | undefined;
    if (!map || !Array.isArray(interactions) || !interactions.length) continue;
    let changed = false;
    const next = renameTargets(interactions, (target) => {
      const renamed = created.get(target);
      if (renamed && renamed !== target) changed = true;
      return renamed ?? target;
    });
    if (changed) map.set("interactions", next);
  }
}
