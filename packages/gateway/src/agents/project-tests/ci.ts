import { PROJECT_CI_MAX_CHECKS, PROJECT_CI_MAX_RERUNS, type CiCheck, type ProjectCi } from "@matrix-os/contracts/agents-orchestration";

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const at = Date.parse(value);
  // gh reports unfinished runs as 0001-01-01.
  return Number.isFinite(at) && at > Date.parse("2000-01-01T00:00:00Z") ? new Date(at).toISOString() : null;
}

function httpsOrNull(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

function checkRunState(status: string, conclusion: string): CiCheck["state"] {
  if (status !== "COMPLETED") return status === "IN_PROGRESS" ? "running" : "pending";
  if (conclusion === "SUCCESS" || conclusion === "NEUTRAL") return "passed";
  if (conclusion === "CANCELLED") return "cancelled";
  if (conclusion === "SKIPPED" || conclusion === "STALE") return "skipped";
  return "failed";
}

function contextState(state: string): CiCheck["state"] {
  if (state === "SUCCESS") return "passed";
  if (state === "FAILURE" || state === "ERROR") return "failed";
  return "pending";
}

/** gh `statusCheckRollup` entries (check runs and commit statuses) as one state each; malformed entries are skipped. */
export function mapCiChecks(rollup: readonly unknown[]): CiCheck[] {
  const checks: CiCheck[] = [];
  for (const raw of rollup) {
    if (checks.length >= PROJECT_CI_MAX_CHECKS) break;
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const str = (key: string) => (typeof entry[key] === "string" ? entry[key] as string : "");
    if (entry.__typename === "CheckRun" && str("name")) {
      checks.push({
        name: clip(str("name"), 200), state: checkRunState(str("status"), str("conclusion")),
        startedAt: isoOrNull(entry.startedAt), completedAt: isoOrNull(entry.completedAt), url: httpsOrNull(entry.detailsUrl),
      });
    } else if (entry.__typename === "StatusContext" && str("context")) {
      checks.push({ name: clip(str("context"), 200), state: contextState(str("state")), startedAt: isoOrNull(entry.startedAt), completedAt: null, url: httpsOrNull(entry.targetUrl) });
    }
  }
  return checks;
}

export interface GhResult { exitCode: number; stdout: string; stderr: string }

/** `gh pr view --json number,url,statusCheckRollup` output, or why there is none (no raw gh text reaches clients). */
export function readPrView(result: GhResult): ProjectCi {
  if (result.exitCode !== 0) {
    if (/no (?:pull requests|open pull requests) found/i.test(result.stderr)) return { state: "unavailable", reason: "no_pr" };
    if (/gh auth login|not logged in|authentication/i.test(result.stderr)) return { state: "unavailable", reason: "gh_unauthenticated" };
    return { state: "unavailable", reason: "error" };
  }
  try {
    const view = JSON.parse(result.stdout) as { number?: unknown; url?: unknown; statusCheckRollup?: unknown };
    const url = httpsOrNull(view.url);
    if (typeof view.number !== "number" || !Number.isInteger(view.number) || view.number < 1 || !url) return { state: "unavailable", reason: "error" };
    return { state: "ok", pr: { number: view.number, url }, checks: mapCiChecks(Array.isArray(view.statusCheckRollup) ? view.statusCheckRollup : []) };
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return { state: "unavailable", reason: "error" };
    throw error;
  }
}

const ACTIONS_RUN = /^\/[^/]+\/[^/]+\/actions\/runs\/(\d{1,20})(?:\/|$)/;

/**
 * The GitHub Actions run ids behind the failed checks, once each, at most PROJECT_CI_MAX_RERUNS.
 * Only github.com Actions URLs count: other providers' statuses can't be rerun through gh.
 */
export function failedRunIds(checks: readonly CiCheck[]): string[] {
  const ids: string[] = [];
  for (const check of checks) {
    if (check.state !== "failed" || !check.url) continue;
    let url: URL;
    try {
      url = new URL(check.url);
    } catch (error: unknown) {
      if (error instanceof TypeError) continue;
      throw error;
    }
    const id = url.hostname === "github.com" ? ACTIONS_RUN.exec(url.pathname)?.[1] : undefined;
    if (id && !ids.includes(id)) ids.push(id);
    if (ids.length >= PROJECT_CI_MAX_RERUNS) break;
  }
  return ids;
}

/** A failed `gh run rerun` as a generic reason (no raw gh text reaches clients). */
export function rerunFailure(result: GhResult): "gh_unauthenticated" | "error" {
  return /gh auth login|not logged in|authentication/i.test(result.stderr) ? "gh_unauthenticated" : "error";
}
