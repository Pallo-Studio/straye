import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { dirname } from "node:path";
import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { budgets, network4g, resultsFile, runs, warmups } from "./config";
import type { Metric } from "./measure";

// Gathers each test's "perf-result" attachment into perf-results.json (one file per run, for tracking trends across
// commits) and prints a table of every target with its budget. A target whose test errored before measuring is
// listed as such, never dropped.

type Row = Metric & { test: string; status: TestResult["status"]; error?: string };

export default class PerfReporter implements Reporter {
  private rows: Row[] = [];
  private started = new Date();

  onTestEnd(test: TestCase, result: TestResult): void {
    if (test.parent.project()?.name !== "perf") return;
    const attachment = result.attachments.find((a) => a.name === "perf-result" && a.body);
    const error = result.errors[0]?.message?.split("\n")[0];
    if (!attachment?.body) {
      this.rows.push({
        id: test.title,
        title: test.title,
        unit: "ms",
        value: Number.NaN,
        budget: Number.NaN,
        pass: false,
        samples: [],
        source: "none",
        test: test.title,
        status: result.status,
        ...(error ? { error } : {}),
      });
      return;
    }
    for (const m of JSON.parse(attachment.body.toString()) as Metric[])
      this.rows.push({ ...m, test: test.title, status: result.status });
  }

  onEnd(result: FullResult): void {
    const commit = gitCommit();
    const report = {
      startedAt: this.started.toISOString(),
      finishedAt: new Date().toISOString(),
      status: result.status,
      commit,
      runs,
      warmups,
      budgets,
      network4g,
      machine: { cpu: cpus()[0]?.model ?? "unknown", cores: cpus().length, memoryGb: Math.round(totalmem() / 2 ** 30) },
      results: this.rows.map((row) => ({ ...row, value: Number.isNaN(row.value) ? null : row.value })),
    };
    mkdirSync(dirname(resultsFile), { recursive: true });
    writeFileSync(resultsFile, `${JSON.stringify(report, null, 2)}\n`);

    const lines = [
      "",
      `Straye perf (${commit ?? "unknown commit"}), median of ${runs} runs after ${warmups} warm-up`,
      "",
      pad(["target", "median", "budget", "result", "runs"]),
      pad(["------", "------", "------", "------", "----"]),
      ...this.rows.map((row) =>
        pad([
          row.id,
          Number.isNaN(row.value) ? "-" : `${row.value} ${row.unit}`,
          Number.isNaN(row.budget) ? "-" : `${Math.round(row.budget * 10) / 10} ${row.unit}`,
          Number.isNaN(row.value) ? `ERROR (${row.status})` : row.pass ? "PASS" : "FAIL",
          row.error ?? row.samples.join(", "),
        ]),
      ),
      "",
      `Written to ${resultsFile}`,
      "",
    ];
    console.log(lines.join("\n"));

    // On GitHub Actions, the same table on the run's summary page.
    const summaryFile = process.env.GITHUB_STEP_SUMMARY;
    if (summaryFile) {
      const cell = (value: number, unit: string) => (Number.isNaN(value) ? "-" : `${value} ${unit}`);
      const summary = [
        `### Straye perf, median of ${runs} runs`,
        "",
        "| Target | Median | Budget | Result | Runs |",
        "| --- | --- | --- | --- | --- |",
        ...this.rows.map(
          (row) =>
            `| ${row.title} | ${cell(row.value, row.unit)} | ${cell(Math.round(row.budget * 10) / 10, row.unit)} | ` +
            `${Number.isNaN(row.value) ? "error" : row.pass ? "pass" : "**fail**"} | ${row.error ?? row.samples.join(", ")} |`,
        ),
        "",
      ];
      appendFileSync(summaryFile, summary.join("\n"));
    }
  }

  printsToStdio(): boolean {
    return true;
  }
}

const widths = [26, 12, 12, 16];
const pad = (cells: string[]) =>
  cells.map((cell, i) => (widths[i] ? cell.padEnd(widths[i] as number) : cell)).join(" ");

function gitCommit(): string | null {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}
