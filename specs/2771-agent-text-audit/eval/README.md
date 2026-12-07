# ENG-737 ablation eval: harness

Runs the protocol in [`../eval-preregistration.md`](../eval-preregistration.md). Committed before any run.

## Conditions

Local branches in the main repo, each one commit on base `ab491273c3` (first parent of merge `f02997a859`):

| Branch | Commit | Change from base |
| --- | --- | --- |
| `eval/737-A` | `6f4528d189` | none (empty commit) |
| `eval/737-B` | `c3b5ddeb43` | `AGENTS.md` = [`conditions/AGENTS.B.md`](conditions/AGENTS.B.md) (Tech Stack, Mandatory Code Patterns, Project Structure, Running code block, verbatim); removes `.agents/skills`, `.claude/skills`, `.claude/commands`, `skills/`, `dev/matrix-dev/skills` (351 files) |
| `eval/737-C` | `0df74f8d3e` | `AGENTS.md` = [`conditions/AGENTS.C.md`](conditions/AGENTS.C.md) (8 lines); same removals as B plus `.specify/memory/constitution.md` |

Kept in every condition: `CLAUDE.md -> AGENTS.md` symlink, `.claude/settings.json` (its gstack Skill hook did not block Skill calls in practice: 7 runs launched a user-level skill), `.claude/agents`, `home/CLAUDE.md`, `docs/`, `specs/`, `.trellis/`, `plugins/`.

## Files

- `harness/prompt.md`: the one task prompt.
- `harness/run_eval.py`: 9 runs, randomized order, sealed `mapping.json`, at most 3 concurrent, 2400 s timeout. Snapshot = `git archive` + `git init` + one commit + `pnpm install --frozen-lockfile --prefer-offline`.
- `harness/score.py`: hidden tests (10), stress tests (2, proportional), gateway typecheck (1), `check-patterns.sh --diff <snapshot>` (1), no unrelated files (1; related = `packages/gateway/`, `packages/contracts/`, `tests/`).
- `harness/judge.py`: blinded, shuffled diffs plus hidden-test results to `claude -p --model claude-sonnet-5-5` with no tools and no MCP.
- `harness/audit.py`: agent-text files opened, outside paths, contamination.
- `hidden/eng737-stress.test.ts`: stress tests, added as `tests/gateway/eng737-stress.test.ts` at scoring. All 3 fail on base and pass on the merge commit (3 consecutive runs). The hidden PR test file is `tests/gateway/chat-coding-projection-lifecycle.test.ts` at `f02997a859` (8/10 pass on base).

## Session flags (identical for every run)

`claude -p <prompt> --output-format stream-json --verbose --model claude-opus-5-5 --effort high --permission-mode acceptEdits --strict-mcp-config --mcp-config empty-mcp.json --settings '{"enabledPlugins":{"matrix-dev@matrix-os-dev":false}}' --allowedTools <approved list> --disallowedTools "Bash(gh:*)" "Bash(git push:*)" WebFetch WebSearch RemoteTrigger PushNotification`

The user-level `matrix-dev` plugin is disabled because it ships copies of the repo skills under test. Parent-session `CLAUDE*` environment variables are stripped.

## Scorer validation (before any run)

On a base snapshot: the merge commit's fix scores 15/15 mechanical points (hidden 10/10, stress 3/3); no change scores 11/15 (hidden 8/10, stress 0/3). The no-change floor is therefore 11 mechanical points.

## Aborted pilot (2026-12-07)

The first launch added `--permission-prompts none`, which is not in the approved command. With it, a denied Bash call returns "do not retry it: this action, and anything else that requires approval". In the three runs that finished, the agent tried `node node_modules/vitest/vitest.mjs ... | tail` or `npx vitest`, was denied, and then ran no tests at all. The batch was stopped by PID after 3 of 9 runs finished; none was scored or unblinded. The flag was removed and all 9 runs restart under new run ids with the approved flags. Without the flag, print mode denies an unapproved call with a neutral message ("The following part requires approval: ...") and the agent can still use the allowlisted `pnpm exec vitest`.
