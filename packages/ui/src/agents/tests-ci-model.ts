import type { CiCheck, ProjectCi, ProjectTestFailure, ProjectTestRun, ProjectTestsState, RerunFailedCiResponse } from "@matrix-os/contracts/agents-orchestration";

/** "214 passed, 2 failed"; without a parsed summary only the exit code (never "0 failed"). */
export function runSummary(run: ProjectTestRun): string {
  if (run.state === "running") return "Running tests…";
  if (run.state === "timed_out") return "Timed out after 15 min";
  if (run.state === "failed_to_start") return "Could not start the test command";
  if (run.state === "cancelled") return "Stopped";
  if (run.passed === null || run.failed === null) return `Finished · exit ${run.exitCode ?? "unknown"} (no test summary found)`;
  return run.failed > 0 ? `${run.passed} passed, ${run.failed} failed` : `${run.passed} passed`;
}

const basename = (path: string) => path.split(/[\\/]/).pop() || path;

/** "attach.test.ts › resumes after close": the file, then the test's own name (its last segment). */
export function failureTitle(failure: ProjectTestFailure): string {
  const parts = failure.name.split(/\s+[>›]\s+|::/);
  const test = parts[parts.length - 1] ?? failure.name;
  const prefix = failure.file ? basename(failure.file) : parts.length > 1 ? parts.slice(0, -1).join(" › ") : null;
  return prefix ? `${prefix} › ${test}` : test;
}

export function filePath(projectPath: string, file: string): string {
  return file.startsWith("/") ? file : `${projectPath.replace(/\/+$/, "")}/${file}`;
}

export function durationText(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

/** Right-hand text of a CI row: duration, "failed", "running · 4 min", "pending", … */
export function checkDetail(check: CiCheck, now: number): string {
  if (check.state === "running") {
    const started = check.startedAt ? Date.parse(check.startedAt) : NaN;
    return Number.isFinite(started) ? `running · ${Math.max(1, Math.round((now - started) / 60_000))} min` : "running";
  }
  if (check.state === "passed" && check.startedAt && check.completedAt) {
    const ms = Date.parse(check.completedAt) - Date.parse(check.startedAt);
    if (Number.isFinite(ms) && ms >= 0) return ms < 60_000 ? `${Math.round(ms / 1000)}s` : durationText(ms);
  }
  return check.state;
}

/** What "Rerun failed checks" says after it answers (3h.3). */
export function ciRerunText(result: RerunFailedCiResponse): string {
  if (result.state === "ok") return `Rerunning ${result.runs} ${result.runs === 1 ? "workflow" : "workflows"} on GitHub`;
  switch (result.reason) {
    case "no_failed": return "No failed GitHub Actions checks to rerun";
    case "no_pr": return "No pull request for this branch yet";
    case "gh_missing": return "Install the GitHub CLI (gh) to rerun checks";
    case "gh_unauthenticated": return "Run gh auth login in a terminal to rerun checks";
    default: return "Couldn't rerun the checks. Try again.";
  }
}

export function ciUnavailableText(ci: Extract<ProjectCi, { state: "unavailable" }>): string {
  switch (ci.reason) {
    case "no_pr": return "No pull request for this branch yet";
    case "gh_missing": return "Install the GitHub CLI (gh) to see CI";
    case "gh_unauthenticated": return "Run gh auth login in a terminal to see CI";
    default: return "CI is unavailable right now";
  }
}

/** The Local row: its summary and the one action it offers (none without a command). */
export function localHeader(state: ProjectTestsState | null, running: boolean): { label: string; action: string | null; failedOnly: boolean } {
  const latest = state?.latest ?? null;
  const label = latest ? `Local · ${runSummary(latest)}` : state ? "Local · not run yet" : "Local · reading…";
  if (!state?.command) return { label, action: null, failedOnly: false };
  const failedOnly = latest?.state === "done" && latest.failures.some((failure) => failure.file);
  return { label, action: running ? "Running…" : failedOnly ? "Re-run failed" : "Run tests", failedOnly };
}
