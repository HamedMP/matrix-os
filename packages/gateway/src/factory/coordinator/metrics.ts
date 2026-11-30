/**
 * Factory metrics (spec 2730 "Metrics") over runs that ended in the window:
 * merged clean rate, cost per merged PR per cost basis (never summed across
 * bases), assign → PR and cycle time medians, interventions per run.
 */
import { COST_BASES, type CostBasis, type FactoryMetrics } from "@matrix-os/contracts/factory";
import type { RunRow } from "../store/repository.js";

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.round(value * 10) / 10;
}

const minutesBetween = (a: Date | string | null, b: Date | string | null): number | null =>
  a && b ? Math.max(0, (new Date(b).getTime() - new Date(a).getTime()) / 60_000) : null;

export function computeFactoryMetrics(rows: readonly RunRow[], options: { windowDays: number; factoryId: string | null }): FactoryMetrics {
  const runs = options.factoryId ? rows.filter((row) => row.factory_id === options.factoryId) : [...rows];
  const count = (outcome: string) => runs.filter((row) => row.outcome === outcome).length;
  const mergedClean = count("merged_clean");
  const mergedRework = count("merged_rework");
  const closedUnmerged = count("closed_unmerged");
  const denominator = mergedClean + mergedRework + closedUnmerged;
  const merged = runs.filter((row) => row.outcome === "merged_clean" || row.outcome === "merged_rework");
  const costPerMergedPr = COST_BASES.flatMap((basis: CostBasis) => {
    const inBasis = merged.filter((row) => row.cost_basis === basis);
    if (inBasis.length === 0) return [];
    const total = inBasis.reduce((sum, row) => sum + Number(row.cost_usd), 0);
    return [{ basis, costUsd: Math.round((total / inBasis.length) * 100) / 100, mergedPrs: inBasis.length }];
  });
  const assignToPr = runs.map((row) => minutesBetween(row.created_at, row.pr_opened_at)).filter((value): value is number => value !== null);
  const cycle = merged.map((row) => minutesBetween(row.created_at, row.merged_at ?? row.finished_at)).filter((value): value is number => value !== null);
  return {
    factoryId: options.factoryId,
    windowDays: options.windowDays,
    runs: runs.length,
    mergedClean,
    mergedRework,
    closedUnmerged,
    mergedCleanRate: denominator === 0 ? null : Math.round((mergedClean / denominator) * 1000) / 1000,
    costPerMergedPr,
    assignToPrMedianMinutes: median(assignToPr),
    cycleTimeMedianMinutes: median(cycle),
    interventionsPerRun: runs.length === 0 ? null : Math.round((runs.reduce((sum, row) => sum + Number(row.interventions), 0) / runs.length) * 100) / 100,
  };
}
