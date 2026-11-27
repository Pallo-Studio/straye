import { convexQuery } from "@convex-dev/react-query";
import { useQueryClient } from "@tanstack/react-query";
import {
  type OptionalRestArgsOrSkip,
  type PaginatedQueryArgs,
  usePaginatedQuery as usePaginatedConvexQuery,
} from "convex/react";
import type { FunctionReference, FunctionReturnType, PaginationOptions, PaginationResult } from "convex/server";
import { useQuery as useCachedQuery } from "convex-helpers/react/cache/hooks";
import { createContext, useContext } from "react";

/**
 * Whether the browser's Convex socket has signed in. <SignedIn> renders its page straight away, with what the
 * server read for it, and sets this once the socket can read as the person; until then live queries wait instead
 * of asking as nobody (and being refused). Anywhere outside <SignedIn> it is true: those pages manage their own.
 */
export const LiveReady = createContext(true);

/** Whether live queries, mutations and actions can run as the signed-in person yet. */
export function useLiveReady(): boolean {
  return useContext(LiveReady);
}

/**
 * The app's live query. The same as convex-helpers' cached useQuery (one subscription per query and arguments,
 * kept for a while after the page unmounts), with two additions that make pages show their data the moment they
 * render:
 *
 * - Until the socket has signed in it doesn't subscribe at all (see LiveReady).
 * - While the live result is still on its way, it answers with what React Query already holds for the same query
 *   and arguments: the copy the server read for the first page load (route loaders, dehydrated with the page), or
 *   one a hover preloaded (lib/prefetch.ts). ConvexQueryClient keeps those copies live, so they are never older than
 *   the socket's view of the data.
 */
export function useQuery<Query extends FunctionReference<"query">>(
  query: Query,
  ...args: OptionalRestArgsOrSkip<Query>
): FunctionReturnType<Query> | undefined {
  const ready = useContext(LiveReady);
  const queryArgs = (args[0] ?? {}) as Query["_args"] | "skip";
  const skipped = queryArgs === "skip";
  const live = useCachedQuery(
    query,
    ...((ready && !skipped ? [queryArgs] : ["skip"]) as OptionalRestArgsOrSkip<Query>),
  );
  const queryClient = useQueryClient();
  if (live !== undefined || skipped) return live;
  return queryClient.getQueryData<FunctionReturnType<Query>>(convexQuery(query, queryArgs).queryKey);
}

/** Convex's paginated query, held back until the socket has signed in like useQuery above. */
export function usePaginatedQuery<
  Query extends FunctionReference<"query", "public", { paginationOpts: PaginationOptions }, PaginationResult<unknown>>,
>(query: Query, args: PaginatedQueryArgs<Query> | "skip", options: { initialNumItems: number }) {
  const ready = useContext(LiveReady);
  return usePaginatedConvexQuery(query, ready ? args : "skip", options);
}
