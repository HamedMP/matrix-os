# Agent-facing text inventory (ENG-737, Phase 1)

Evidence base for replacing agent-facing prose with code, types, lints and tests. Generated 2026-12-07 from
`origin/main` at the branch point. Row-level data: [`inventory/`](./inventory/), split by location so each review layer stays small:
`files.csv` (one row per file) and `claims-*.csv` (one row per claim: `root` = AGENTS.md and constitution,
`agents-skills`, `claude-skills`, `runtime-skills`, `generated-copies`). This phase changes no existing docs.

## Method

- **Files**: every agent-facing text file in the buckets below, with byte size.
- **Claims**: `AGENTS.md`, `.specify/memory/constitution.md` and every `SKILL.md` were split mechanically into one row per
  bullet, paragraph, table row, frontmatter description and code block. Each claim got exactly one class:
  RESTATES (an agent can read the code, config or layout instead), ENFORCEABLE (mechanically checkable; `EXISTS:` when an
  enforcer already runs), JUDGMENT (irreducible; a rewrite of one line or less is proposed), STALE (names something that
  is gone or wrong, verified with `ls`/`grep`).
- `AGENTS.md` and the constitution were classified by hand. Skills were classified by six parallel reviewers using one
  shared brief, with STALE and EXISTS claims verified against the repo. Generated copies in `dev/matrix-dev/` inherit the
  class of their canonical `.agents/skills/` claim.
- **Usage**: local transcripts from the last 30 days (since 2026-11-07): 1089 Claude Code session files from matrix-os projects and 160 Codex sessions with a matrix-os working directory. An *open* is a
  `Read` tool call on the path, or a shell segment that starts with `cat`/`sed`/`head`/`tail`/`less`/`nl`/`awk` on it.
  Skill-tool invocations count as opens of that skill's `SKILL.md`. Text that is only in the system prompt is not counted.
  Only counts and paths are recorded.
- **Defect frequency** for enforcer ranking: keyword hits in the last 6,000 inline PR review comments (Greptile and
  humans, 2026-10-28 to 2026-12-07). These are coarse keyword proxies, not a labelled defect set.

## Totals by bucket

| Bucket | Files | Size | Opens (30d) |
| --- | ---: | ---: | ---: |
| 1-root-instructions | 9 | 151 KB | 549 |
| 2-nested-instructions | 5 | 35 KB | 15 |
| 3-docs-dev-referenced | 15 | 317 KB | 421 |
| 4-docs-dev-unreferenced | 42 | 398 KB | 60 |
| 5-docs-agents | 4 | 7 KB | 2 |
| 6-claude-config | 23 | 99 KB | 13 |
| 7-skills-project | 33 | 156 KB | 105 |
| 8-skills-vendored | 27 | 305 KB | 6 |
| 9-skill-references | 87 | 463 KB | 0 |
| 10-skill-code | 111 | 606 KB | 0 |
| 11-skills-matrix-runtime | 63 | 426 KB | 33 |
| 12-plugin-generated-dupes | 13 | 89 KB | 2 |
| 13-speckit-templates | 20 | 49 KB | 11 |
| **Total** | **452** | **3,100 KB** | |

Feature specs are counted separately: 296 `specs/NNN-*` directories, 1140 Markdown files,
11,975 KB of Markdown (40 MB including images and PDFs). Agents opened files in
86 spec directories (1068 opens) in 30 days. A sample of 10 is classified in
[Feature-spec sample](#feature-spec-sample).

## Claims by class

| Group | Claims | RESTATES | ENFORCEABLE | JUDGMENT | STALE |
| --- | ---: | ---: | ---: | ---: | ---: |
| AGENTS.md + constitution | 501 | 143 (23 KB) | 148 (33 KB) | 203 (38 KB) | 7 (1 KB) |
| Project skills (.agents, preview-env) | 923 | 126 (19 KB) | 162 (35 KB) | 542 (87 KB) | 93 (10 KB) |
| Runtime skills (skills/matrix) | 1230 | 153 (38 KB) | 155 (27 KB) | 905 (161 KB) | 17 (2 KB) |
| Vendored skills (speckit, clerk, ai-elements, ce-*, posthog) | 2436 | 360 (29 KB) | 404 (54 KB) | 1489 (174 KB) | 183 (32 KB) |
| Generated copies (dev/matrix-dev) | 420 | 35 (8 KB) | 115 (30 KB) | 270 (46 KB) | 0 (0 KB) |

Deletable across all claims: 429 KB of 848 KB (AGENTS.md + constitution 46 KB, Vendored skills 143 KB, Project skills 65 KB, Generated copies 84 KB, Runtime skills 91 KB).

165 ENFORCEABLE claims (30 KB) already have a running enforcer, so their prose can go now.

## Top deletion candidates

A claim counts as deletable when it is RESTATES or STALE, already enforced (`EXISTS`), a generated copy, or its action is
delete/move. By file:

| File | Deletable | Of claim bytes |
| --- | ---: | ---: |
| `AGENTS.md` | 35 KB | 47% |
| `.claude/skills/ce-code-review/SKILL.md` | 34 KB | 38% |
| `.claude/skills/ce-compound/SKILL.md` | 22 KB | 59% |
| `skills/matrix/emil-design-eng/SKILL.md` | 18 KB | 86% |
| `dev/matrix-dev/skills/release-full-stable/SKILL.md` | 17 KB | 100% |
| `dev/matrix-dev/skills/monitor-stack-reviews/SKILL.md` | 14 KB | 100% |
| `.specify/memory/constitution.md` | 10 KB | 48% |
| `.agents/skills/speckit-checklist/SKILL.md` | 10 KB | 53% |
| `.agents/skills/land/SKILL.md` | 10 KB | 92% |
| `dev/matrix-dev/skills/unblock-tickets/SKILL.md` | 10 KB | 100% |

Largest single claims:

| Claim | Class | Size | Excerpt | Why |
| --- | --- | ---: | --- | --- |
| SK:a/push-030 | RESTATES | 1502 B | 7. Reply with the PR URL from `gh pr view`. | gh pr view --json url (gh --help) |
| SK:m/mac-verification-007 | RESTATES | 1491 B | 5. Finish this agent turn with the change and test summary. When this  | `matrix mac verify --current --recipe` in packages/sync-client/src/cli/commands/mac.ts:14- |
| AG-127 | RESTATES | 1352 B | [code block] bun run test # unit tests | Restates package.json scripts (bun run --list) |
| SK:m/accounting-preparation-006 | RESTATES | 1148 B | In shared Chrome, use `download` with an observed original PDF link, c | shared-browser.ts tool desc has exact download example + 'click alone does not verify'; Sh |
| SK:m/integrations-019 | RESTATES | 1121 B | Visible personal owner-built apps with `listingTrust: "first_party"` r | policy in docs/dev/app-capabilities.md + packages/gateway/src/app-capabilities/policy.ts;  |
| SK:m/accounting-preparation-003 | RESTATES | 1021 B | Use the installed shared tool: `shared_browser` in Matrix Pi/OpenClaw, | packages/contracts/src/shared-browser.ts SHARED_BROWSER_TOOL_DESCRIPTION (status/snapshot/ |
| AG-267 | ENFORCEABLE | 1014 B | - **No PR merge until Greptile reports 5/5** on the current head, or o | EXISTS partially: scripts/review/review-carryover.mjs + review-receipt.yml; merge gate is  |
| SK:m/information-collection-003 | RESTATES | 998 B | When present, use `shared_browser` in Matrix Pi/OpenClaw or `mcp__matr | packages/contracts/src/shared-browser.ts:53 tool description already covers snapshot/obser |

## Top enforcer opportunities

Score = prose bytes the enforcer retires in `AGENTS.md`/constitution × (1 + review-comment hits in 40 days).
Skill-level enforcers are in the CSV (`build enforcer:` actions). Bucket 10 above is code in skill folders, not prose.

| # | Enforcer | Status | Prose retired | Review hits (Greptile/human) | Score |
| ---: | --- | --- | ---: | ---: | ---: |
| 1 | transaction-required lint (multi-write / read-modify-write) | build | 313 B | 97/120 | 68,234 |
| 2 | PR-body ticket/invariants/surface-matrix CI check | build | 4283 B | 9/4 | 59,962 |
| 3 | UI store error-handling test helper | build | 1248 B | 14/5 | 24,960 |
| 4 | WS frame schema-validation lint | build | 701 B | 24/10 | 24,535 |
| 5 | Map/Set cap check (upgrade warning) | upgrade | 232 B | 52/33 | 19,952 |
| 6 | SSRF/redirect fetch lint | build | 621 B | 18/9 | 17,388 |
| 7 | builtin-path routing parity test | build | 1015 B | 9/0 | 10,150 |
| 8 | swallowed catch (existing §1/§9) | exists | 365 B | 15/9 | 9,125 |
| 9 | route-param/query Zod validation lint | build | 565 B | 12/2 | 8,475 |
| 10 | shell z-index arbitrary-value lint | build | 584 B | 4/1 | 3,504 |
| 11 | greptile-status script (decision table) | build | 3340 B | n/a (process rule) | 3,340 |

Caveats: the review-hit regexes are coarse. "transaction" matches any comment about atomicity or races. Use the hits to
rank, not as defect counts. A claim's byte count includes any code block that directly follows it in a skill.

## Duplicates

| Cluster (the CSV `evidence` column names each claim's duplicate as `dup:`; 2,032 claims) | Locations | Size |
| --- | --- | ---: |
| Generated plugin copies | `dev/matrix-dev/skills/*` byte-identical to `.agents/skills/*` (9 skills). With the plugin installed, each skill shows up twice in the skill index (`<name>` and `matrix-dev:<name>`) | 89 KB |
| Speckit commands vs skills | `.claude/commands/speckit.*.md` are older copies of `.agents/skills/speckit-*` | 71 KB |
| Speckit hook-dispatch block | Copied into 18 speckit skills and commands; names a `HookExecutor` that does not exist | ~22 KB |
| ce tracker reference | `.claude/skills/ce-work/references/tracker-defer.md` = `ce-code-review/references/tracker-defer.md` | 13 KB |
| Animation guidance | `skills/matrix/emil-design-eng` vs `animate`, `review-animations`, `css-animations`; disagrees on spring bounce and Framer shorthand | ~18 KB |
| Shared-browser tool usage | 4 runtime skills restate `packages/contracts/src/shared-browser.ts` `SHARED_BROWSER_TOOL_DESCRIPTION` | ~4 KB |
| AGENTS.md vs constitution | Tech stack (AG-021..027 / CO-084..095), SDK (AG-030/036 / CO-049/097), TDD (AG-039/040 / CO-127/137), 7K prompt (AG-046 / CO-148), worktree + PR + Greptile (AG-041/264/267 / CO-139..142), re-read rule (AG-002/017 / CO-143) | ~8 KB |
| AGENTS.md vs skills | Greptile request/carry-over/5-of-5 and stack merge rules (AG-258..278) restated in `worktree-pr-monitor`, `monitor-stack-reviews`, `unblock-tickets`, `land`; Linear rules (AG-010..016) in `worktree-pr-monitor`, `wrap-up`, `unblock-tickets`; release rules (AG-133..149) in `release-*` | ~15 KB |
| AGENTS.md vs docs | UX key rules (AG-205..210) = `specs/ux-guide.md`; spec gates (AG-220) = `specs/quality-gates.md`; mobile (AG-130/132/233) = `docs/dev/mobile-shell.md`; release steps = `docs/dev/releases.md`, `vps-deployment.md` | ~6 KB |

## Stale references (verified)

There are 300 STALE claims outside the generated copies. They are concentrated in `ce-compound` (67), `ce-code-review` (55),
`debug` (53), `linear` (24), `design-system` (16) and `land` (11). The ones that matter most:

- `AGENTS.md`: `docs/adr/` does not exist (AG-329). "Current feature plan: specs/2691-email-app-invitations/plan.md"
  (AG-330) is written by speckit's `update-agent-context.sh` and goes stale per branch. "Games use the shared
  `game-center` icon" (AG-190) is wrong: games ship `v3-*` icons. AG-015 still names `land`.
- Constitution: "Opus 4.6" (CO-086) vs `DEFAULT_KERNEL_MODEL = "claude-opus-5"`. "Container-per-user" (CO-100)
  contradicts the VPS-per-user runtime. The baileys/discord.js/@slack/bolt channel libraries (CO-090) are in no
  `package.json`. The 1M-context beta string (CO-096?) is not used by the kernel.
- Symphony is retired (`tests/deploy/customer-vps/symphony-decommission.test.ts`), but 7 skills it shipped remain:
  `commit`, `debug`, `land`, `launch-app`, `linear`, `pull`, `push`.
- `ce-code-review` dispatches 14 `ce-*-reviewer` agents that do not exist (`.claude/agents/` has only
  `qmd-researcher.md`).
- Contradictions between files: speckit `tasks` calls tests OPTIONAL (constitution IX); speckit's `before_specify` hook
  runs `git checkout -b`, and `ce-work` options A and C branch in place, both against the manual-worktree rule;
  speckit `after_analyze` runs `git add .`; `unblock-tickets` allows an `--admin` merge (AG-268 forbids admin bypass);
  `launch-app` says "Canvas is primary" (AG-163 says Desktop is the default).

## Reviewer findings by skill group

- **ce-* (vendored compound-engineering)**: `ce-code-review` dispatches 14 `ce-*-reviewer` agents that do not exist in this repo or in installed plugins, so its multi-agent pipeline cannot run. It also points at `plugins/compound-engineering/`, `docs/brainstorms/`, `lfg`/`slfg` and missing `ce-*` skills. Headless-mode text (~11.5 KB) has no caller. `ce-work` options A and C (branch on main) contradict the manual-worktree rule (AGENTS.md:493).
- **speckit (vendored)**: one hook-dispatch block is copied into 18 skills (~21.7 KB) and names a `HookExecutor` that does not exist. `.specify/templates/commands/` and `docs/quickstart.md` are missing. Conflicts with AGENTS.md/constitution: `speckit-tasks` calls tests OPTIONAL (constitution IX says TDD is non-negotiable). The required `before_specify` hook runs `git checkout -b`, but AGENTS.md:493 requires a manual worktree. `after_analyze` auto-commit runs `git add .`, but AGENTS.md:410 says commit explicit paths. `.claude/commands/speckit.*.md` are older copies of the same skills.
- **clerk / ai-elements / posthog (vendored)**: the repo already has Clerk set up, so all of `clerk-setup` does not apply. Webhooks run on platform Hono routes with the repo's own signing secrets, not `verifyWebhook`. The shell has no Server Actions and no `app/api`. `@ai-sdk/react` is not installed, and `@clerk/themes` is now `@clerk/ui/themes`. Shell ESLint's `react-hooks/set-state-in-effect` is configured but never runs in CI, and the react-doctor CI job has `continue-on-error`.
- **Project skills**: Symphony is retired (`tests/deploy/customer-vps/symphony-decommission.test.ts` checks that). Its seven inherited skills (`commit`, `debug`, `land`, `launch-app`, `linear`, `pull`, `push`) are mostly STALE: `linear_graphql`, `log/symphony.log`, `elixir/` and `home/apps/symphony` are gone. `land` also says the repo has no required checks, but `CI Results` is required. `launch-app` says Canvas is primary, which contradicts AGENTS.md:287. AGENTS.md:26 still names `land` (AG-015). Possible conflicts: AGENTS.md:252 says tags promote canary, but `release-matrix-stable` says there is no host canary. `unblock-tickets` allows an `--admin` merge, which conflicts with AGENTS.md:497.
- **Runtime skills (R1)**: no stale refs in the skills themselves. Related drift: `home/apps/_template-vite/src/matrix-os.d.ts` declares a `query()` bridge method that does not exist, while `home/apps/_shared/matrix-os.d.ts` has the real types. The template `matrix.json` is missing `scope`, `icon` and `storage`. `tests/kernel/browser-workflow-skills.test.ts` checks the skills for exact phrases, so deleting that prose means updating the test. The best enforcer is a motion/CSS lint added to `skills/matrix/app-builder/scripts/verify-app.mjs`; it covers about 20 claims across 6 animation and design skills.
- **Runtime skills (R2)**: `emil-design-eng` is about 86% duplicate (18.3 of 21.3 KB) of `animate`, `review-animations` and `css-animations`, and in two places disagrees with them (spring bounce, Framer Motion shorthand). STALE in `design-system`: the `--sand-*` tokens, the Iconify prefix table (no runtime, and CSP blocks it) and the `--primary-fg`/`--fg`/`--accent` names (apps get `--matrix-*`). In `debug-app`, the manifest `entry` field is gone. The repo pins shadcn 3.8.5 but the skill targets 4.21 (`docs`, `add --diff`, `init --preset`). Today `build-host-bundle.sh` only checks that a Clerk key is set; it does not reject the example key (AG-202).

## Usage evidence (30 days)

Most-opened files:

| File | Opens |
| --- | ---: |
| `AGENTS.md` | 263 |
| `.specify/memory/constitution.md` | 229 |
| `docs/dev/testing-effectiveness.md` | 118 |
| `docs/dev/review-pipeline.md` | 87 |
| `docs/dev/stacked-prs.md` | 66 |
| `docs/dev/preview-environments.md` | 66 |
| `specs/quality-gates.md` | 36 |
| `.claude/skills/preview-env/SKILL.md` | 29 |
| `.agents/skills/worktree-pr-monitor/SKILL.md` | 22 |
| `docs/dev/app-capabilities.md` | 19 |

Skill-tool invocations of repo skills/commands (Claude Code only; user-level and plugin skills omitted): `preview-env` 26, `worktree-pr-monitor` 14, `monitor-stack-reviews` 11, `wrap-up` 7, `release-platform` 3, `unblock-tickets` 2, `product-demo-video` 2, `daily-update` 2, `reply` 1, `ship` 1, `matrix-handoff` 1, `review-spec` 1, `speckit.tasks` 1, `staging-platform-vps` 1.

**Never opened:** 237 text files (1,461 KB), excluding code and generated copies.
By bucket: 1-root-instructions 2, 2-nested-instructions 2, 3-docs-dev-referenced 1, 4-docs-dev-unreferenced 28, 5-docs-agents 2, 6-claude-config 19, 7-skills-project 8, 8-skills-vendored 23, 9-skill-references 87, 11-skills-matrix-runtime 51, 13-speckit-templates 14.

Largest never-opened files:

- `.claude/skills/ce-compound/SKILL.md` (38 KB, 8-skills-vendored)
- `docs/dev/chat-run-limits.md` (30 KB, 4-docs-dev-unreferenced)
- `.claude/skills/ce-work/SKILL.md` (29 KB, 8-skills-vendored)
- `.claude/skills/ce-code-review/references/subagent-template.md` (24 KB, 9-skill-references)
- `skills/matrix/emil-design-eng/SKILL.md` (23 KB, 11-skills-matrix-runtime)
- `skills/matrix/apple-design/SKILL.md` (22 KB, 11-skills-matrix-runtime)
- `.claude/skills/posthog-integration-nextjs-app-router/references/next-js.md` (21 KB, 9-skill-references)
- `.claude/skills/ce-code-review/references/walkthrough.md` (21 KB, 9-skill-references)
- `skills/matrix/review-animations/STANDARDS.md` (20 KB, 11-skills-matrix-runtime)
- `.agents/skills/ai-elements/references/prompt-input.md` (20 KB, 9-skill-references)

Notes on usage: transcripts come only from this machine (Hamed's Claude Code and Codex sessions). `skills/matrix/*`
runtime skills run on end-user VPS agents, so "never opened" here says nothing about their use. Recently added skills
(`release-full-stable`, `verify-funded-ai-ledger`) have had little time to be used. `AGENTS.md` is in every
Claude Code system prompt, yet it was still opened explicitly 263 times (187 of them by Codex). The constitution, which
every session is told to re-read, was opened 229 times.

Never-opened files in the instruction buckets: `CONTEXT.md`, `specs/ux-guide.md`, `packages/platform/src/speech/DOMAIN.md`,
`packages/proxy/DOMAIN.md`, `docs/dev/docker-development.md`, `docs/agents/backlog.md`, `docs/agents/customer-support.md`,
and the project skills `commit`, `debug`, `land`, `pull`, `push`, `orchestrate-problem-prs`, `release-full-stable` and
`verify-funded-ai-ledger`. No `ce-*` skill except `ce-code-review` (3 opens) was opened. None of the 87 skill reference
files was opened.

## Feature-spec sample

Ten specs, picked across the numbering range plus the most-opened ones. A spec is read only when an agent works on that
feature, so its cost is the cost of reading it, not system-prompt space. "Missing refs" counts backticked repo paths
(`packages/`, `shell/`, `home/`, `scripts/`, `tests/`, `distro/`, `desktop/`, `apps/`) that no longer exist.

| Spec | Markdown | Last change | Missing refs | Class | Action |
| --- | ---: | --- | --- | --- | --- |
| `001-planning` | 43 KB | 2026-02-11 | 0/0 | STALE?: Feb 2026 six-day build plan; its Builder/Healer/Composer engine names are not in `packages/*/src` | Archive |
| `031-desktop-customization` | 10 KB | 2026-02-16 | 5/25 | STALE (partly) | Archive or mark as history |
| `063-react-app-runtime` | 186 KB | 2026-09-30 | 10/75 | JUDGMENT; Status is still "Draft" and 10 paths are gone | Mark Implemented or archive; it is the largest spec |
| `099-onboarding-journey` | 13 KB | 2026-10-21 | 2/8 | JUDGMENT | Keep; fix 2 refs |
| `119-hosted-pricing-regions` | 7 KB | 2026-09-04 | 0/0 | RESTATES (Status: Implemented) | Archive; the code is now the truth |
| `370-codex-send-latency` | 10 KB | 2026-11-24 | 0/0 | JUDGMENT | Keep |
| `540-slack-company-brain` | 47 KB | 2026-10-24 | 0/0 | JUDGMENT (status: active) | Keep |
| `653-desktop-keyboard-shortcuts` | 67 KB | 2026-11-23 | 3/49 | JUDGMENT (opened 29 times) | Keep; fix 3 refs |
| `2694-read-only-app-sharing` | 9 KB | 2026-11-27 | 0/2 | RESTATES (implemented in the ENG-579 stack) | Archive after merge |
| `2710-office-mail-suite` | 20 KB | 2026-11-30 | 2/19 | JUDGMENT (opened 232 times) | Keep; fix 2 refs |

Findings that apply to every spec:

- **Spec numbers collide.** 48 of the 297 `specs/NNN-*` numbers are used by more than one directory. For example,
  `2691` is used by `email-app-invitations`, `matrix-core-mcp` and `project-agent-context`. An enforcer could be a
  docs-contract test that requires unique numbers for new spec directories.
- **No status field is enforced.** Only some specs record `Status:`. A required frontmatter `status:` (draft, active,
  implemented, archived) would let agents and tools skip implemented specs.
- The most-opened spec directory, `2732-app-os-api` (268 opens), is not on `main`; it lives only on a feature branch.

## What this suggests for Phase 2

1. **Delete without replacement** (about 160 KB): the generated `dev/matrix-dev` copies from the skill index, the
   `.claude/commands/speckit.*` copies, the Symphony skills, the unused `ce-*` skills, the constitution's changelog and
   amendment log, and AGENTS.md text that restates package.json scripts, directory layout, skill descriptions,
   `ux-guide.md` and `quality-gates.md`.
2. **Point at enforcers that already run** (165 claims): `check-patterns.sh` §1/§2/§5/§8, the `large-file` and
   `pr-size` rules, `pr-title.yml`, the CI react-doctor and shell-production-build jobs,
   `tests/kernel/prompt.test.ts`, the default-icon tests and the GitHub rulesets.
3. **Build first**: a PR-body check (ticket, invariants, surface matrix, evidence) with a `.github/pull_request_template.md`;
   a `greptile-status`/`pr-readiness` script that replaces the decision table; a transaction lint; a WS-frame
   validation lint; an upgrade of the Map/Set and bodyLimit warnings; a builtin-path parity test; PreToolUse hooks for
   stack merges and `isolation: "worktree"`; a motion/CSS lint in `verify-app.mjs` for the runtime design skills; and a
   unique-spec-number test.
4. **Measure next**: run A/B agent tasks with the trimmed AGENTS.md against the current one, and record which JUDGMENT
   lines change agent behavior.
