import { convexQuery } from "@convex-dev/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type { FunctionArgs, FunctionReference } from "convex/server";
import type { Session } from "./session";

/**
 * Starts a live Convex query ahead of the page that reads it, so the page shows its data the moment it renders.
 *
 * - On the server (a fresh page load) it reads the query over HTTP as the signed-in person (requireSession signs
 *   the server's Convex client in) and resolves when the answer is in React Query's cache. Route loaders return
 *   these promises together, so the reads run side by side and the page arrives with its content in the HTML; the
 *   cache travels with the page, and lib/live.ts answers from it until the browser's socket has its own copy.
 * - In the browser it is never awaited: hovering a link (the router preloads on intent) starts the subscription,
 *   and a navigation never waits on data the page has a skeleton for. ConvexQueryClient keeps the copy live, and
 *   lib/live.ts reads the same subscription through convex-helpers' cache.
 *
 * A failed read is left to the page, which shows its skeleton and then the live answer or its error.
 */
export function prefetchLive<Query extends FunctionReference<"query">>(
  queryClient: QueryClient,
  query: Query,
  args: FunctionArgs<Query>,
): Promise<void> | undefined {
  const options = convexQuery(query, args);
  if (typeof window === "undefined") return queryClient.prefetchQuery(options);
  void queryClient.prefetchQuery(options);
  return undefined;
}

/** Whether the dashboard's team queries will answer this person: members of a workspace that isn't paused. */
export function readsTeamFiles(me: Session | undefined) {
  return !!me?.team && me.team.role !== "guest" && !me.team.paused;
}
