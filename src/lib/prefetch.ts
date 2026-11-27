import { convexQuery } from "@convex-dev/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type { FunctionArgs, FunctionReference } from "convex/server";
import type { Session } from "./session";

/**
 * Starts a live Convex query ahead of the page that reads it, so the page shows its data the moment it renders.
 * Never awaited: hovering a link (the router preloads on intent) or running a route's loader starts the
 * subscription, and a navigation never waits on data the page has a skeleton for. ConvexQueryClient keeps the copy
 * live, and lib/live.ts reads the same subscription through convex-helpers' cache.
 *
 * A failed read is left to the page, which shows its skeleton and then the live answer or its error.
 */
export function prefetchLive<Query extends FunctionReference<"query">>(
  queryClient: QueryClient,
  query: Query,
  args: FunctionArgs<Query>,
): void {
  void queryClient.prefetchQuery(convexQuery(query, args));
}

/** Whether the dashboard's team queries will answer this person: members of a workspace that isn't paused. */
export function readsTeamFiles(me: Session | undefined) {
  return !!me?.team && me.team.role !== "guest" && !me.team.paused;
}
