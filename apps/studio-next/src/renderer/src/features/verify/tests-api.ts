import type { MatrixClient } from "@matrix-os/client";
import {
  ProjectCiSchema, ProjectTestsStateSchema, RunProjectTestsResponseSchema,
  type CiCheck, type ProjectCi, type ProjectTestRun, type ProjectTestsState,
} from "@matrix-os/contracts/agents-orchestration";
import { z } from "zod/v4";
import { gatewayJson } from "@/features/source-control/api";
import type { RepoRef } from "@/features/source-control/types";

/**
 * Tests & CI (83.8 `3246:205068`, 3h.3 `3095:49976`) on the gateway's project-tests routes:
 * `GET /api/agents/project-tests?projectPath=` (detected command + latest run),
 * `POST /api/agents/project-tests/run` and `GET /api/agents/project-tests/ci?projectPath=` (gh pr view checks).
 */
export function testsState(client: MatrixClient, repo: RepoRef, signal?: AbortSignal): Promise<ProjectTestsState> {
  return gatewayJson(client, repo.computer, `/api/agents/project-tests?${new URLSearchParams({ projectPath: repo.path })}`, ProjectTestsStateSchema, signal ? { signal } : {});
}

export async function runTests(client: MatrixClient, repo: RepoRef, failedOnly: boolean): Promise<ProjectTestRun> {
  const result = await gatewayJson(client, repo.computer, "/api/agents/project-tests/run", RunProjectTestsResponseSchema, {
    method: "POST", timeoutMs: 15 * 60_000, body: { projectPath: repo.path, failedOnly },
  });
  return result.run;
}

export function projectCi(client: MatrixClient, repo: RepoRef, signal?: AbortSignal): Promise<ProjectCi> {
  return gatewayJson(client, repo.computer, `/api/agents/project-tests/ci?${new URLSearchParams({ projectPath: repo.path })}`, ProjectCiSchema, { timeoutMs: 20_000, ...(signal ? { signal } : {}) });
}

// Mirrors fidelity b4707e3452 `RerunFailedCiResponseSchema` (not yet in this branch's contracts).
const RerunFailedSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ok"), runs: z.number().int().min(1).max(10) }),
  z.object({ state: z.literal("unavailable"), reason: z.enum(["no_pr", "no_failed", "gh_missing", "gh_unauthenticated", "error"]) }),
]);
export type RerunFailed = z.infer<typeof RerunFailedSchema>;

/** CI "Rerun failed" (3h.3): reruns the PR's failed GitHub Actions jobs (`POST …/project-tests/ci/rerun-failed`). */
export function rerunFailedCi(client: MatrixClient, repo: RepoRef): Promise<RerunFailed> {
  return gatewayJson(client, repo.computer, "/api/agents/project-tests/ci/rerun-failed", RerunFailedSchema, { method: "POST", timeoutMs: 30_000, body: { projectPath: repo.path } });
}

/** "1m 12s", "42s", "0.8 s" style durations. */
export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

/** The right-hand meta of a CI check row: "1m 12s", "running · 4 min", "failed", "queued". */
export function checkMeta(check: CiCheck, now = Date.now()): string {
  const started = check.startedAt ? Date.parse(check.startedAt) : NaN;
  const completed = check.completedAt ? Date.parse(check.completedAt) : NaN;
  if (check.state === "running") return Number.isFinite(started) ? `running · ${Math.max(1, Math.round((now - started) / 60_000))} min` : "running";
  if (check.state === "pending") return "queued";
  if (check.state === "skipped") return "skipped";
  if (check.state === "cancelled") return "cancelled";
  if (Number.isFinite(started) && Number.isFinite(completed)) return duration(completed - started);
  return check.state === "failed" ? "failed" : "";
}

/** "214 passed, 2 failed"; never "0 failed" when the output wasn't understood. */
export function runSummary(run: ProjectTestRun): string {
  if (run.state === "running") return "running…";
  if (run.state === "failed_to_start") return "couldn’t start";
  if (run.state === "timed_out") return "timed out";
  if (run.state === "cancelled") return "cancelled";
  if (run.passed === null && run.failed === null) return run.exitCode === 0 ? "passed" : `exit ${run.exitCode ?? "?"}`;
  const parts = [`${run.passed ?? 0} passed`];
  if (run.failed) parts.push(`${run.failed} failed`);
  return parts.join(", ");
}

/** A failure's file as a repo-relative path for a review comment, or null when it can't be one. */
export function repoRelative(file: string | null, repoPath: string): string | null {
  if (!file) return null;
  let path = file;
  if (repoPath && path.startsWith(`${repoPath.replace(/\/+$/, "")}/`)) path = path.slice(repoPath.replace(/\/+$/, "").length + 1);
  if (path.startsWith("/") || path.includes("\0") || path.split(/[\\/]/).includes("..")) return null;
  return path.replace(/^\.\//, "") || null;
}

export type { CiCheck, ProjectCi, ProjectTestRun, ProjectTestsState };
