# 2736 · `2730` Phase 2: Customer Verified Software Factory, Ship Card & Isolated Worker Pools

- **Status**: Draft for PR review (owner decisions recorded 2026-12-07; reviewed by Claude Code and Codex `gpt-6.1-sol`)
- **Requester and owner**: Hamed
- **Linear**: [ENG-744](https://linear.app/matrix-os/issue/ENG-744/software-factory-phase-2-customer-verified-factory-ship-card-and) (parent: [ENG-614](https://linear.app/matrix-os/issue/ENG-614); project: `Software factory and AI Employees`; extends `ENG-612`, `ENG-605`)
- **Prerequisites (Explicit Gate — D1)**:
  - [2730 Software Factory](../2730-software-factory/spec.md) Phase 1 (`ENG-614`, `ENG-612`) ships and completes internal dogfooding on `HamedMP/matrix-os` with measured baseline metrics (**merged-clean rate, human review minutes per PR, fully loaded cost per merged PR**).
- **Builds directly on (`origin/main` @ `9db0e2f59`)**:
  - [2730 Software Factory](../2730-software-factory/spec.md): Versioned `factory.yaml` & role files, coordinator/runner architecture, Control Tower UI, Linear/Slack/Board intake, live project-member authorization (`2689`)
  - [2726 Paid metal plans](../2726-paid-metal-plans/spec.md) (`ENG-605`) & `docs/dev/metal-hosts.md`: Cloud Hypervisor bare-metal hosts (`packages/hostd`), thin LVM clones, `reserveMiB` admission

---

## 1. Owner Decisions (Hamed, 2026-12-07)

| ID | Decision | Status | Answer |
| --- | --- | --- | --- |
| D1 | Implementation gate relative to `2730` Phase 1 | Decided | **Gate Step 2 implementation on `2730` Phase 1 dogfood metrics** (merged-clean rate, human review minutes, cost per merged PR) |
| D2 | Ship Card human merge flow (v1) | Decided | **Deep-link to GitHub PR pinned at `head_sha` + commit-pinned Matrix verification summary comment.** Zero long-lived human GitHub tokens stored on Matrix Platform in v1 (revisit direct in-app merge post-SOC 2) |
| D3 | Pooled factory worker lifecycle | Decided | **Cold-restart from encrypted per-org thin-LVM clone** (`< 10 s` target, zero RAM-snapshot credential exposure, lower disk footprint) — no RAM snapshots for pooled workers |
| D4 | External customer rollout policy | Decided | **Design-partner pilot (5–10 orgs) first** to measure review minutes saved, escaped defects, and real worker-hour unit economics before opening self-serve Org pricing |
| D5 | Forbidden patterns | Decided | No personal-laptop BYO dispatch for org factories; no personal Claude/Codex subscription rotation on shared workers; no redefining `2726` Builder/Max plans; Greptile 5/5 stays mandatory on `HamedMP/matrix-os` (Constitution Principle X) |

---

## 2. Goal & Credible Wedge

Extend `2730` from internal dogfooding into a **customer-facing Verified Software Factory** focused on one measurable wedge: **drastically fewer human review minutes per safely merged PR, on infrastructure and data the customer owns.**

### Competitive Positioning (Including **Factory (`factory.ai`)**)
- **Factory (`factory.ai`)** is the closest direct benchmark for paid software factories: its **Agent Profiles** already ship scoped service accounts, audit logs, and persistent worker pools, and **OpenCompute** (Oct 2026) runs agent sandboxes inside customer VPCs/EC2/K8s.
- **Matrix `2736`'s defensible advantages over Factory, Orca, `exe.dev`, Dots, Duet, and Grok Build**:
  1. **Official multi-harness freedom (not proprietary Droids)**: Run official **Claude Code, Codex, Hermes, OpenCode, and Pi** inside one factory — no lock-in to Factory's closed Droid runtime or rolling 5h/7d/30d rate limits.
  2. **Owner-controlled open-source sovereignty (Principle I)**: Factory definitions (`factory.yaml`, roles), run records, verification records, and conversation threads stay in the **customer's own Postgres and files** (AGPL-3.0, exportable at any time) — never trapped in a closed SaaS control plane.
  3. **Authoritative commit-pinned verification + unified OS**: Every Ship Card proves tests + project-scoped live preview + visual evidence + review gate against the **exact PR head + base SHA** — inside the same cross-device OS where engineers already run their computers and apps.

## 3. Non-Goals

- **No personal-laptop BYO dispatch (D5)**: Personal `2735` lightweight nodes run under an individual's Unix account next to `~/.ssh`, browser profiles, and personal repos. Full-auto org factory runs execute **strictly** on isolated, dedicated org/factory worker VMs (`2730` invariant preserved).
- **No automated personal-subscription failover on shared workers (D5)**: Shared/pooled org workers use **org API keys or Matrix Funded AI credits** (`ai-funded-*`), never rotating personal Claude Max / Codex Pro logins across shared pools.
- **No platform-stored human GitHub merge tokens in v1 (D2)**: Merging always occurs under the human's own GitHub session via commit-pinned deep link.
- **No "unlimited hibernating workspaces"**: All disk clones, preview VMs, and evidence artifacts have explicit numeric quotas and hard reclamation TTLs.
- **No substitution for Constitution Principle X on `HamedMP/matrix-os` (D5)**: Greptile 5/5 remains mandatory on Matrix OS itself; external customer repos configure their own explicit review policies in `factory.yaml`.

---

## 4. Core Architecture (Extending `2730` Cleanly)

### 4.1 Canonical Data Ownership (Preserving Principle I & `2730`)
- **Owner / Org Main Computer Postgres (Source of Truth)**:
  - Stores versioned `factory.yaml` & role YAML files, `factory_runs`, `factory_stage_runs`, `factory_verification_records`, threads, per-basis cost/usage rows (`costByBasis[]`), and employee memory/persona state.
  - Full export & deletion work through existing owner Postgres export/delete paths.
- **Platform Postgres (Stateless Routing & Installation Metadata ONLY)**:
  - Stores ONLY `factory_org_installations` (`org_id`, `provider`, `external_installation_id`, encrypted app/OAuth credentials, linked coordinator `machine_id`, explicit `owner_approved_repo_ids[]`) and `factory_worker_pool_leases` (active hostd VM allocations & billing meters).
  - Platform NEVER stores customer run transcripts, diffs, or verification screenshots.

### 4.2 Authoritative Verification Record & Ship Gate
A matching PR head SHA alone does not prove verification. Introduce an authoritative, server-enforced **`factory_verification_records`** table in the org coordinator's Postgres:

```text
factory_verification_records:
  id, run_id, pr_number, head_sha, base_sha, factory_version, policy_digest,
  tests_status, tests_log_ref, ci_status, ci_check_run_ids_json,
  preview_url, preview_status, evidence_artifact_ids_json,
  review_policy, review_status, review_rounds,
  requires_human_audit, audit_flags_json,
  created_at, invalidated_at, invalidation_reason
```

- **Strict Invalidation Rules**:
  - Every new `implement` push, rework commit, base-branch rebase, or external commit webhook on the PR atomically sets `invalidated_at = now()` on all prior verification records for that run.
  - **Anti-gaming guard**: The `verify` stage inspects diffs against test files/config (`*.test.*`, `vitest.config.*`, `.github/workflows/*`). If an agent deletes/skips existing tests or weakens CI checks to get green, `requires_human_audit = true` is persisted with the exact `audit_flags_json` and highlighted on the Ship Card.
  - `ship_gate` opens **only** when a non-invalidated verification record exists whose `(head_sha, base_sha)` matches GitHub's live PR state and satisfies every required gate in `factory.yaml`.

### 4.3 Customer Preview & Visual Evidence Pipeline (Distinct from Internal `2712`/`2708`)
Specs `2712` (metal previews) and `2708` (PR evidence uploads) currently serve Matrix's own repository only. `2736` introduces **customer-scoped equivalents**:
- **Customer Preview Lifecycle (Decoupled from Worker Stop)**:
  - When `factory.yaml` declares a `preview` command + healthcheck port, `verify` boots the preview on the worker clone and captures Playwright/browser visual evidence uploaded to the **owner's R2 bucket scope** (signed, short-lived URLs — never public anonymous URLs).
  - Opening the authenticated preview URL (`GET /api/factory/runs/:id/preview`) checks **current project membership (`2689`)** — never "any org member", protecting private projects. If the worker clone was stopped after `verify`, the proxy performs an authenticated cold-boot wake (`< 10 s` with a clear "Starting preview..." status) and stops it again after 15 min idle.
- **Cross-Device Ship Card (`FactoryShipCardSchema`)**:
  - Rendered in Electron Control Tower, Web Desktop/Canvas, Web Mobile, Native iOS, and Slack.
  - Displays: `ticketRef`, `prNumber`, `headSha` (short), `summaryBullets` (≤ 5), **Authoritative Verification Checklist** (tests, CI, review gate, anti-gaming `requires_human_audit` callout if triggered), **Authenticated Live Preview**, **Visual Evidence Media**, and **Per-Basis Cost Breakdown** (`costByBasis: Array<{ basis, tokens, costUsd }>` — preserving `2730`'s never-sum-across-bases rule).
  - **Safe Human Merge Flow (D2)**:
    - Ship Card offers **Open & Merge on GitHub** (deep link pinned to the verified PR & `head_sha` so the human reviews/merges under their own GitHub session) and **Request Changes** (text/voice feedback that invalidates the verification record and dispatches rework). Optional Matrix-signed verification summary comment is posted on the PR pinned to `head_sha`.

### 4.4 Isolated Pooled Workers & Dedicated Org BYOC
Keep `2730`'s **Employee** concept (named persistent role/persona, thread history, and versioned config on the org's main coordinator) cleanly separated from **ephemeral-reusable worker VMs**:
- **Single Execution Boundary for Credentials**:
  - Worker VMs **never** receive raw GitHub App private keys, Linear/Slack tokens, or personal subscriptions.
  - All git push / PR / tracker calls route through the **Coordinator/Platform Credential Broker**, authenticated by a short-lived **10-minute broker lease** (distinct from GitHub's 1-hour installation token, immediately revocable at the broker when a stage finishes or aborts). Git push tokens are single-repo and branch-restricted (`factory/*` only, never `main`).
- **Shared-Host Multi-Tenant Isolation (Mandatory before design-partner beta)**:
  1. **Per-org encrypted thin-LVM volumes** (`dm-crypt` with per-org KMS-wrapped key — zero cross-org shared base repo images).
  2. **Cold-restart lifecycle (D3)**: Pooled workers boot cleanly from the per-org encrypted thin clone (`< 10 s` target) and stop cleanly between stages — **no RAM snapshots**, eliminating credential-in-RAM-snapshot risk and cutting disk overhead.
  3. **Secure discard / zeroing on reclaim**: `blkdiscard` + zeroing on volume reclamation and immediate purge on org uninstall.
  4. **Strict outbound network egress allowlist**: `packages/hostd` nftables rules allow only the coordinator broker, org-configured package registries, and git proxy; private RFC1918/metadata IPs and arbitrary egress are dropped.
  5. **Hard Resource Quotas**: Explicit numeric caps per pool tier on max active workers, max retained stopped clones (e.g., 2x active concurrency, 7-day GC), per-worker disk delta ceiling (40 GiB), CPU/IOPS cgroups, and per-run `maxCostUsd` (using `2730`'s exact field name).
- **Dedicated Org-Owned BYOC Workers (Matrix Answer to Factory OpenCompute)**:
  - Enterprises/orgs can register **dedicated, isolated org-owned Linux metal/VPC hosts** running `packages/hostd` or isolated KVM runners bound to `org_id` (dedicated service account, zero personal data, explicit org admin enrollment). Strictly excludes personal laptops (D5).

### 4.5 Deterministic Stage Retries & Fencing
- Any retry or org-authorized model-route switch MUST:
  1. **Fence and terminate** the previous worker lease and VM (confirming process stop + broker lease revocation so two workers can never push concurrently),
  2. Reconcile any partial branch push or PR state,
  3. Respect explicit org data-residency / provider policies,
  4. Record each route's usage separately in `costByBasis[]`.

---

## 5. Defense-in-Depth Auth Matrix (Principle VIII)

| Surface / Endpoint | Auth Method | Public? | `bodyLimit` & Bounds | Security Controls |
| --- | --- | --- | --- | --- |
| `POST /webhooks/factory/github` | HMAC-SHA256 (`timingSafeEqual`) | Yes (signed) | 256 KiB | Resolve `org_id` from verified `installation.id`; verify `comment.user`/`review.user` -> `factory_person_links` + **live project membership (`2689`)**; dedupe delivery IDs (7d TTL) |
| `POST /webhooks/factory/linear` | Linear HMAC (`timingSafeEqual`) | Yes (signed) | 128 KiB | Resolve `org_id` from verified `organizationId`; live project membership check; 10 s ack |
| `POST /webhooks/factory/slack` | Slack signature + 5 min replay guard | Yes (signed) | 128 KiB | Resolve `slack_employee_links` + live project membership; 4 KiB chunked replies |
| `POST /api/factory/installations/:provider/link` | Org Admin Clerk session + OAuth state nonce | No | 16 KiB | Verifies caller is Org Admin AND proves ownership of GitHub installation / Linear workspace; uninstall revokes all leases & queues volume wipe |
| `POST /api/factory/runs` | Owner or verified Project Member | No | 32 KiB | Strict Zod; `clientRequestId` idempotency; Postgres advisory lock on pool concurrency cap |
| `GET /api/factory/runs/:id/ship-card` | Owner or verified **Project Member** (`2689`) | No | N/A | Returns authoritative non-invalidated `factory_verification_records` row; never exposes private project to unrelated org members |
| `GET /api/factory/runs/:id/preview` | Owner or verified **Project Member** (`2689`) | No | N/A | Project-scoped auth; authenticated cold-boot wake if stopped; SSRF-restricted to `hostd` bridge |
| `POST /api/factory/runs/:id/ship/changes` | Owner or verified **Project Member** | No | 16 KiB | Invalidates current verification record atomically; fences active stages before dispatching rework |
| `POST /internal/factory/broker/*` | Per-run 10 min broker lease + mTLS/envelope nonce | No (internal) | 64 KiB | Enforces branch prefix (`factory/*`), single repo, egress policy, and immediate revocation on stage end/abort |

---

## 6. Affected Surfaces Matrix & Failure Modes

| Surface | Scope in `2736` | Live Visual Evidence Required |
| --- | --- | --- |
| Electron Desktop | Control Tower (`2730`) + Ship Card + Verification Checklist + Org Pool settings | Live capture |
| Web Desktop & Web Canvas | Control Tower + Ship Card + Live Preview launch | Live captures |
| Web Mobile | Ship Card + Preview + Request Changes + GitHub merge handoff | Live capture |
| Native Mobile (iOS) | Ship Card push + Verification Checklist + Preview + Request Changes + GitHub deep-link merge | Physical iOS device capture |
| Slack / Linear | Ship Card summary + verification status + `/changes` | Live capture |

### Key Failure Modes
- **Commit pushed after verification**: GitHub webhook invalidates `factory_verification_records` (`invalidated_at = now()`); Ship Card immediately flips to `Stale — re-verifying`, hiding approval actions.
- **Host loss on pooled metal**: Coordinator detects missing heartbeat (`60 s`), revokes broker lease, marks stage `interrupted`, and reschedules from last pushed branch onto a healthy host (all run history stays safe on the org main computer).
- **Org removes member mid-run**: Every Ship Card view, preview request, and Slack/Linear steering command rechecks live project membership (`2689`) — revoked members lose access immediately.
- **Org uninstalls GitHub App**: Webhook revokes all active leases (`< 5 s`), aborts running stages, and queues immediate encrypted volume purge + `blkdiscard`.

---

## 7. Pricing & Pilot Validation (Reconciled With `2726` — D4, D5)

- **No changes to `2726` Builder ($100, 64 GiB persistent), Max ($200, 128 GiB persistent), or Hetzner Starter.**
- **Factory Concurrency ships as an additive pool entitlement**, priced from measured pilot data:
  - **Design Partner Pilot (5–10 Orgs — D4)**: Measure (1) **human review minutes saved per merged PR**, (2) **merged-clean rate & escaped defect rate**, (3) **worker-hours & disk/RAM density on real Scaleway metal hosts**, and (4) **fully loaded cost per merged PR**.
  - Publish self-serve Org pool pricing only after pilot unit economics are verified.

---

## 8. Invariants & Startup/Recovery Wiring

- **Source of truth**: Org/owner main computer Postgres (`factory.yaml`, `factory_runs`, `factory_verification_records`, threads, `costByBasis[]`); Platform Postgres (`factory_org_installations`, `factory_worker_pool_leases`).
- **Lock / transaction scope**: Verification invalidation + stage dispatch commit atomically in coordinator Postgres; pool concurrency admission uses a Postgres advisory lock + `hostd` allocation lock; broker lease revocation commits before retry/failover dispatch.
- **Acceptable orphan states**: Stopped worker clones awaiting 7-day GC (bounded by 2x active cap); unmerged PR branches under `factory/*` after run close.
- **Startup & recovery wiring**: Coordinator reconciles in-flight stages against live `hostd` leases on startup (fencing stale leases and marking unknown stages `interrupted` without auto-retrying side effects). `hostd` enforces nftables egress rules and sweeps expired encrypted clones via `lstat()` + `blkdiscard` on startup and hourly tick.

---

## 9. Phased Delivery Plan (Layered on `2730` Phase 1, Every PR ≤ 50 Files / ≤ 3000 Additions)

*Starts only after `2730` Phase 1 dogfood metrics on `HamedMP/matrix-os` are recorded (D1).*

**Stack 2A — Authoritative Verification & Ship Card (4 PRs)**
1. `factory_verification_records` schema (owner Postgres), strict invalidation triggers, anti-gaming test-diff detector.
2. Customer preview runner + project-scoped authenticated preview proxy with cold-boot wake (`< 10 s`) + owner-R2 visual evidence capture.
3. Cross-harness review policy engine (configurable per `factory.yaml`; Greptile 5/5 locked mandatory for `matrix-os`).
4. `FactoryShipCardSchema` + cross-device Ship Card UI (Electron, Web Desktop/Canvas, Web Mobile, Native iOS, Slack) with commit-pinned GitHub merge handoff (D2).

**Stack 2B — Multi-Tenant Isolation & Pooled Metal Workers (4 PRs)**
5. Multi-tenant `factory_org_installations` (GitHub App / Linear / Slack), org-admin ownership proof, uninstall wipe hook, unified single-boundary 10 min broker leases (`factory/*` branch lock).
6. `packages/hostd` per-org encrypted thin-LVM clones (`dm-crypt`), cold-restart lifecycle (D3), `blkdiscard` reclaim, outbound nftables egress allowlist, hard pool & clone quotas.
7. Dedicated org-owned BYOC worker host registration (`hostd`/isolated KVM runner, strictly excluding personal laptops) + host-loss reschedule tests.
8. Separate Docs PR (`FinnaAI/matrix-os-site`): Customer Verified Software Factory guide, security/isolation architecture, Factory (`factory.ai`) & BYOC comparison.

---

## 10. Required Acceptance & Boundary Tests (Principle IX)

- **Authoritative Verification Invalidation Test**: Verify PR at `(head_sha=A, base_sha=M)` → push commit `B` (or rebase base to `M2`) → `factory_verification_records` is atomically invalidated (`invalidated_at IS NOT NULL`) and Ship Card flips stale before any merge action.
- **Anti-Gaming Guard Test**: Agent deletes an existing test file to pass `verify` → `requires_human_audit = true` is persisted and surfaced on Ship Card across all clients.
- **Zero-Secret & Egress Audit**: Inspect running worker VM filesystem, `/proc/*/environ`, and git config during `implement` & `verify` → zero long-lived GitHub/Linear/Slack/subscription tokens present; broker lease rejected after stage end; outbound request to private RFC1918/unlisted host dropped by nftables.
- **Project-Scoped Privacy Test**: Org member without access to private Project X receives `403` on both `GET /api/factory/runs/:id/ship-card` and `GET /api/factory/runs/:id/preview`; Org A webhook/installation cannot affect Org B.
- **Encrypted Clone & Uninstall Wipe Test (Real `hostd` Staging)**: Provision per-org encrypted thin clone → run stage → cold-stop → wake on preview open (`< 10 s`) → trigger org uninstall → verify active lease revoked (`< 5 s`) and volume purged via `blkdiscard`.
- **Live Visual Evidence**: End-to-end Linear ticket → verified PR with live preview + visual proof → Ship Card sign-off & GitHub merge handoff recorded across Electron, Web Desktop, Web Canvas, Web Mobile, Native iOS, and Slack.
