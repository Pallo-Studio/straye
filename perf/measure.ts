import type { Page, TestInfo } from "@playwright/test";
import type { ProbeResult } from "./probe";

// Statistics and reporting shared by the perf tests. Each test attaches its measurement as a "perf-result" JSON
// attachment; perf/reporter.ts gathers them into perf-results.json and the table printed at the end.

export type Metric = {
  /** Stable id for trend tracking, e.g. "dashboard.repeat-open". */
  id: string;
  title: string;
  unit: "ms";
  /** The value judged against the budget: the median of the runs (or of each run's statistic). */
  value: number;
  budget: number;
  pass: boolean;
  /** Every measured run, warm-ups left out. */
  samples: number[];
  /** Where the times came from: the app's performance mark, the DOM probe, or the rAF sampler. */
  source: string;
  extra?: Record<string, unknown>;
};

export const median = (values: number[]) => quantile(values, 0.5);

/** Linear-interpolated quantile, q in [0, 1]. */
export function quantile(values: number[], q: number): number {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return (sorted[low] as number) + ((sorted[high] as number) - (sorted[low] as number)) * (at - low);
}

export const round = (value: number) => Math.round(value * 10) / 10;

export function metric(input: Omit<Metric, "pass" | "value"> & { value?: number }): Metric {
  const value = round(input.value ?? median(input.samples));
  return { ...input, value, samples: input.samples.map(round), pass: value <= input.budget };
}

export async function attach(testInfo: TestInfo, metrics: Metric[]): Promise<void> {
  for (const m of metrics) {
    console.log(
      `[perf] ${m.id}: ${m.value} ${m.unit} (budget ${round(m.budget)} ${m.unit}, ${m.pass ? "ok" : "OVER"}) ` +
        `runs=[${m.samples.join(", ")}] source=${m.source}`,
    );
  }
  await testInfo.attach("perf-result", { body: JSON.stringify(metrics), contentType: "application/json" });
}

/**
 * Navigates and waits for this document's probe (perf/probe.ts) to see its target, then answers the time it took
 * from navigation start: the app's own paint mark when it set one of `marks`, else the probe's.
 */
export async function timeNavigation(
  page: Page,
  url: string,
  marks: string[] = [],
  timeout = 60_000,
): Promise<{ ms: number; source: string; probeMs: number }> {
  await page.goto(url, { waitUntil: "commit", timeout });
  await page.waitForFunction(() => window.__strayeProbe?.at != null, null, { timeout, polling: 50 });
  const { probe, mark } = await page.evaluate((names) => {
    const found = names
      .map((name) => performance.getEntriesByName(name, "mark")[0])
      .find((entry): entry is PerformanceEntry => !!entry);
    return {
      probe: window.__strayeProbe as ProbeResult,
      mark: found ? { name: found.name, at: found.startTime } : null,
    };
  }, marks);
  const probeMs = probe.at as number;
  return mark ? { ms: mark.at, source: `mark ${mark.name}`, probeMs } : { ms: probeMs, source: "dom", probeMs };
}
