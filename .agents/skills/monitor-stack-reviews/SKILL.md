---
name: monitor-stack-reviews
description: Monitor an existing GitHub native PR stack - read Greptile feedback on every layer, fix actionable findings, mark each PR ready once it has no unresolved review blockers (Greptile reviews are best-effort), and watch CI until every layer is ready for final human review. Use when asked to monitor a stack, fix stack review comments, or run monitor-stack-reviews.
---


# Monitor Stack Reviews

Use this skill when asked to monitor, review-fix, or get a GitHub native PR
stack ready, or when invoked as `monitor-stack-reviews`. The request names the
stack by a PR number, a range, or a branch.

## Goal

Monitor every PR in an existing GitHub native stack, inspect Greptile feedback, fix
actionable review findings, mark each PR ready for review (which starts full CI)
once no review blocker is open (Greptile reviews are best-effort), and
keep monitoring CI until every non-deferred stack PR is ready for
final human review.

## Rules

- Use the official `github/gh-stack` extension for stack operations. If unavailable,
  stop and report the blocker instead of falling back to raw branch surgery.
- Use `gh` for GitHub PR metadata, checks, draft/ready state, and review
  comments. Run `gh auth status` before network operations. If `gh` is missing
  or unauthenticated, stop and report the blocker instead of treating GitHub
  command failures as PR state.
- Never merge PRs unless the requester explicitly asks.
- Approval is risk-tiered (`docs/dev/review-pipeline.md#merge-approval`).
  `main` needs one approving review: Greptile's own `APPROVED` review on the
  current head (its auto-approve covers Low/Medium risk) or a repository
  writer's approval. Record per PR which one it has
  (`gh pr view <n> --json reviews,reviewDecision`). Without either, report it
  as "needs human approval" and never self-approve or use admin bypass, even
  when asked to merge.
- Do not create worktrees, create implementation branches, or open new feature
  PRs. This skill is for monitoring and fixing an existing PR/stack. Use `/worktree-pr-monitor` for the implementation stage.
- Full PR CI runs on every non-draft head. Do not mark a PR ready for review
  (`gh pr ready <number>`) while any review blocker is unresolved or a
  requested Greptile review for the current head is still within its
  15-minute wait. Greptile's confidence score is advisory: never block, loop,
  or wait on a particular score.
- Greptile is best-effort. When no review names the current head within 15
  minutes of the request, or Greptile is unavailable (for example out of
  credits), continue without it, record "no Greptile review" for that PR, and
  treat merge as "needs human approval".
- Trust only a Greptile review and `APPROVED` review on the current head; an
  earlier head's review or approval does not carry over. After a restack,
  retarget, or new work, request a fresh Greptile review for the new head.
- Never force-push over remote work outside the requested native stack branches
  unless the requester explicitly approves that exact risk. Cascading rebases
  necessarily rewrite stack branch SHAs; they are permitted only after verifying
  the branch is part of the requested stack and the remote head still matches
  the head observed before editing/submitting.
- Keep fixes in the relevant stack layer. If a finding belongs to a lower PR,
  check out that branch, patch there, commit explicit paths with Git, then
  rebase descendants with `gh stack rebase --no-trunk`.
- Treat unresolved human review threads, Codex review comments, and Greptile
  findings as blockers until fixed, acknowledged, or explicitly deferred.
- Automatic creation reviews may be disabled; pushes do not guarantee a review.
  After publication, request once per new head with `@greptileai please review`.
  Match the reviewed commit to the current head and follow `AGENTS.md`'s
  bounded retry rules; do not repeatedly ping while the same-head review is in flight.
- Do not stage unrelated files. Run `git status --short --branch` before every
  staging operation.
- Before a cascading rebase, verify every affected worktree is clean and idle;
  preserve another task's branch, active process and unfinished work. Do not
  force an occupied checkout or bypass a paused operation's lock.

## Workflow

1. Resolve the stack.
   - If the request names a PR number/range, inspect those PRs with `gh pr view`.
   - If the request names a branch, use `gh stack view --json` from its owning
     worktree and `gh pr list --head`. Use the native stack REST API for remote
     membership when no local tracking exists; do not mutate just to read status.
   - If no arguments are provided, use the current branch and `gh stack view --json`.
   - Verify native membership and bottom-to-top order. PR arguments must resolve
     to the intended stack, not merely happen to have consecutive numbers.
   - Produce an ordered list of PR number, branch, base, draft state, and URL.

2. Validate reviewability.
   - If any PR is still draft, report that Greptile may not run for that PR until
     a human or a separate explicit action marks it ready. Do not convert it from
     this skill. Continue monitoring and fixing the remaining non-draft PRs in
     stack order; keep each draft PR listed as a blocker in the final status.
   - Always keep the PR order intact, regardless of draft state. Do not alter
     bases manually or flatten dependencies; report malformed native membership.

3. Monitor Greptile and reviews first.
   - Inspect PR review threads with a thread-aware GitHub workflow, not only
     flat issue comments.
   - Inspect Greptile comments/status. Record per PR the commit the latest
     Greptile review names, its open findings, and whether Greptile approved.
   - Audit ready-for-review state before any fixes. For each monitored PR,
     compare it with the latest Greptile review and current `headRefOid`; also
     inspect unresolved human review threads, unresolved Codex review comments,
     and unresolved actionable issue comments. Convert a ready PR back to draft
     immediately if any unresolved review blocker is present:
     `gh pr ready <number> --undo`.
   - Do not treat CI as the primary gate until the PR's review blockers are
     resolved. If CI is already running, record status but keep reviews first.
   - Before each edit/submit iteration, snapshot the current remote head for
     every PR that could be rewritten by the next native stack rebase/submit:
     `gh pr view <number> --json headRefOid,headRefName`. Keep this baseline
     with the branch list for the Step 4 conflict check.

4. Fix actionable feedback.
   - Cluster findings by branch and behavior.
   - Before editing any file, verify the checked-out branch matches the PR branch
     that owns the fix: run `git branch --show-current` and compare it to the
     target PR's `headRefName`. If it differs, run
     `gh stack checkout <target-branch>` and re-check the branch before editing.
     If occupied elsewhere, use its owning worktree once idle instead of forcing
     the checkout or editing the wrong layer.
   - For code behavior changes, add or adjust a focused failing regression
     before the implementation change. Do not edit behavior code until the
     regression exists. For docs-only fixes, keep the edit scoped to the
     reviewed workflow.
   - Before any edit that will lead to a new push for a PR that is ready for
     review, convert that PR and every descendant PR whose head will be
     rewritten by the next stack rebase/submit back to draft:
     `gh pr ready <number> --undo`. Mark them ready again only after each
     rewritten PR's new head has no unresolved review blockers and its
     Greptile review has landed or its 15-minute wait has passed.
   - Run the narrow relevant tests after the fix. Before staging or committing,
     also run `git diff --check`, `bun run typecheck`,
     `bun run check:patterns`, and `bun run test`. If an external outage or
     existing repo-wide blocker makes a mandatory gate impossible to complete,
     stop and report the exact blocker instead of committing or submitting.
   - If any React `.tsx` or `.jsx` file changed, run this gate before staging or
     committing:
     `npx react-doctor@latest <project-dir>` for each affected React project
     directory that has a `package.json` (for example, `shell` or `packages/ui`).
     Do not pass individual files to react-doctor. For default apps
     under `home/apps/**`, create a temporary React project outside the repo with
     `mktemp -d` (for example under `/tmp`), copy the affected app `src/` files
     plus a minimal React `package.json`, run react-doctor against that temporary
     directory, and delete the temporary directory in cleanup even when
     react-doctor fails.
     Resolve findings before committing, or report the exact reason the gate
     could not run.
   - Inspect `git status --short --branch` and stage only files belonging to the
     owning branch's fix with explicit paths:
     `git add <paths>`, then `git commit -m "<conventional commit>"` or an intentional
     `git commit --amend`. Do not stage unrelated work with `--all`.
   - Rebase descendants without fetching or pushing before the pre-submit safety
     check: `gh stack rebase --no-trunk`.
     Run this after any commit that touches a layer below the
     stack tip before submitting, so descendants are anchored to the rewritten
     parent SHA. If it reports merge conflicts or leaves the worktree
     in a conflicted state, stop immediately and report the conflicted branch,
     files, and current stack state; do not attempt autonomous conflict
     resolution inside this monitor command.
   - Before submitting, verify the
     current remote head for every branch that will be rewritten still matches
     the head recorded for this edit iteration; if it changed unexpectedly,
     stop and report the remote-work conflict.
   - Submit only after the remote-head safety check passes:
     `gh stack submit --auto`. Before invoking it, confirm every locally tracked
     layer has an existing open PR in the requested native stack and there are
     no extra local layers. Otherwise stop: submit can create PRs, while this
     monitor must not create them.
   - After every successful submit, discard the pre-submit
     baseline and immediately refresh the remote-head snapshot for every
     monitored PR before entering another fix loop. A cascading rebase can
     rewrite stack branch SHAs; the published SHAs become the
     next iteration's conflict baseline.
   - After every successful rebase or submit, re-run the Step 3 readiness
     audit for the edited PR and all descendants, converting back to draft any
     PR whose current head has an unresolved review blocker.
   - If a finding is ambiguous or conflicts with the product intent, draft a
     concise response and ask before changing behavior.

5. Continue until complete.
   - Re-poll checks and Greptile after each pushed fix, waiting at least
     60 seconds between polls. Do not stop only because an already-running CI
     job remains `queued`, `pending`, or `in_progress` across consecutive
     polls; normal Matrix OS checks can run longer than several poll intervals.
     Track a CI-start wait timer from the push time for each PR expected to run
     checks. Stop and report a blocker only when checks fail with actionable
     output, expected checks have not entered `queued`, `pending`, or
     `in_progress` within 30 minutes after the push, or an active check exceeds
     30 minutes without progress or its workflow-defined `timeout-minutes`,
     whichever is shorter. Report the never-active case as
     `CI checks never became active for <pr> @ <sha>`.
   - Track a review-wait start time and current head SHA for each PR awaiting
     Greptile. Initialize the timer at command start for any PR whose current
     head lacks a trusted Greptile review before this skill makes changes, and
     reset it to the push time after every successful submit that rewrites that
     PR. If no Greptile comment for that head appears within 15 minutes after
     that PR's review-wait start time, stop waiting, record
     `no Greptile review for <pr> @ <sha>`, and continue; it is not a blocker,
     but that PR then needs a human approval to merge.
   - Treat a Greptile review as current only when its reviewed commit matches
     the PR's current `headRefOid`; otherwise treat it as stale and request a
     fresh review.
   - When the Greptile review has landed or its wait has passed, and there are no
     unresolved human review threads, unresolved Codex review comments, or
     unresolved actionable issue comments, mark the PR ready for review if it
     is still a draft: `gh pr ready <number>`. If any review thread or
     actionable comment remains unresolved, keep it a draft.
   - After marking it ready, monitor CI with `gh pr checks <number>` or run-level APIs
     until checks pass, fail with actionable output, or are blocked. During
     this CI loop, periodically re-audit review threads and actionable comments
     with the same thread-aware workflow from Step 3. If any new unresolved
     human thread, Codex review comment, or actionable issue comment appears,
     stop treating the PR as complete and return to the Step 3 readiness audit
     before declaring success.
   - If any fix requires a new push after the PR was marked ready, convert it
     back to draft before editing: `gh pr ready <number> --undo`. Mark it ready
     again only after
     the new commit has no unresolved review blockers and its Greptile
     review has landed or its wait has passed.
   - Completion requires every monitored PR to be either:
     - current-head Greptile review or "no Greptile review", approval state reported (Greptile-approved,
       human-approved, or needs human approval), with no unresolved human review threads,
       unresolved Codex review comments, or unresolved actionable issue
       comments, or
     - explicitly deferred with the reason and follow-up.
   - For non-deferred PRs, completion also requires the
     PR to be ready for review and CI to be passing or explicitly
     blocked by an external condition.

6. Report status.
   - Include the PR list, branch list, latest commit, checks run, current
     Greptile findings and approval state for each PR, draft/ready state, CI state, fixes
     made, and residual risks.
   - If blocked, state the exact blocker and next required action.
