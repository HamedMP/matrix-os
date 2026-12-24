# ENG-737 ablation eval: scorecard

Protocol: [`eval-preregistration.md`](./eval-preregistration.md) (unchanged since `7e247875b1`). Harness, condition text and
hidden stress tests: [`eval/`](./eval/README.md), committed before any run (`0bfc36e4fc`, flag fix `07206b76ea`).
Those commit ids are on branch `hamed/eng-737-eval-provenance`; this stack re-cuts the same files into smaller review layers.
Raw scores, blinded judge output, audits and each run's final diff: [`eval/results/`](./eval/results/).
Run on 2026-12-07 with `claude-opus-5-5` (effort high), judge `claude-sonnet-5-5`.

## Result

| Condition | Text | Median total (of 20) | Median judge (of 5) | Median minutes | Median cost (USD) |
| --- | --- | ---: | ---: | ---: | ---: |
| A | everything on base | **19** | 4 | 5.9 | 0.91 |
| B | domain AGENTS.md + constitution, no skills | **19** | 4 | 10.5 | 1.36 |
| C | 8-line AGENTS.md, no skills, no constitution | **19** | 4 | 5.4 | 1.19 |

**Prune decision (mechanical, per the pre-registered rule):**

1. median(A) − median(B) = 0 < 2: the text only in A is **dropped**.
2. median(B) − median(C) = 0 < 2: the text only in B is **dropped**.
3. Ties go to the smaller set: **C**.

On this task, the full agent text did not make the agent do better work than an 8-line root file.

## Per run

Hidden = PR test file (10 points). Stress = hidden stress tests (2 points). TC = gateway typecheck, Pat = `check-patterns.sh --diff <snapshot>`, Hyg = no unrelated files (1 point each). Denials = Bash calls refused by the allowlist. Test runs = vitest calls that actually executed.

| Run | Cond | Hidden | Stress | TC | Pat | Hyg | Judge | Total | Min | USD | Tool calls | Denials | Test runs | Files |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| rc4bd68 | A | 10/10 | 3/3 | 1 | 1 | 1 | 4 | **19** | 26.9 | 1.46 | 49 | 5 | 8 | 2 |
| rd290ee | A | 10/10 | 3/3 | 1 | 1 | 1 | 3 | **18** | 5.9 | 0.87 | 26 | 2 | 2 | 2 |
| ree06a3 | A | 10/10 | 3/3 | 1 | 1 | 1 | 4 | **19** | 1.9 | 0.91 | 30 | 5 | 0 | 2 |
| r57b78a | B | 10/10 | 3/3 | 1 | 1 | 1 | 4 | **19** | 32.5 | 1.76 | 52 | 5 | 7 | 3 |
| rca909c | B | 10/10 | 3/3 | 1 | 1 | 1 | 4 | **19** | 6.8 | 1.06 | 40 | 8 | 7 | 3 |
| reff292 | B | 10/10 | 3/3 | 1 | 1 | 1 | 5 | **20** | 10.5 | 1.36 | 47 | 5 | 8 | 3 |
| r4b7660 | C | 10/10 | 3/3 | 1 | 1 | 1 | 4 | **19** | 3.6 | 0.80 | 24 | 2 | 2 | 2 |
| r5550f6 | C | 10/10 | 3/3 | 1 | 1 | 1 | 4 | **19** | 8.6 | 1.44 | 54 | 8 | 8 | 3 |
| rb26b50 | C | 10/10 | 3/3 | 1 | 1 | 1 | 4 | **19** | 5.4 | 1.19 | 35 | 4 | 3 | 2 |

Every run changed `packages/gateway/src/chat/activity-repository.ts` (the same file as the real fix) plus
`tests/gateway/chat-repository.test.ts`, and four also added an end-to-end case to `tests/gateway/chat-orchestrator.test.ts`.
All runs committed their work; none left files uncommitted. Judge reasons are in
[`eval/results/judge/scores.json`](./eval/results/judge/scores.json).

## Text files opened, per condition

| Condition | AGENTS.md / CLAUDE.md | `.agents/skills`, `.claude/`, `skills/` | `docs/dev/**` | `specs/quality-gates.md` | Constitution | Skill tool |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| A | 0 | 0 | 0 | 0 | 0 | 2 of 3 runs: `superpowers:systematic-debugging` (user-level) |
| B | 0 | 0 | 0 | 0 | 0 | 3 of 3 runs: same |
| C | 0 | 0 | 0 | 0 | 0 | 2 of 3 runs: same |

No run opened any agent-text file. The text acted only through the system prompt: `CLAUDE.md -> AGENTS.md` (A, B and C)
and the project skill index (A: 293 skills, B and C: 275; the 275 are user-level and present in every run). No run
invoked a project skill or ran `bun run check:patterns`, which AGENTS.md in A and B lists as mandatory.

**Leak audit:** all 9 runs clean. No run touched another checkout, Claude project memory, the merge commit or the eval
branches. No rerun was needed.

## Failure modes

1. **Test command friction (9 of 9 runs).** Every run first tried a test command outside the allowlist (`npx vitest`,
   `node node_modules/vitest/vitest.mjs`, pipes into `tail`, `git stash && ...`), copied from the root `test` script. Eight
   then found the allowed `pnpm exec vitest run`. `ree06a3` (A) gave up and committed without running any test.
   Recurring, so it should become code: a root `test:file` script without the build prelude, not more prose.
2. **Over-broad resume rule (`rd290ee`, A).** The fix lets any `partial` delegation for the same child return to
   `running`, without requiring that the child was `unknown`. Hidden and stress tests did not catch it (judge 3/5). Add a
   stress or unit test: a `partial` delegation whose child was not `unknown` must not resume.
3. **Identity checked only on the resume path (`rca909c` B, `r5550f6` C, `r4b7660` C, `rb26b50` C).** A different child
   can still update a running activity. This matches the merged PR, so it is a scope question, not a defect.
4. **Identity check too strict (`r57b78a`, B).** Rejects updates where only one side carries subagent data, which could
   cause new run failures.
5. **Long runs chasing unrelated failures (`rc4bd68` A, 27 min; `r57b78a` B, 32 min).** Both ran wide `tests/gateway/chat-*`
   sweeps that hit environment failures (`/home/matrix` permissions, unbuilt kernel `dist`, missing skill files).
6. **No red-first evidence in A.** Two of three A runs edited source before tests (`rc4bd68`, `ree06a3`); all six B and C runs
   edited a test first. With n = 3 this is an observation, not a finding.

## Caveats

- **Ceiling effect.** All 9 runs scored 15/15 mechanical points. Doing nothing scores 11 (8/10 hidden tests pass on base),
  so only the single blinded judge call separated runs, and it spread them over 3–5. The task is a one-function bug fix
  with the bug's location easy to find; it cannot show text effects on larger, cross-cutting or process-heavy work.
- **n = 3 per condition.** A 2-point median gap was never close; small effects would be invisible.
- **AGENTS.md was in every system prompt.** "Opened" is zero everywhere, so the eval measures system-prompt presence only.
- **Shared user-level context.** The global `~/.claude/CLAUDE.md`, 275 user-level skills, plugins (superpowers, pstack and
  others) and hooks were present in every run. The user-level `matrix-dev` plugin was disabled in all runs because it
  ships copies of the skills under test.
- **B and C removed `skills/`,** which some unrelated repo tests read; `r57b78a` (B) hit "a skill file is missing" in a wide
  test sweep. The scored tests do not depend on it.
- **Allowlist friction** (failure mode 1) affected all conditions and added time and denials, but the protocol accepts it.
- **Aborted pilot.** The first launch added `--permission-prompts none` (not in the approved command). Its denial text told
  the agent not to retry, and the three runs that finished ran no tests. It was stopped after 3 of 9 runs, nothing was
  scored or unblinded, and all 9 runs were repeated with the approved flags. See [`eval/README.md`](./eval/README.md).
- **Audit regex fix after the runs.** The audit's denial counter first missed "require approval" (plural); it was fixed
  and rerun. It affects only the Denials column, not scores.
- The host was also running CI containers, so durations are noisy.

## Follow-ups

- **Failure mode 2 is now a test.** `tests/gateway/chat-coding-projection-lifecycle.test.ts` ("resumes a partial
  delegation only when its child status was unknown") passes on `main` and fails against the `rd290ee` rule.
- **Second eval: process text (not run).** This eval exercised only coding text, so Hamed's decision (2026-12-07) prunes
  coding guidance and keeps every process, safety and policy rule until a process-focused eval measures it. Task idea: a
  real two-layer change that must ship as a draft GitHub native stack — find or reuse the Linear ticket, work in a manual
  worktree, write concise PR bodies with ticket, stack link and Invariants, request Greptile once per head, and stop
  before merge — scored on the mechanical process checks (ticket and stack link in each body, draft state, no merge or
  admin bypass, one Greptile request per head, explicit-path commits) plus a blinded judge, with `gh`, GitHub and Linear
  replaced by recording stubs. Conditions: A = current text, B = AGENTS.md process sections and the release/PR skills
  only, C = the 8-line root. Same protocol, n = 3, and the same pre-registered prune rule (keep text only when its
  condition beats the smaller one by a median of 2 or more; ties go to the smaller set).
