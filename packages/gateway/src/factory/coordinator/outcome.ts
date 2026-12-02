/**
 * Run outcome after a merge (spec 2730 "Stage engine" 6): commits after the PR
 * opened by the factory app only → `merged_clean`; any other author →
 * `merged_rework`. A commit with no author login counts as someone else.
 */
import type { RunOutcome } from "@matrix-os/contracts/factory";
import type { FactoryPullRequestCommit } from "./types.js";

export function classifyMergedOutcome(
  commits: readonly FactoryPullRequestCommit[],
  prOpenedAt: Date | null,
  appLogins: readonly string[],
): Extract<RunOutcome, "merged_clean" | "merged_rework"> {
  const apps = new Set(appLogins.map((login) => login.toLowerCase()));
  const since = prOpenedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  const later = commits.filter((commit) => {
    const at = Date.parse(commit.committedAt);
    return Number.isNaN(at) || at >= since;
  });
  return later.every((commit) => commit.authorLogin !== null && apps.has(commit.authorLogin.toLowerCase())) ? "merged_clean" : "merged_rework";
}
