# Review Pipeline

How code gets reviewed in Matrix OS. Derived from the PR #30 post-mortem (154 inline comments, ~12 root-cause classes).

## The Problem This Solves

PR #30 received 167 review submissions that found overlapping subsets of the same ~12 root-cause classes. More reviews didn't help — structured passes do.

The fix is not "review harder." It's: **review a frozen, smaller PR with three explicit passes: mechanical gates, trust-boundary sweep, and atomicity/failure-mode review.**

## Pipeline Stages

```
PR opens
  |
  +-- CI Gate 1: typecheck + pattern scan    --> catches build errors, CLAUDE.md violations
  |
  +-- CI Gate 2: unit tests + e2e            --> catches correctness regressions
  |
  +-- Structured Review (manual/agent-led)    --> catches trust-boundary + atomicity issues
  |
  +-- Security Review (manual/agent-led)      --> catches auth/traversal/container issues
  |
  +-- Human Review (if needed)                --> architecture, design, product decisions
```

### What Each Stage Catches

| Stage | Category | Example from PR #30 |
|-------|----------|---------------------|
| **typecheck** | Missing imports, type mismatches, missing fields | Missing `stat` import, `R2ClientConfig` wrong fields, presign `size` field. *Note: runs as warning (`continue-on-error`) until baseline type errors are fixed.* |
| **pattern scan** | CLAUDE.md mechanical violations | Bare catch blocks, fetch without signal, writeFileSync, unbounded Maps |
| **unit tests** | Correctness regressions | Deleted files resurrected, schema inconsistencies |
| **structured review pass 1** | Remaining mechanical issues the scanner can't catch | Non-atomic file writes, bodyLimit gaps, shutdown cleanup |
| **structured review pass 2** | Trust-boundary violations | Path traversal, unvalidated headers, error leaking, share authz gaps |
| **structured review pass 3** | Atomicity and failure modes | Advisory lock bugs, DB/R2 split-brain, partial failure orphans |
| **security review** | Auth boundaries, container isolation | Internal routes without auth, secret forwarding, timing leaks |

## Running Locally

Before opening a PR:

```bash
# Gate 1: mechanical checks
bun run typecheck                     # tsc --noEmit for all packages
bun run check:patterns:diff           # CLAUDE.md pattern scanner (changed files only)

# Gate 2: tests
bun run test                          # unit tests
bun run test:e2e                      # e2e tests

# Full scan (useful for baseline audits, noisy on large codebases)
bun run check:patterns                # all files in packages/ and shell/
```

## Required GitHub Checks

Branch protection should require the `CI Results` job from
`.github/workflows/ci.yml`. `CI Results` is the stable aggregate gate for the
internal CI shards: typecheck, pattern scan, sync-client package checks, unit
test shards, and e2e tests. Requiring the aggregate keeps branch protection
stable when shards are split, renamed, or skipped for docs-only PRs.

Do not require each internal shard directly unless branch protection is updated
at the same time. The shard jobs remain visible for logs and artifacts; the
aggregate job is the merge gate.

Workflow ownership and optional checks are documented in
`.github/workflows/README.md`.

## PR Size Guidelines

| Additions | Files | Recommendation |
|-----------|-------|----------------|
| < 1000 | < 20 | Single PR, standard review |
| 1000-3000 | 20-50 | Single PR, request structured review |
| > 3000 | > 50 | **Split the PR** |

Suggested split boundaries for Matrix OS:
- **gateway** routes + middleware (one PR)
- **platform** auth + orchestrator (one PR)
- **sync-client** daemon + CLI (one PR)
- **shell** frontend changes (one PR)
- **docs + deploy** configuration (one PR)

For features that need multiple dependent PRs, always use GitHub native stacks instead of one oversized branch. Use the official `gh stack` extension through publication and atomic stack merge. Follow `docs/dev/stacked-prs.md` for setup, commands and review gates; shared merge safeguards live in `AGENTS.md`. A stack can share one requester-assigned Linear ticket, linked with its native GitHub stack in every PR.

Each stack layer follows the same size limits, gates, PR title rules, and backend Invariants requirement. Layers may share one verified Linear ticket; each PR description links that ticket and names/links its stack and chosen tool. Do not create a separate ticket solely for another layer.

## PR Body: Mandatory Invariants Section

Every PR touching backend code must include an invariants section:

```markdown
## Invariants

### Source of truth
- [What is the canonical data store for each entity?]
- [If two stores exist, what reconciles divergence?]

### Lock/transaction scope
- [What operations are inside the critical section?]
- [Are network calls (R2, external APIs) inside or outside the lock?]

### Acceptable orphan states
- [If step N fails after step N-1 succeeds, what is the resulting state?]
- [Is there cleanup/GC for orphaned objects?]

### Auth source of truth
- [Which auth mechanism is primary? (JWT, bearer, HMAC)]
- [What is the fallback behavior on auth failure?]

### Deferred scope
- [What is explicitly NOT in scope? (e.g., "share authz not wired yet")]
```

## Branch Freeze Rule

No deep review until the author either:
1. Declares a **review commit range** that won't move (e.g., "review `abc123..def456`"), or
2. Marks the PR as **ready for review** and stops pushing.

Reviewing a moving target guarantees second-order regressions — the PR #30 post-mortem showed later fix-wave commits introducing new issues that weren't in the original diff.

## The Review Passes

### Pass 1: Mechanical CLAUDE.md Sweep

Run these `rg` commands on changed files. Each maps to a mandatory pattern:

```bash
# Error handling: bare/empty catch
rg -n 'catch\s*\{' packages --glob '*.ts' --glob '!*.test.ts'
rg -n '\.catch\(\s*\(\s*\)\s*=>' packages --glob '*.ts' --glob '!*.test.ts'

# External calls: fetch without timeout
rg -n 'fetch\(' packages shell --glob '*.ts' --glob '!*.test.ts'

# Input validation: body consumption (verify bodyLimit present)
rg -n 'c\.req\.(json|text|blob|arrayBuffer)\(' packages --glob '*.ts'

# Resource management: unbounded structures
rg -n 'new Map|new Set|buffer +=' packages --glob '*.ts' --glob '!*.test.ts'

# Trust boundaries: path operations + external identifiers
rg -n 'join\(|resolve\(|realpath\(|rename\(|unlink\(' packages --glob '*.ts' --glob '!*.test.ts'
rg -n 'X-Forwarded-For|X-Peer-Id|peerId' packages --glob '*.ts' -i
```

The CI pattern scanner (`scripts/review/check-patterns.sh`) automates these. Reviewers only need to verify the scanner's warnings manually.

### Pass 2: Trust-Boundary Sweep

For each changed file, classify it and apply the matching checklist:

**Route handler files** (`routes.ts`, `server.ts`, `auth-routes.ts`):
- [ ] Every path/query/header param validated before use
- [ ] Error responses don't leak internals (no `err.message`, no Zod `.issues`)
- [ ] Auth middleware applied — check mounting order in parent
- [ ] bodyLimit on every mutating endpoint
- [ ] Rate limiter keyed on trusted IP source

**Filesystem files** (`home-mirror.ts`, `settings.ts`, file ops):
- [ ] All paths through `resolveWithinPrefix` or equivalent
- [ ] Symlink checks (`lstat` + `isSymbolicLink()`) before write/delete
- [ ] No `path.join()` on unvalidated external input
- [ ] Atomic writes (temp file + rename) for all non-test code
- [ ] File size checks before buffering into memory

**Database files** (`db-impl.ts`, `sharing.ts`, `device-flow.ts`):
- [ ] 2+ related writes in a transaction
- [ ] No TOCTOU (read → check → write without lock)
- [ ] `ON CONFLICT` for idempotent upserts
- [ ] Advisory lock scope matches the operations it protects

**WebSocket/IPC files** (`ws-events.ts`, `ws-client.ts`, `ipc-server.ts`):
- [ ] Incoming messages validated with Zod (not bare `as` cast)
- [ ] Buffer/message size caps
- [ ] Peer cleanup on disconnect (removePeer in onClose)
- [ ] Connection/handshake timeouts

### Pass 3: Atomicity and Failure-Mode Review

For each subsystem the PR touches, answer these questions:

1. **Source of truth**: What is it? If there are two stores (e.g., DB version counter + R2 manifest JSON), what reconciles them? What if they diverge?

2. **Lock scope**: What's inside the lock/transaction? Are network calls (R2 putObject, external APIs) holding the lock? Could they be moved outside? (Content-addressed uploads can always happen outside the lock.)

3. **Partial failure**: If step N succeeds and step N+1 fails, what state does the system end up in? Is there orphaned data? Is there compensation/cleanup/GC?

4. **Shutdown/restart**: Are watchers, intervals, WebSocket connections, and serial queues cleaned up? Does hot-reload stack up duplicate watchers?

5. **Deferred scope**: If auth, validation, or cleanup is "not in scope yet," is that explicitly stated? Dead authz code (defined but never called) is a trap for future developers.

### Pass 4: Runtime Contract Review (platform/container PRs only)

Many PR #30 misses were not code-local — they were wiring issues visible only when tracing the platform-to-container-to-gateway flow at runtime. For any PR touching `packages/platform/`, `docker-compose*.yml`, or orchestrator code:

1. **Env propagation**: Which env vars does the platform inject into user containers? Are any secrets (PLATFORM_SECRET, DATABASE_URL, S3 credentials) leaking? Trace `buildEnv()` in `orchestrator.ts`.

2. **Internal route auth**: Are internal routes (platform ↔ container) authenticated? Check HMAC/bearer middleware mounting order. Port exposure in docker-compose.

3. **Service contract**: Does the gateway expect headers/env vars the platform actually provides? (e.g., `x-platform-user-id` set but never read, `MATRIX_USER_ID` injected vs header-based identity).

4. **Presigned URL split-horizon**: If presigned URLs are generated, do they use the correct endpoint for the consumer? (Internal services use `minio:9000`, external clients use `localhost:9100` or the public URL.)

5. **Startup/shutdown ordering**: Does the compose dependency graph match the actual readiness requirements? Health checks present and meaningful?

This pass cannot be done from code alone — it requires mentally (or actually) running the flow end-to-end.

### Pass 5: Launch Readiness Review (paid-beta gates only)

PRs touching onboarding launch readiness, operator reports, or paid entitlement behavior must answer these before review:

1. **Launch gate source of truth**: Which gates come from platform DB state, which gates come from explicit QA evidence, and which gates are intentionally still manual?

2. **Unsafe-by-default behavior**: Does the operator report stay `blocked` when evidence is missing, stale, or unreachable?

3. **Hermes continuity**: Do Claude or Codex credentials add capability without disabling Hermes as the Matrix system agent?

4. **Entitlement data safety**: Does missing, expired, disabled, or changed entitlement block paid-only access without deleting owner files, owner Postgres data, backups, or export paths?

5. **Visual QA evidence**: Are desktop, mobile, reduced-motion, missing-media, no-Claude Hermes, connected Claude/Codex, admin/control, coding, and assistant-integration paths recorded?

6. **Operator remediations**: Does every failing release-critical gate name a safe remediation owner and next action without exposing provider, database, filesystem, or secret details?

## Adversarial Test Requirements

PRs touching these areas must include adversarial tests, not just happy-path:

| Area | Required tests |
|------|---------------|
| Auth/device flow | Concurrent approval/poll |
| File sync | Path traversal attempts (`../`), symlink targets |
| WebSocket handlers | Malformed payloads, oversized messages |
| File operations | Crash-safe temp files (verify temp cleanup) |
| Container env | Verify secrets not forwarded to user containers |
| Shutdown | Cleanup verification (no leaked watchers/connections) |

## Greptile Review Carry-Over

Greptile's score is not a merge gate (see **Merge Approval** below). This
optional tool tells whether a `5/5` review on an earlier head still covers the
current one, which saves a paid re-review when you only want to know that
Greptile's earlier read still applies. Updating a PR with its base under the
strict up-to-date ruleset, restacking a stack after a parent changes, or
retargeting a child to `main` after its parent lands all produce a new head
without changing what the PR itself adds or removes. Re-reviewing those heads
costs a paid review each and finds nothing new, which adds up quickly on long
stacks.

```bash
node scripts/review/review-carryover.mjs check <pr>
# 0: the review covers the head   1: request a fresh review   3: could not decide (gh, git, or tool error); fix and rerun
```

How it decides:

1. `.github/workflows/review-receipt.yml` runs on Greptile summary comments.
   It records only when the edit introduces a review (the footer's
   `Reviews (N)` count rises or the reviewed commit changes, compared with the
   event's previous body), the reviewed commit is still the PR head, and the
   PR base was not retargeted or force-pushed in the last 30 minutes, so the
   recorded base is the one Greptile reviewed against. Receipts live in a
   single `github-actions[bot]` PR comment (newest 30) and carry the review
   count they belong to; a receipt only counts for that exact review, so an
   unrecorded later review never inherits an older base. The base
   must be captured at review time: a restack force-pushes the parent, so the
   old fork point is no longer on any branch afterwards.
2. `check` reads Greptile's score heading and `Last reviewed commit` footer
   (anything ambiguous fails closed) and stops early unless the score is `5/5`.
   With a receipt for the latest review, it requires both:
   - the head tree is exactly `git merge-tree --merge-base=<recorded base>
     <head's base> <reviewed>`, the clean replay of the reviewed change onto
     the head's current base; and
   - the PR's own diff with three context lines (line numbers and blob ids
     stripped) is unchanged.

   Without a receipt, a review that names the head passes as it always has,
   and an older reviewed commit needs a fresh review.

Restacks, retargets after a parent lands, base merges, and message-only
amends pass. New PR work, conflict resolutions, an identical edit moved
elsewhere (even between repeated blocks), base edits within three lines of a
PR change, and a retarget that pulls parent commits into an unchanged head
fail. The context check exists because git merges a base edit one line away
from a PR change cleanly, such as a removed guard above an inserted call.
Merge and diff run with an empty attribute source, so a PR's `.gitattributes`
cannot change the outcome. The live base is fetched into a ref unique to each run
(refs are shared across worktrees and concurrent checks), resolved, and
deleted. A fetched live base always wins over GitHub's reported base SHA,
which can lag a reset parent; the reported SHA is used only when the base
branch cannot be fetched, never an older or another run's tip.

Limits:

- A child layer's review covers its own diff, not the parent it sits on. The
  parent has its own review, and CI covers how the layers interact.
- The context check compares text, so deleting one of several identical
  adjacent lines (blank lines, repeated braces) within three lines of a PR
  change is not detected. CI still covers the result.
- Missing receipts, unfetchable commits, ambiguous or criss-cross bases all
  fail closed (exit 1). A failed record run leaves no receipt.
- A receipt only names two commits; it never vouches for content. Fork PRs
  cannot post as `github-actions[bot]`. Repository writers can, but they can
  already merge without Greptile, so the tool does not defend against them.

## Merge Approval

Greptile is an advisory, best-effort reviewer. Neither its confidence score
nor a missing review blocks merge or ready-for-review. When Greptile does not
review a head within 15 minutes, or is unavailable (for example out of
credits), continue without it; the PR then needs a human approval. Its findings are review comments: fix each one in the diff
or defer it in the PR body with a linked follow-up issue. Unresolved findings
are review blockers like any other.

`main` requires one approving review. Greptile's auto-approve supplies that
approval for routine work; people approve the rest.

| Greptile risk | Approval needed to merge |
| --- | --- |
| Low or Medium | Greptile's own approval is enough |
| High or Critical | A human approval from a repository writer |

The signal agents check is the approval itself, not a parsed risk label or
score: an `APPROVED` review from the Greptile app on the current head
(`gh pr view <n> --json reviews`) means Greptile judged the risk at or below
the cap. An approval on any other commit does not count. Without it, the PR
needs a person; report "needs human approval" and stop. Agents never approve
their own PRs, never use admin bypass to skip this rule, and never treat a
merge request as a human approval of a High/Critical PR.

Stacks merge atomically, so one High/Critical layer holds the whole stack
until a person approves that layer.

Approvals are not dismissed on push, but agents only trust a Greptile approval
on the current head. After a restack, retarget, base merge, or new work,
request a fresh Greptile review, which also re-decides the approval.

### Risk definitions

These are the definitions configured in Greptile (Auto-approve -> Risk
definitions). Keep this table and the Greptile settings in step. When a PR
spans tiers, the highest tier wins.

| Tier | Examples |
| --- | --- |
| Low | Docs, comments, specs; tests only; copy, styling, or layout tweaks with no state or data change; dev-only tooling outside CI and release paths. |
| Medium | Ordinary features and bug fixes in shell, gateway, kernel, apps, mobile, or CLI; new endpoints behind existing auth that follow the mandatory patterns; additive, non-destructive migrations; covered refactors; patch/minor dependency bumps. |
| High | Auth, sessions, Clerk, device flow, request principal, permissions; billing, Stripe, credits, AI funding, budgets; platform provisioning, VPS lifecycle, routing; destructive or rewriting migrations and data deletion; owner-data and template-sync invariants; customer VPS host scripts (`distro/customer-vps/`); release, publish, and update pipelines; `.github/workflows/`; secrets and env handling; SSRF, CORS, CSP, sandbox, and app-bridge boundaries; desktop signing and auto-update; major dependency bumps. |
| Critical | Cross-tenant data access; credential or secret exposure; security-severity fixes; fleet-wide deploy or rollback behavior; irreversible data changes; changes that weaken review, merge, or branch-protection gates (rulesets, this policy, `scripts/review/`). |

### Settings

- Greptile Auto-approve: on; Cap risk level: `Medium`; Risk definitions: the
  table above.
- GitHub ruleset `require approval`: 1 approving review; stale approvals are
  kept. The risk definitions in Greptile cover follow-up pushes, and agents
  only trust a Greptile approval on the current head.
  Known gap: GitHub itself still counts an older Greptile approval after a
  later push, so a manual UI merge is not blocked yet. A required check that
  enforces the same rule is tracked in
  [ENG-498](https://linear.app/matrix-os/issue/ENG-498/cireview-required-check-that-greptile-approval-matches-the-merged-head).
- Admin bypass on that ruleset is break-glass only, never a routine merge
  path for agents running with an admin's credentials.

## For AI Agents

If you are an AI agent (Claude, Copilot, etc.) writing or reviewing code for Matrix OS:

1. **Before writing code**: Run `bun run check:patterns` to see current violations. Don't add new ones.

2. **Before opening a PR**: Run `bun run typecheck && bun run check:patterns && bun run test`. All must pass.

3. **When reviewing a PR**: Use the three-pass structure above. Do NOT review line-by-line. Post ONE structured summary + inline comments only for CRITICAL/HIGH.

4. **Max 20 inline comments per review**. If you find more than 20 HIGH+ issues, the PR is too large — recommend splitting.

5. **Never repeat findings across passes**. Each finding belongs to exactly one pass.

6. **Include "What Looked Good"** in every review. Calibration matters — silent approval of good patterns reinforces them.

## CI Workflow Reference

| Workflow | Trigger | What it does |
|----------|---------|-------------|
| `ci.yml` | push/PR to main | typecheck → pattern scan → unit tests → e2e |
| `screenshots.yml` | PR touching shell/** | Playwright visual regression |
| `docker-test.yml` | push/PR to main | Docker scenario tests |
