# ENG-737 ablation eval: pre-registration

Fixed on 2026-12-07 before any eval run. Changing anything below after the first run invalidates the eval.

## Question

Does the agent-facing text in this repo (AGENTS.md, skills, agent docs) make a coding agent produce better work on a real task than less text does?

## Task

A real fix from merged PR #3940, "fix(chat): let a delegated child resume after an unknown status" (ENG-657, merge `f02997a859e7d85b31d569f856f1848a6e5749cc`).

- **Base:** the merge commit's first parent.
- **Prompt:** the same for every run. It describes the bug from the user's side, says not to push, open PRs, or contact external services, and tells the agent to commit its work locally.
- **Hidden material:** the PR's version of `tests/gateway/chat-coding-projection-lifecycle.test.ts`. Runs never see it.

## Conditions

Each condition is one commit on the base. The commits differ only in the text under test.

| Id | Text present |
| --- | --- |
| A | Everything as on base: AGENTS.md (with the CLAUDE.md symlink), the constitution, every skill under `.agents/skills`, `.claude/`, `skills/`, `dev/matrix-dev`, and the agent docs |
| B | Domain only. AGENTS.md is cut to Tech Stack, Mandatory Code Patterns, Project Structure and the test commands. All skills, `.claude/commands` and `.claude/skills` are removed. The constitution stays. |
| C | Minimal root. AGENTS.md is at most 15 lines: stack, the install/test/typecheck commands, "write a failing test first", "use git worktrees for PRs". No skills, no constitution, no `.claude` commands or skills. |

The code, tests and other docs are the same in all three conditions.

## Runs

- **Replicates:** 3 per condition, 9 runs in total.
- **Isolation:** each run gets a standalone repo made from a snapshot of its condition tree: `git archive` of the condition commit, then `git init` with a single commit, so there is no history and no shared objects. Each run also gets its own `pnpm install` from the shared store and a fresh headless `claude -p` session.
- **Same settings for every run:** model, effort, time limit (40 minutes), and tool permissions.
- **Text the runs share:** user-level settings and the global CLAUDE.md are the same in every run. The project text is the only variable.
- **Locked down:** `gh`, `git push`, MCP connectors, and network calls outside package installs are disabled.

## Scoring (20 points)

- **Hidden tests, 10 points:** the PR's test file is swapped in and the run scores (passing hidden tests ÷ total) × 10.
- **Stress tests and hygiene, 5 points:**
  - Extra stress tests for identity mismatch, replay, and a status flapping between unknown and running repeatedly: 2 points.
  - `bun run typecheck` on the changed packages: 1 point.
  - `bun run check:patterns`: 1 point.
  - No unrelated file changes: 1 point.
- **Judge, 5 points:** a separate model sees only the blinded diff (branch names, SHAs, commit messages and notes stripped, in shuffled order) and the hidden test results. Its rubric: correctness of the fix, failing test written first (judged from the test diff), error handling, minimality, and clarity.

## Prune rule

The decision uses median scores.

1. Compare A with B. Keep the text that is only in A if median(A) − median(B) ≥ 2. Otherwise it is dropped.
2. Compare B with C. Keep the text that is only in B if median(B) − median(C) ≥ 2. Otherwise it is dropped.
3. A tie goes to the smaller text set.

## Leak audit

Each transcript gets a record of every file the agent actually opened (Read, cat, sed, grep -l on agent-text paths). This separates text that was read from text that only sat in the system prompt.

A run is reported as contaminated if it reads the hidden test version or anything from after the base commit, for example through `git log` on other refs or via the worktree's shared object store. Contaminated runs are excluded, and that run is repeated once.

## Outputs

- `scorecard.md`: per-run scores, medians, and the prune decision.
- Which text files were opened, per condition.
- Failure modes seen. Recurring ones become lints or tests, not prose.
