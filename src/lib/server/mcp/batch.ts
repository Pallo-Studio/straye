// Running a batch of slow jobs (an artboard drawn by Browser Rendering, say) a few at a time, within a time budget.
// An MCP tool call has to answer inside its timeout (handler.ts), and one page load per artboard, one after another,
// ran past it for batches of a few dozen frames: the agent got "timed out" and none of the files that were made.
// Now a few pages draw at once, nothing new starts after `startBy`, and whatever hasn't finished by `stopAt` is
// reported as not done, so the call answers in time with every file it did make.

export type BatchOptions = {
  /** How many jobs run at once. */
  concurrency: number;
  /** No job starts after this time (ms since the epoch). */
  startBy?: number;
  /** The batch answers by this time (ms since the epoch), whatever is still running. */
  stopAt?: number;
  now?: () => number;
};

export type BatchResult<T, R> = {
  /** Each job that finished, with what it made or the error it threw. */
  done: Map<T, R | Error>;
  /** Jobs never started (out of time) or still running at `stopAt`, in the order they were given. */
  unfinished: T[];
};

/**
 * Runs `run` for each job, at most `concurrency` at once. `slot` (0 to concurrency - 1) says which runner took the
 * job, so a runner can keep its own browser tab between jobs.
 */
export async function runBatch<T, R>(
  jobs: T[],
  options: BatchOptions,
  run: (job: T, slot: number) => Promise<R>,
): Promise<BatchResult<T, R>> {
  const now = options.now ?? Date.now;
  const done = new Map<T, R | Error>();
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(options.concurrency, jobs.length)) }, async (_, slot) => {
    while (next < jobs.length) {
      if (options.startBy !== undefined && now() >= options.startBy) return;
      const job = jobs[next++] as T;
      try {
        const result = await run(job, slot);
        done.set(job, result);
      } catch (error) {
        done.set(job, error instanceof Error ? error : new Error(String(error)));
      }
    }
  });
  const all = Promise.all(runners);
  const stopAt = options.stopAt;
  if (stopAt === undefined) await all;
  else {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      all,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, stopAt - now()));
      }),
    ]);
    clearTimeout(timer);
  }
  // A job finishing after the answer went is dropped: a copy of the map is what the caller sees.
  return { done: new Map(done), unfinished: jobs.filter((job) => !done.has(job)) };
}

/** What an export says about a node it ran out of time for. */
export const OUT_OF_TIME =
  "Not exported: this batch ran out of time before this node was drawn. Export it again, in a call of its own or a smaller batch.";
