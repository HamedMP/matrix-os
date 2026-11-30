// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FactoryMetrics, FactoryRun, FactoryStageRun, UsageTotals } from "@matrix-os/contracts/factory/client";
import type { ControlTowerClient, ControlTowerEvent, RunDetail } from "../../../packages/ui/src/control-tower/client";
import { DiffView } from "../../../packages/ui/src/control-tower/FilesView";
import { SetupChecklist } from "../../../packages/ui/src/control-tower/SetupChecklist";
import { timelineSteps } from "../../../packages/ui/src/control-tower/StageTimeline";
import { kpiTiles } from "../../../packages/ui/src/control-tower/team-model";
import { runWorker, useRunWorkers } from "../../../packages/ui/src/control-tower/use-run-workers";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const usage = (costUsd = 0, costBasis: UsageTotals["costBasis"] = "unknown"): UsageTotals => ({
  inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, costBasis,
});

function run(overrides: Partial<FactoryRun>): FactoryRun {
  return {
    id: "run_a1", taskId: "task_a1", taskKey: null, title: "Toggle", factoryId: "matrix-os", factoryVersion: 1,
    source: "board", status: "running", currentStage: "implement", failureCode: null, branch: null, prNumber: null, prUrl: null,
    prState: null, outcome: null, usage: usage(), interventions: 0, createdAt: "2026-11-29T10:00:00.000Z",
    startedAt: null, prOpenedAt: null, finishedAt: null, mergedAt: null, revision: 1, ...overrides,
  };
}

function stage(overrides: Partial<FactoryStageRun>): FactoryStageRun {
  return {
    id: "stg_1", runId: "run_a1", stageId: "implement", stageKind: "implement", kind: "stage", attempt: 1,
    employeeId: null, roleId: null, roleVersion: null, harness: null, model: null, accessSource: null,
    status: "running", failureCode: null, usage: usage(), startedAt: "2026-11-29T10:00:00.000Z", finishedAt: null, ...overrides,
  };
}

describe("timelineSteps", () => {
  it("marks the running stage current when its configured id differs from its kind", () => {
    const steps = timelineSteps(run({ currentStage: "build" }), [stage({ stageId: "build", stageKind: "implement" })]);
    expect(steps.map((step) => step.state)).toEqual(["current", "upcoming", "upcoming", "upcoming"]);
  });

  it("marks earlier stages done when a custom-id later stage is running", () => {
    const steps = timelineSteps(run({ currentStage: "code-review" }), [
      stage({ id: "stg_1", stageId: "build", stageKind: "implement", status: "finished", finishedAt: "2026-11-29T10:05:00.000Z" }),
      stage({ id: "stg_2", stageId: "code-review", stageKind: "review" }),
    ]);
    expect(steps.map((step) => step.state)).toEqual(["done", "current", "upcoming", "upcoming"]);
  });

  // Fault detected: a run stopped with /stop showed its unfinished stage with a completion checkmark.
  it("marks the current stage of a cancelled run cancelled, not done", () => {
    const steps = timelineSteps(run({ currentStage: "review", status: "cancelled", outcome: "cancelled", finishedAt: "2026-11-29T10:09:00.000Z" }), [
      stage({ id: "stg_1", status: "finished", finishedAt: "2026-11-29T10:05:00.000Z" }),
      stage({ id: "stg_2", stageId: "review", stageKind: "review", status: "cancelled", finishedAt: "2026-11-29T10:09:00.000Z" }),
    ]);
    expect(steps.map((step) => step.state)).toEqual(["done", "cancelled", "upcoming", "upcoming"]);
  });

  it("still uses the stage id when it names a kind and no stage record exists yet", () => {
    expect(timelineSteps(run({ currentStage: "review" }), []).map((step) => step.state)).toEqual(["done", "current", "upcoming", "upcoming"]);
  });
});

describe("kpiTiles", () => {
  const metrics = (costPerMergedPr: FactoryMetrics["costPerMergedPr"]): FactoryMetrics => ({
    factoryId: null, windowDays: 7, runs: 3, mergedClean: 2, mergedRework: 1, closedUnmerged: 0, mergedCleanRate: 2 / 3,
    costPerMergedPr, assignToPrMedianMinutes: null, cycleTimeMedianMinutes: null, interventionsPerRun: null,
  });

  it("shows every known cost basis separately, without summing them", () => {
    const tile = kpiTiles(metrics([
      { basis: "metered", costUsd: 4.1, mergedPrs: 1 },
      { basis: "api_equivalent", costUsd: 6.4, mergedPrs: 2 },
      { basis: "unknown", costUsd: 0, mergedPrs: 1 },
    ])).find((entry) => entry.id === "cost");
    expect(tile?.value).toBe("$4.10 · $6.40");
    expect(tile?.detail).toBe("metered · api-equivalent");
  });

  it("keeps the single-basis tile unchanged", () => {
    const tile = kpiTiles(metrics([{ basis: "metered", costUsd: 4.1, mergedPrs: 1 }])).find((entry) => entry.id === "cost");
    expect(tile).toMatchObject({ value: "$4.10", detail: "metered" });
  });

  it("waits for a merge when no basis is known", () => {
    const tile = kpiTiles(metrics([{ basis: "unknown", costUsd: 0, mergedPrs: 1 }])).find((entry) => entry.id === "cost");
    expect(tile).toMatchObject({ value: null, detail: "After the first merge" });
  });
});

describe("useRunWorkers", () => {
  it("reloads every run that changed within one signal burst", async () => {
    vi.useFakeTimers();
    const listeners = new Set<(event: ControlTowerEvent) => void>();
    const employeeFor: Record<string, string> = { run_a1: "emp_old1", run_b2: "emp_old2" };
    const getRun = vi.fn(async (runId: string): Promise<RunDetail> => ({
      run: run({ id: runId }),
      stages: [stage({ runId, employeeId: employeeFor[runId] ?? null })],
      events: [],
    } as unknown as RunDetail));
    const client = {
      getRun,
      subscribe(listener: (event: ControlTowerEvent) => void) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    } as unknown as ControlTowerClient;
    const runs = [run({ id: "run_a1" }), run({ id: "run_b2" })];

    const { result } = renderHook(() => useRunWorkers(client, runs));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.run_a1?.employeeId).toBe("emp_old1");
    expect(result.current.run_b2?.employeeId).toBe("emp_old2");

    employeeFor.run_a1 = "emp_new1";
    employeeFor.run_b2 = "emp_new2";
    await act(async () => {
      for (const listener of listeners) listener({ type: "stage.updated", runId: "run_a1", stageRunId: "stg_9", at: "2026-11-29T10:01:00.000Z" });
      for (const listener of listeners) listener({ type: "stage.updated", runId: "run_b2", stageRunId: "stg_8", at: "2026-11-29T10:01:00.000Z" });
      await vi.advanceTimersByTimeAsync(200);
    });

    expect(result.current.run_a1?.employeeId).toBe("emp_new1");
    expect(result.current.run_b2?.employeeId).toBe("emp_new2");
  });
});

describe("runWorker", () => {
  const finished = { status: "finished" as const, finishedAt: "2026-11-29T10:05:00.000Z" };

  // Fault detected: the board kept showing r1 during the second review because attempt counts failure retries.
  it("counts review rounds in the current cycle, not failure retries", () => {
    const worker = runWorker([
      stage({ id: "stg_1", ...finished }),
      stage({ id: "stg_2", stageId: "review", stageKind: "review", ...finished }),
      stage({ id: "stg_3", stageId: "review", stageKind: "implement", ...finished }),
      stage({ id: "stg_4", stageId: "review", stageKind: "review", ...finished }),
      stage({ id: "stg_5", stageId: "review", stageKind: "implement", ...finished }),
      stage({ id: "stg_6", stageId: "review", stageKind: "review", status: "failed", finishedAt: "2026-11-29T10:06:00.000Z" }),
      stage({ id: "stg_7", stageId: "review", stageKind: "review", attempt: 2, employeeId: "emp_rev" }),
    ]);
    expect(worker).toEqual({ employeeId: "emp_rev", reviewRound: 3 });
  });

  it("starts review rounds again after a rework implement", () => {
    expect(runWorker([
      stage({ id: "stg_1", ...finished }),
      stage({ id: "stg_2", stageId: "review", stageKind: "review", ...finished }),
      stage({ id: "stg_3", stageId: "review", stageKind: "review", ...finished }),
      stage({ id: "stg_4", ...finished }),
      stage({ id: "stg_5", stageId: "review", stageKind: "review" }),
    ]).reviewRound).toBe(1);
  });

  // Fault detected: a run waiting for CI stayed assigned to its former employee, so the roster opened the wrong run.
  it("has no worker when no stage is active", () => {
    expect(runWorker([stage({ id: "stg_1", employeeId: "emp_old", ...finished })]).employeeId).toBeNull();
  });
});

describe("useRunWorkers ordering", () => {
  // Fault detected: an earlier getRun answering after a newer one overwrote the newer worker.
  it("ignores a response from an older request for the same run", async () => {
    const listeners = new Set<(event: ControlTowerEvent) => void>();
    const pending: Array<(detail: RunDetail) => void> = [];
    const client = {
      getRun: vi.fn(() => new Promise<RunDetail>((resolve) => { pending.push(resolve); })),
      subscribe(listener: (event: ControlTowerEvent) => void) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    } as unknown as ControlTowerClient;
    const runs = [run({ id: "run_a1" })];
    vi.useFakeTimers();
    const { result } = renderHook(() => useRunWorkers(client, runs));
    await act(async () => {
      for (const listener of listeners) listener({ type: "stage.updated", runId: "run_a1", stageRunId: "stg_9", at: "2026-11-29T10:01:00.000Z" });
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(pending).toHaveLength(2);
    const detail = (employeeId: string) => ({ run: run({}), stages: [stage({ employeeId })], events: [] }) as unknown as RunDetail;
    await act(async () => { pending[1]!(detail("emp_new")); await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { pending[0]!(detail("emp_old")); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.run_a1?.employeeId).toBe("emp_new");
  });
});

describe("DiffView", () => {
  // Fault detected: changes after line 2,000 were dropped silently before the owner chose Restore.
  it("marks a long comparison's cutoff and shows the rest on request", () => {
    const diff = Array.from({ length: 2005 }, (_, index) => `+line ${index + 1}`).join("\n");
    render(<DiffView diff={{ a: 1, b: 2, diff } as never} />);
    expect(screen.queryByText("+line 2005")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show 5 more lines" }));
    expect(screen.getByText("+line 2005")).toBeTruthy();
  });
});

describe("SetupChecklist GitHub step", () => {
  const steps = [{ id: "github", done: true }, { id: "factory", done: false }, { id: "hire", done: false }, { id: "assign", done: false }] as const;
  // Fault detected: outside local mode the step said "GitHub connected" when only the server's GitHub app was available.
  it("describes server availability, not a connected repository, outside local mode", () => {
    render(<SetupChecklist steps={steps} next="factory" localMode={false} onSaveToken={async () => true} onHire={() => {}} />);
    expect(screen.queryByText("GitHub connected.")).toBeNull();
    expect(screen.getByText(/Matrix GitHub app is available/)).toBeTruthy();
  });

  it("uses the shared input for the local test token", () => {
    render(<SetupChecklist steps={[{ id: "github", done: false }]} next="github" localMode onSaveToken={async () => true} onHire={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Paste a test token" }));
    expect(screen.getByLabelText("Fine-grained token").className).toContain("matrix-input");
  });
});
