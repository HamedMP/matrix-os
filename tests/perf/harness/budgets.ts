/**
 * Shared perf harness (spec 2780 quality bar §2; owned by WS-3, used by every perf lane).
 * A budget test collects samples, then calls `assertBudget`. It fails on zero samples, so a perf
 * test can never pass vacuously, and it records every result for the CI reporter.
 */
import { appendFile } from "node:fs/promises";

export interface PerfSummary { name: string; count: number; p50: number; p95: number; max: number; budgetMs: number; pass: boolean }

export const STUDIO_PERF_BUDGETS = {
  tabSwitchMs: 100,
  viewSwitchMs: 100,
  computerSwitchMs: 100,
  inputToPaintMs: 50,
  coldStartMs: 1_500,
  frameMs: 16.7,
  longTaskMs: 50,
} as const;

export function percentile(samples: readonly number[], p: number): number {
  if (samples.length === 0) return Number.NaN;
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}

export function summarize(name: string, samples: readonly number[], budgetMs: number): PerfSummary {
  const p95 = percentile(samples, 95);
  return {
    name,
    count: samples.length,
    p50: percentile(samples, 50),
    p95,
    max: samples.length ? Math.max(...samples) : Number.NaN,
    budgetMs,
    pass: samples.length > 0 && p95 <= budgetMs,
  };
}

/** Throws when no sample was measured or p95 is over budget. Appends a JSON line to MATRIX_PERF_REPORT when set. */
export async function assertBudget(name: string, samples: readonly number[], budgetMs: number, minSamples = 1): Promise<PerfSummary> {
  const summary = summarize(name, samples, budgetMs);
  const report = process.env.MATRIX_PERF_REPORT;
  if (report) await appendFile(report, `${JSON.stringify(summary)}\n`);
  if (summary.count < Math.max(1, minSamples)) {
    throw new Error(`[perf] ${name}: measured ${summary.count} samples, need at least ${Math.max(1, minSamples)} (no vacuous pass)`);
  }
  if (!summary.pass) {
    throw new Error(`[perf] ${name}: p95 ${summary.p95.toFixed(1)} ms is over the ${budgetMs} ms budget (n=${summary.count})`);
  }
  return summary;
}

/** Runs `fn` `runs` times (after `warmup` unmeasured runs) and returns each duration in ms. */
export async function sample(runs: number, fn: () => unknown | Promise<unknown>, warmup = 2): Promise<number[]> {
  for (let i = 0; i < warmup; i += 1) await fn();
  const samples: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now();
    await fn();
    samples.push(performance.now() - start);
  }
  return samples;
}
