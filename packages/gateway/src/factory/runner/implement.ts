/**
 * After an implement agent ran `matrix-factory done` (spec 2730 "Runner" 5):
 * require new commits (`no_changes`), refuse workflow-file changes
 * (`workflow_change_needs_human`), push with a lease, and on the run's first
 * implement open the PR with the factory's `pr.title` (validated as a
 * Conventional Commit) and `pr.body`. Over `pr.limits` the runner asks the
 * thread instead of opening; the coordinator's next implement dispatch with
 * `prior.prLimitsApproved: true` opens it.
 */
import {
  FactoryError, isConventionalCommitTitle, renderFactoryPrTemplate,
  type CommitsResult, type FactoryErrorCode, type FactoryPrPlaceholder, type FactoryRelayMessageOf, type StageEventBody,
} from "@matrix-os/contracts/factory";
import type { FactoryGit } from "./git.js";
import type { FactoryGithubApi, FactoryGithubTokens } from "./github-api.js";

type Dispatch = FactoryRelayMessageOf<"stage.dispatch">;

export type ImplementOutcome =
  | { ok: true; result: Record<string, unknown>; events: StageEventBody[] }
  | { ok: false; code: FactoryErrorCode; events: StageEventBody[] };

function firstLine(text: string, max: number): string {
  const line = (text.split(/\r?\n/).find((part) => part.trim()) ?? "").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** Fill the title template; an empty `({scope})` is dropped so a scope-less title stays valid. */
export function renderPrTitle(template: string, values: Partial<Record<FactoryPrPlaceholder, string>>): string {
  const oneLine = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, (value ?? "").replace(/[\r\n]+/g, " ")]));
  return renderFactoryPrTemplate(template, oneLine).replace(/\(\)/g, "").replace(/\s+/g, " ").trim();
}

function placeholders(message: Dispatch, result: CommitsResult): Partial<Record<FactoryPrPlaceholder, string>> {
  return {
    type: result.type ?? "feat",
    scope: result.scope ?? "",
    summary: firstLine(result.summary, 100),
    card_key: message.card.key ?? "",
    card_title: message.card.title,
    linear_id: message.card.linearIdentifier ?? "",
    linear_url: message.card.linearUrl ?? "",
    run_url: message.options.runUrl ?? "",
    run_id: message.runId,
  };
}

function priorApproved(prior: unknown): boolean {
  return Boolean(prior && typeof prior === "object" && (prior as { prLimitsApproved?: unknown }).prLimitsApproved === true);
}

export async function finishImplement(input: {
  message: Dispatch;
  result: CommitsResult;
  worktree: { path: string; branch: string; startSha: string; remoteSha: string | null };
  git: FactoryGit;
  github: FactoryGithubApi;
  tokens: FactoryGithubTokens;
}): Promise<ImplementOutcome> {
  const { message, result, worktree, git } = input;
  const events: StageEventBody[] = [];
  // An approved over-limit PR opens from the branch already pushed; any other implement must add commits.
  const openingApproved = priorApproved(message.prior) && message.prNumber === null && message.branch !== null;
  const added = await git.commitsSince(worktree.path, worktree.startSha);
  const stats = await git.diffStats(worktree.path, message.baseRef);
  if (added === 0 && (!openingApproved || stats.files === 0)) return { ok: false, code: "no_changes", events };
  if (stats.touchesWorkflows) return { ok: false, code: "workflow_change_needs_human", events };

  const push = await input.tokens.get(message.repo, "push");
  await git.push({ path: worktree.path, branch: worktree.branch, expectedRemoteSha: worktree.remoteSha, token: push.token });
  const headSha = await git.headSha(worktree.path);
  const base = { ...result, branch: worktree.branch, headSha, diff: { files: stats.files, additions: stats.additions, deletions: stats.deletions } };

  if (message.prNumber !== null) return { ok: true, result: { ...base, pr: { number: message.prNumber, opened: false } }, events };

  const pr = message.options.pr;
  if (!pr) throw new FactoryError("invalid_request", 400);
  const existing = await input.github.findOpenPull(message.repo, worktree.branch, push.token);
  if (existing) {
    events.push({ kind: "pr_opened", prNumber: existing.number, prUrl: existing.url, branch: worktree.branch, headSha });
    return { ok: true, result: { ...base, pr: { number: existing.number, opened: false } }, events };
  }

  const limits = pr.limits;
  const over = limits && ((limits.maxFiles !== undefined && stats.files > limits.maxFiles)
    || (limits.maxAdditions !== undefined && stats.additions > limits.maxAdditions));
  if (over && !priorApproved(message.prior)) {
    events.push({
      kind: "ask",
      questionKind: "approve",
      prompt: `This change is ${stats.files} files and ${stats.additions} added lines, over the factory's PR limits`
        + ` (${limits?.maxFiles ?? "-"} files, ${limits?.maxAdditions ?? "-"} lines). Approve to open the PR anyway, or ask for a smaller change.`,
      options: ["Approve", "Make it smaller"],
    });
    return { ok: true, result: { ...base, pr: null, prBlocked: "pr_limits_exceeded" }, events };
  }

  const values = placeholders(message, result);
  const title = renderPrTitle(pr.title, values);
  if (!isConventionalCommitTitle(title)) return { ok: false, code: "invalid_pr_title", events };
  const body = pr.body ? renderFactoryPrTemplate(pr.body, values).slice(0, 60_000) : values.summary ?? "";
  const opened = await input.github.openPull(message.repo, { title, body, head: worktree.branch, base: message.baseRef }, push.token);
  events.push({ kind: "pr_opened", prNumber: opened.number, prUrl: opened.url, branch: worktree.branch, headSha });
  return { ok: true, result: { ...base, pr: { number: opened.number, opened: true } }, events };
}
