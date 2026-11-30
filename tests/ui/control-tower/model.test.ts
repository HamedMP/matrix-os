import { describe, expect, it } from "vitest";
import type { FactoryMetrics, FactoryRun, UsageTotals } from "@matrix-os/contracts/factory/client";
import {
  RUN_COLUMNS, costText, formatMinutes, formatTokens, groupRunsByColumn, metricsSummary, readControlTowerSelection,
  runColumn, threadChannelsText, writeControlTowerSelection, DEFAULT_SELECTION,
} from "../../../packages/ui/src/control-tower/model";
import { controlTowerErrorText, ControlTowerRequestError } from "../../../packages/ui/src/control-tower/client";

const usage = (costUsd: number, costBasis: UsageTotals["costBasis"]): UsageTotals => ({
  inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, costBasis,
});

function run(overrides: Partial<FactoryRun>): FactoryRun {
  return {
    id: "run_a1", taskId: "task_a1", taskKey: "MOS-41", title: "Settings toggle", factoryId: "matrix-os", factoryVersion: 1,
    source: "board", status: "running", currentStage: "implement", failureCode: null, branch: null, prNumber: null, prUrl: null,
    prState: null, outcome: null, usage: usage(0, "unknown"), interventions: 0, createdAt: "2026-11-29T10:00:00.000Z",
    startedAt: null, prOpenedAt: null, finishedAt: null, mergedAt: null, revision: 1, ...overrides,
  };
}

describe("Control Tower model", () => {
  it("places runs in the stage columns, with ended runs in Done", () => {
    expect(RUN_COLUMNS.map((column) => column.label)).toEqual(["Queued", "Implement", "Review", "Checks", "Ship gate", "Done"]);
    expect(runColumn(run({ status: "queued", currentStage: null }))).toBe("queued");
    expect(runColumn(run({ currentStage: "review" }))).toBe("review");
    expect(runColumn(run({ status: "waiting_ci", currentStage: "checks" }))).toBe("checks");
    expect(runColumn(run({ status: "waiting_human", currentStage: "ship" }))).toBe("ship");
    expect(runColumn(run({ status: "done", outcome: "merged_clean" }))).toBe("done");
    expect(runColumn(run({ status: "failed" }))).toBe("done");
    // A custom stage id resolves through the factory's stage kinds.
    expect(runColumn(run({ currentStage: "fix-ci" }), { "fix-ci": "implement" })).toBe("implement");
    expect(runColumn(run({ currentStage: "qa" }), { qa: "review" })).toBe("review");
    // Fault detected: without factory definitions (members), a custom review stage landed under Implement.
    expect(runColumn(run({ currentStage: "qa", currentStageKind: "review" }))).toBe("review");
  });

  it("groups runs into stable columns: active oldest first, Done newest first and capped", () => {
    const done = Array.from({ length: 30 }, (_, index) => run({
      id: `run_d${index}`, status: "done", finishedAt: new Date(Date.UTC(2026, 10, 1, 0, index)).toISOString(),
    }));
    const columns = groupRunsByColumn([
      run({ id: "run_b", createdAt: "2026-11-29T11:00:00.000Z" }),
      run({ id: "run_a", createdAt: "2026-11-29T09:00:00.000Z" }),
      ...done,
    ]);
    expect(columns.implement.map((item) => item.id)).toEqual(["run_a", "run_b"]);
    expect(columns.done).toHaveLength(20);
    expect(columns.done[0]!.id).toBe("run_d29");
  });

  it("always names the cost basis and never shows an estimate as spend", () => {
    expect(costText(usage(2.4, "api_equivalent"))).toBe("$2.40 api-equivalent");
    expect(costText(usage(1.234, "metered"))).toBe("$1.23 metered");
    expect(costText(usage(0.5, "estimated"))).toBe("$0.50 estimated");
    expect(costText(usage(9, "unknown"))).toBe("Cost unknown");
  });

  it("formats tokens, minutes and thread channels", () => {
    expect(formatTokens(1_100_000)).toBe("1.1M");
    expect(formatTokens(12_300)).toBe("12.3K");
    expect(formatTokens(950)).toBe("950");
    expect(formatMinutes(41)).toBe("41m");
    expect(formatMinutes(125)).toBe("2h 5m");
    expect(formatMinutes(null)).toBe("–");
    expect(threadChannelsText(["chat", "slack", "linear"])).toBe("card chat · Slack · Linear");
  });

  it("summarises metrics per cost basis, never summed across bases", () => {
    const metrics: FactoryMetrics = {
      factoryId: "matrix-os", windowDays: 7, runs: 12, mergedClean: 7, mergedRework: 4, closedUnmerged: 1, mergedCleanRate: 0.583,
      costPerMergedPr: [{ basis: "api_equivalent", costUsd: 6.4, mergedPrs: 10 }, { basis: "metered", costUsd: 3, mergedPrs: 1 }],
      assignToPrMedianMinutes: 18, cycleTimeMedianMinutes: 41, interventionsPerRun: 1.5,
    };
    expect(metricsSummary(metrics)).toEqual([
      "Runs 7d 12", "Merged clean 58%", "$6.40/merged PR (api-equivalent)", "$3.00/merged PR (metered)", "Cycle 41m",
    ]);
    expect(metricsSummary({ ...metrics, runs: 0, mergedCleanRate: null, costPerMergedPr: [], cycleTimeMedianMinutes: null })).toEqual(["Runs 7d 0"]);
  });

  it("remembers a valid selection and ignores anything malformed", () => {
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
    expect(readControlTowerSelection(storage, "k")).toEqual(DEFAULT_SELECTION);
    writeControlTowerSelection(storage, "k", { ...DEFAULT_SELECTION, tab: "employees", runId: "run_x1abcd", employeeId: "emp_e1abcd" });
    expect(readControlTowerSelection(storage, "k")).toMatchObject({ tab: "employees", runId: "run_x1abcd", employeeId: "emp_e1abcd" });
    data.set("k", JSON.stringify({ tab: "secrets", runId: "../../etc" }));
    expect(readControlTowerSelection(storage, "k")).toEqual(DEFAULT_SELECTION);
    data.set("k", "{not json");
    expect(readControlTowerSelection(storage, "k")).toEqual(DEFAULT_SELECTION);
    const throwing = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("SecurityError"); } };
    expect(readControlTowerSelection(throwing, "k")).toEqual(DEFAULT_SELECTION);
    expect(() => writeControlTowerSelection(throwing, "k", DEFAULT_SELECTION)).not.toThrow();
  });

  it("shows only fixed copy for errors", () => {
    expect(controlTowerErrorText(new ControlTowerRequestError("owner_only", 403))).toBe("Only the owner can do this.");
    expect(controlTowerErrorText("budget_exceeded")).toBe("The run passed its budget and was stopped.");
    expect(controlTowerErrorText(new Error("ECONNREFUSED 10.0.0.4:5432 relation factory_runs"))).toBe("Something went wrong in the factory.");
    expect(controlTowerErrorText("Postgres: duplicate key")).toBe("Something went wrong in the factory.");
  });
});
