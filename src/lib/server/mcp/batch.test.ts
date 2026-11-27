import { describe, expect, it } from "vitest";
import { runBatch } from "./batch";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("runBatch", () => {
  it("runs at most `concurrency` jobs at once, each runner on its own slot", async () => {
    let running = 0;
    let most = 0;
    const slots = new Set<number>();
    const { done, unfinished } = await runBatch([1, 2, 3, 4, 5, 6, 7], { concurrency: 3 }, async (job, slot) => {
      running++;
      most = Math.max(most, running);
      slots.add(slot);
      await wait(5);
      running--;
      return job * 2;
    });
    expect(most).toBe(3);
    expect([...slots].sort()).toEqual([0, 1, 2]);
    expect(unfinished).toEqual([]);
    expect([...done.values()].sort((a, b) => Number(a) - Number(b))).toEqual([2, 4, 6, 8, 10, 12, 14]);
  });

  it("keeps a job's error with the job and carries on with the rest", async () => {
    const { done } = await runBatch(["ok", "bad", "fine"], { concurrency: 1 }, async (job) => {
      if (job === "bad") throw new Error("no page");
      return job;
    });
    expect(done.get("ok")).toBe("ok");
    expect((done.get("bad") as Error).message).toBe("no page");
    expect(done.get("fine")).toBe("fine");
  });

  it("starts nothing after startBy and reports what never ran, in order", async () => {
    let clock = 0;
    const { done, unfinished } = await runBatch(
      ["a", "b", "c", "d"],
      { concurrency: 1, startBy: 2, now: () => clock },
      async (job) => {
        clock++;
        return job;
      },
    );
    expect([...done.keys()]).toEqual(["a", "b"]);
    expect(unfinished).toEqual(["c", "d"]);
  });

  it("answers at stopAt with what finished, leaving the slow job unfinished", async () => {
    const started = Date.now();
    const { done, unfinished } = await runBatch(
      [5, 400, 6],
      { concurrency: 3, stopAt: Date.now() + 60 },
      async (ms) => {
        await wait(ms);
        return ms;
      },
    );
    expect(Date.now() - started).toBeLessThan(300);
    expect(unfinished).toEqual([400]);
    expect(done.size).toBe(2);
  });

  it("does nothing for an empty batch", async () => {
    const { done, unfinished } = await runBatch([], { concurrency: 4 }, async () => 1);
    expect(done.size).toBe(0);
    expect(unfinished).toEqual([]);
  });
});
