# Onboarding Guardian Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Watch every new signup live across platform, VPS and PostHog signals, and unblock stuck users with automatic in-Matrix messages plus a Slack case for the team.

**Architecture:**
- **Platform** owns the onboarding state: the existing `JourneyPhase` plus new Guardian state and stall rules. It is the only hop between the central box and customer VPSes, and it reuses the per-handle auth it already has in both directions.
- **Central Guardian** is a new `packages/guardian` service on the ops VPS. It detects problems, runs the per-user agent on a Matrix key, and posts to Slack.
- **VPS Guardian** is a systemd watcher with no LLM. It detects problems with pattern rules and forwards summaries, and the gateway delivers messages to a Guardian chat thread and a notification.

**Tech Stack:** TypeScript 5.5 strict ESM, Hono, Kysely/Postgres, Zod 4 (`zod/v4`), Vitest, Claude Agent SDK V1 `query()` + `resume`, Google Cloud Logging + Pub/Sub, Bash + journald on VPS, Next.js 16 shell.

**Spec:** `specs/2711-onboarding-guardian/spec.md` · **Ticket:** ENG-700

## Global Constraints

- Every mutating route uses Hono `bodyLimit`. Values: incidents 4 KB, milestone 4 KB, guardian message 4 KB, internal Guardian API 16 KB, PostHog webhook 64 KB, dismiss and mute 1 KB.
- Every `fetch()` carries `signal: AbortSignal.timeout(10_000)`. Agent runs are capped at 60 s.
- Clerk IDs are validated with `/^user_[A-Za-z0-9]{10,64}$/`. Handles are validated with `SAFE_SLUG`. Loki selectors are built only from validated handles.
- Error responses to clients are generic. Provider names, raw errors, paths and hostnames never reach clients or user messages.
- Message limits: at most 1 user message per incident and 3 per user per UTC day. Messages are at most 600 characters.
- The onboarding window is 14 days from `user.created`. Guardian rows are deleted 30 days after the window ends. Pre-VPS messages expire after 7 days.
- Incident summaries never carry raw log lines, chat, file or terminal text. Summary JSON is at most 2 KB.
- VPS watcher limits: `MemoryMax=96M`, `CPUQuota=5%`, a 500-line window per unit, at most 10 summaries per hour, and a local queue of at most 200.
- Central limits: at most 20 agent runs at a time, a queue of 500, an LRU of 10k users, 8 KB of memory notes per user, and a daily spend cap set by `GUARDIAN_DAILY_BUDGET_USD`.
- Models: `claude-haiku-5-5` for known rule classes and `claude-opus-5-5` for unknown classes.
- Automatic send stays off (`GUARDIAN_AUTOSEND=0`) until layer 5. Pre-VPS sends and in-VPS sends are separate flags.
- Every file stays under 500 LOC. Every PR stays at 50 files or fewer and 3000 additions or fewer. Run `bun run check:patterns` before each commit.

## Review Focus

1. **Clerk webhook redelivery or out-of-order events** (`user.created` after `user.updated`, or delivered twice) → only one guardian row, and `window_ends_at` never moves later. Covered by a test in Task 1.2.
2. **A user deleted mid-window** → their guardian row and messages are removed by account-deletion cleanup, and no further sends happen. Covered by a test in Task 1.2.
3. **Clock and day rollover**: `messages_day` from yesterday with `messages_today=3` → today's first send succeeds. Covered by a test in Task 1.1.
4. **Gateway crash loop floods journald** (thousands of lines per second) → the watcher stays within its CPU and memory limits and emits at most one summary per rule per hour. Covered by a test in Task 4.1.
5. **Central asks to message a muted or over-limit VPS user** → the VPS refuses with 409 even when the platform row disagrees. Covered by a test in Task 4.2.

## Spec deltas (agent's calls while planning, recorded in spec)

- VPS→central and central→VPS both route **through platform**:
  - VPS `POST /internal/guardian/incidents` uses the existing per-handle `verifyInternalToken`.
  - Platform → gateway `POST /api/guardian/message` uses the existing `x-platform-verified` proof (`buildPlatformVerificationToken`).

  This removes the new VPS signing key. The only new credential is `GUARDIAN_SERVICE_TOKEN` (central ↔ platform), which needs Hamed's approval before it is set.
- The central box pulls incidents from platform every 5 s (`GET /internal/guardian/incidents?after=`) instead of receiving pushes from VPSes.

---

## Layer 1: Platform guardian state, signals and internal API

Branch `hamed-eng-700-guardian-1-platform`. Tests live in `tests/platform/`.

### Task 1.1: Guardian schema and repository

**Files:**
- Create: `packages/platform/src/database/migrations/onboarding-guardian.ts`
- Create: `packages/platform/src/database/onboarding-guardian.ts`
- Modify: `packages/platform/src/database/migrate.ts` (append `{ name: 'onboarding-guardian', run: migrateOnboardingGuardian }` last)
- Modify: `packages/platform/src/db.ts` (add 4 table interfaces to the DB type next to `onboarding_journey_events`; re-export the repository)
- Modify: `packages/platform/src/account-deletion/cleanup-data.ts:203` (add the 4 tables to the cleanup list)
- Test: `tests/platform/onboarding-guardian-store.test.ts`

**Tables:**
- `onboarding_guardian_state`:
  - `clerk_user_id TEXT PK`, `handle TEXT NULL`, `window_started_at`, `window_ends_at`, `phase_entered_at`, `stalled_since NULL`
  - `last_error_at NULL`, `error_count INT 0`, `muted BOOL false`
  - `messages_today INT 0`, `messages_day TEXT` (UTC `YYYY-MM-DD`), `last_message_at NULL`
- `onboarding_stall_rules (phase TEXT PK, max_duration_seconds INT, severity TEXT)`. Seeded with `payment_settling 600`, `provisioning 900`, `first_run 1800` and `ready_without_chat 86400`, using `ON CONFLICT DO NOTHING`.
- `onboarding_guardian_incidents (id TEXT PK, clerk_user_id, handle, source TEXT, rule_id, error_class, phase, payload JSONB, dedup_key TEXT UNIQUE, received_at)`
- `onboarding_guardian_messages (id TEXT PK, clerk_user_id, incident_id, surface TEXT CHECK IN ('pre_vps','vps'), text TEXT, created_at, expires_at, dismissed_at NULL, delivered_at NULL)`

**Interfaces (Produces):**
- `ensureGuardianState(db, { clerkUserId, now }): Promise<void>`: `INSERT ... ON CONFLICT DO NOTHING`, so `window_ends_at` never moves.
- `recordGuardianMilestone(db, { clerkUserId, milestone: 'first_chat_ok', at }): Promise<void>`
- `reserveGuardianMessage(db, { clerkUserId, incidentId, surface, text, now }): Promise<{ ok: true; id: string } | { ok: false; reason: 'muted' | 'daily_limit' | 'duplicate' }>`: one atomic statement that resets the count when `messages_day` differs from today, fails when `muted` or `messages_today >= 3`, and enforces a unique `(incident_id)` on messages.
- `setGuardianMuted(db, clerkUserId, muted: boolean): Promise<void>`
- `insertGuardianIncident(db, incident): Promise<'inserted' | 'duplicate'>` (`ON CONFLICT (dedup_key) DO NOTHING`)
- `listGuardianIncidentsAfter(db, cursor: string | null, limit ≤ 200)`
- `listActiveGuardianUsers(db, now, limit ≤ 500, cursor)`
- `getActivePreVpsMessage(db, clerkUserId, now)`
- `dismissGuardianMessage(db, clerkUserId, id): Promise<boolean>`
- `purgeExpiredGuardianRows(db, now)`

- [ ] **Step 1: Write failing tests:**
  - `ensureGuardianState` run twice leaves `window_ends_at = first + 14d`.
  - `reserveGuardianMessage` succeeds 3 times, then the 4th returns `daily_limit`.
  - With `messages_day` set to yesterday and `messages_today=3`, a reserve returns `ok`. This is the Review Focus 3 test.
  - Muted returns `muted`.
  - A second reserve for the same incident returns `duplicate`.
  - Two parallel reserves at `messages_today=2` produce exactly one `ok`.
  - `purgeExpiredGuardianRows` deletes state 30 days after `window_ends_at`.
- [ ] **Step 2:** `pnpm exec vitest run tests/platform/onboarding-guardian-store.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement the migration and repository. Use a single `UPDATE ... WHERE ... RETURNING` for the reserve, inside one transaction with the message insert.
- [ ] **Step 4:** Rerun → PASS.
- [ ] **Step 5:** Commit `feat(platform): add onboarding guardian state store (ENG-700)`.

### Task 1.2: Clerk `user.created` and the milestone endpoint

**Files:**
- Modify: `packages/platform/src/account-deletion/routes.ts:104-140`: add a `user.created` branch before the deleted/updated filter. Parse it with `z.object({ type: z.literal('user.created'), data: z.object({ id: Owner }) })`, call `options.onUserCreated?.(id, now)`, and return 503 on throw.
- Modify: `packages/platform/src/journey-routes.ts`: add `POST /internal/guardian/milestone` next to `/internal/first-run`. It uses the same handle and token checks, plus the `resolveHandleOwner` binding. Body: `{ handle, clerkUserId, milestone: z.enum(['first_chat_ok']), at: z.iso.datetime() }`.
- Modify: `packages/platform/src/main.ts:644`: wire `onUserCreated: (id, now) => ensureGuardianState(db, { clerkUserId: id, now })`.
- Test: `tests/platform/clerk-users.test.ts`, `tests/platform/journey-routes.test.ts`

- [ ] **Step 1: Write failing tests:**
  - A signed `user.created` creates a row. Redelivering it keeps the same `window_ends_at`. This is the Review Focus 1 test.
  - A bad signature returns 401.
  - The milestone returns 204 for the owner's own handle, 403 for another owner, and 413 for a body over 4 KB.
  - After `user.deleted` cleanup runs, the guardian rows are gone. This is the Review Focus 2 test, in `tests/platform/account-deletion-*.test.ts`, extending the existing cleanup test.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(platform): track signups and first chat for guardian (ENG-700)`.

### Task 1.3: Internal Guardian API (central ↔ platform ↔ VPS)

**Files:**
- Create: `packages/platform/src/guardian/internal-routes.ts` (at most 400 LOC)
- Create: `packages/platform/src/guardian/vps-delivery.ts`
- Create: `packages/platform/src/guardian/schemas.ts`: Zod schemas shared with `packages/guardian` through `@matrix-os/contracts` (`packages/contracts/src/onboarding-guardian.ts`)
- Modify: `packages/platform/src/main.ts`: mount the routes when `GUARDIAN_SERVICE_TOKEN` is set, and return 503 otherwise.
- Test: `tests/platform/guardian-internal-routes.test.ts`

**Routes:**
- **VPS-facing**, using the existing `verifyInternalToken(handle, token)` and owner binding:
  - `POST /internal/guardian/incidents`: `IncidentSummarySchema` with `{ handle, clerkUserId, ruleId: SAFE_SLUG, errorClass: SAFE_SLUG, phase, service: enum of 4 units, action: string ≤ 80, count: int ≤ 10000, fingerprint: /^[a-f0-9]{16}$/, at }`. It is strict and rejects unknown keys. The dedup key is `${clerkUserId}:${ruleId}:${errorClass}:${hourBucket(at)}`.
  - `POST /internal/guardian/mute`: `{ handle, clerkUserId, muted }`.
  - `GET /internal/guardian/window`: `{ windowEndsAt }`. The incidents route also returns `{ status, windowEndsAt }`.
- **Central-facing**, with `Authorization: Bearer GUARDIAN_SERVICE_TOKEN` checked by `timingSafeTokenEquals`:
  - `GET /internal/guardian/users?cursor=`: active users with `{ clerkUserId, handle, journey: JourneyState, phaseEnteredAt, stalledSince, muted, messagesToday }`. `JourneyState` comes from `loadJourney`, and `phaseEnteredAt` from the latest `onboarding_journey_events` row.
  - `GET /internal/guardian/stall-rules`
  - `GET /internal/guardian/incidents?after=`
  - `POST /internal/guardian/messages`: `{ clerkUserId, incidentId, text ≤ 600 }`. Calls `reserveGuardianMessage`. If the user has a running machine, it delivers through `deliverGuardianMessageToVps`, otherwise it stores a `pre_vps` message. Returns `{ status: 'delivered' | 'stored' | 'muted' | 'daily_limit' | 'duplicate' | 'vps_refused' }`.
- `deliverGuardianMessageToVps({ handle, ip/url, message, platformSecret }): Promise<'delivered' | 'refused' | 'unreachable'>` POSTs to the gateway's `/api/guardian/message` with `x-platform-verified: buildPlatformVerificationToken(handle, secret)` and `redirect: 'error'`, the same as `internal-integration-route-registration.ts`. A 409 maps to `refused`.
- `purgeExpiredGuardianRows` runs hourly from the platform startup timers. Clear it on shutdown.

- [ ] **Step 1: Write failing tests:**
  - Incidents: an unknown key gives 422; a body over 4 KB gives 413; a duplicate is ignored with 200 `{status:'duplicate'}`; another owner's handle gives 403.
  - Central routes: a wrong token gives 401.
  - Messages: a 4th message gives `daily_limit`; a muted user gives `muted`; a running VPS with a mocked fetch gives `delivered`; a mocked VPS 409 gives `vps_refused` and the reservation still counts.
  - `/users` paginates and caps at 500.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `feat(platform): add internal guardian API (ENG-700)`.

### Task 1.4: Structured logging on onboarding paths

**Files:**
- Create: `packages/platform/src/structured-log.ts`
- Modify the `console.*` calls in:
  - `journey.ts`, `journey-routes.ts`, `journey-provisioning.ts`
  - `customer-vps-provisioning-jobs.ts`, `customer-vps-provisioning-dispatch.ts`
  - `billing-routes.ts`, and the Stripe webhook handler under `billing/`
  - `account-deletion/routes.ts`: only the Clerk webhook
- Test: `tests/platform/structured-log.test.ts`

**Interfaces:** `logEvent(severity: 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR', event: string, fields: { clerkUserId?: string; handle?: string; requestId?: string; phase?: JourneyPhase; errorName?: string; [k: string]: string | number | boolean | undefined }): void`
- It writes one JSON line to stdout: `{ severity, event, message: event, ...fields }`.
- It drops any field named `token`, `secret`, `authorization`, `email` or `body`.
- It truncates strings to 200 characters.
- Every journey phase transition logs `event: 'journey.phase'` with `{ from, to }`.

- [ ] **Step 1: Failing tests:** the output is valid JSON; banned keys are removed; strings are truncated; `appendJourneyEvent` callers emit `journey.phase`, asserted with a spy on `process.stdout.write`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement and convert the calls. Keep each converted message's meaning.
- [ ] **Step 4:** Run → PASS, and `bun run typecheck` → clean.
- [ ] **Step 5:** Commit `feat(platform): structured onboarding logs for guardian (ENG-700)`.

**Layer 1 gate:** `bun run typecheck && bun run check:patterns && bun run test`, then `gh stack init`, `gh stack submit` as draft, and `@greptileai please review`.

---

## Layer 2: Central Guardian service (Slack-only)

Branch `hamed-eng-700-guardian-2-central`. This adds a new package `packages/guardian`. Tests live in `tests/guardian/`.

### Task 2.1: Package skeleton, config and its own store

**Files:**
- Create: `packages/guardian/package.json` (`@matrix-os/guardian`, deps `hono`, `kysely`, `pg`, `zod`, `@anthropic-ai/claude-agent-sdk`, `@matrix-os/contracts`)
- Create: `packages/guardian/tsconfig.json`, `src/config.ts`, `src/db.ts`, `src/migrations.ts`, `src/main.ts`
- Modify: `pnpm-workspace.yaml` (if packages are not globbed), then run `pnpm install` at the root
- Test: `tests/guardian/config.test.ts`, `tests/guardian/store.test.ts`

**Interfaces:**
- `loadGuardianConfig(env): GuardianConfig`. The Zod schema requires these fields, otherwise startup fails with a generic message:
  - `PLATFORM_INTERNAL_URL`, `GUARDIAN_SERVICE_TOKEN`, `GUARDIAN_DATABASE_URL`, `ANTHROPIC_API_KEY`
  - `SLACK_BOT_TOKEN`, `SLACK_CHANNEL_ID`, `POSTHOG_WEBHOOK_SECRET`, `PUBSUB_AUDIENCE`
  - `GUARDIAN_DAILY_BUDGET_USD` (default 20), `GUARDIAN_AUTOSEND_PRE_VPS` (`0|1`, default 0), `GUARDIAN_AUTOSEND_VPS` (`0|1`, default 0)
- Store tables:
  - `guardian_cases (id, clerk_user_id, dedup_key UNIQUE, rule_id, error_class, diagnosis, confidence REAL, message_status, slack_ts, created_at)`
  - `guardian_memory (clerk_user_id PK, notes TEXT ≤ 8192, session_id, updated_at)`
  - `guardian_fleet_alerts (error_class, window_start, count, acked_at, PK(error_class, window_start))`
  - `guardian_spend (day PK, usd NUMERIC)`
- Shutdown destroys the Kysely pool and clears timers.

- [ ] **Steps 1–5 (TDD):**
  - Config rejects a missing token.
  - Store: a duplicate `dedup_key` returns the existing case.
  - `addSpend` is atomic, and `canSpend` is false once the cap is reached.
  - Commit `feat(guardian): scaffold central guardian service (ENG-700)`.

### Task 2.2: Signal ingestion (Pub/Sub, PostHog, platform incidents)

**Files:**
- Create: `packages/guardian/src/ingest/pubsub-route.ts`, `src/ingest/posthog-route.ts`, `src/ingest/incident-poller.ts`, `src/platform-client.ts`
- Test: `tests/guardian/ingest.test.ts`

**Interfaces:**
- `GuardianSignal = { source: 'cloudrun' | 'posthog' | 'vps' | 'stall'; clerkUserId: string; handle?: string; errorClass: string; phase?: string; at: string; evidence: { kind: string; ref: string }[] }`
- `POST /ingest/pubsub` verifies the Google OIDC JWT. The audience is `PUBSUB_AUDIENCE`, verified with `google-auth-library` `OAuth2Client.verifyIdToken`. It decodes the base64 log entry and maps it to `GuardianSignal`, keeping only entries that have `jsonPayload.clerkUserId`. Limit: `bodyLimit` 64 KB.
- `POST /ingest/posthog` checks an HMAC SHA-256 of the raw body in `x-posthog-signature`. It maps `$exception`, `onboarding_failed`, `matrix_vps_provision_failed` and `journey.*`; the evidence holds the person URL and replay URL. Limit: `bodyLimit` 64 KB.
- `createPlatformClient({ url, token })` has these methods, each using a 10 s timeout and `redirect:'error'`:
  - `listUsers(cursor)`
  - `stallRules()`
  - `incidentsAfter(cursor)`
  - `sendMessage({ clerkUserId, incidentId, text })`
- `startIncidentPoller(client, onSignal, intervalMs = 5000)` keeps its cursor in memory and starts again from the newest after a restart.
- An in-memory per-user signal buffer uses an LRU of 10k users and keeps the last 50 signals per user.

- [ ] **Steps 1–5:**
  - Pub/Sub: a bad OIDC token gives 401; an entry with no clerkUserId is dropped; a valid entry produces a signal.
  - PostHog: a bad HMAC gives 401.
  - The poller's cursor advances.
  - The LRU evicts at 10k.
  - Commit `feat(guardian): ingest cloud run, posthog and vps signals (ENG-700)`.

### Task 2.3: Stall detector and triage queue

**Files:**
- Create: `packages/guardian/src/detector.ts`, `src/queue.ts`
- Test: `tests/guardian/detector.test.ts`

**Interfaces:**
- `evaluateStalls(users: GuardianUser[], rules: StallRule[], now: Date): GuardianSignal[]` is pure.
  - A stall fires when `now - phaseEnteredAt > max_duration_seconds` for the user's phase.
  - `ready` plus no `first_chat_ok` older than 86400 s maps to `ready_without_chat`.
  - Users who are muted or outside their window are skipped.
- `createTriageQueue({ concurrency: 20, maxQueued: 500, handler })` dedups by `clerkUserId:errorClass:hour`. When full, it drops the oldest and logs a warning.
- `runDetectorLoop` runs every 30 s and on each signal.

- [ ] **Steps 1–5:**
  - Each seeded rule has a boundary test at the threshold and 1 s past it.
  - Muted users are skipped.
  - The queue never runs more than 20 handlers at once, and a 501st enqueue drops the oldest.
  - Commit `feat(guardian): stall detection and triage queue (ENG-700)`.

### Task 2.4: Per-user agent (diagnosis)

**Files:**
- Create: `packages/guardian/src/agent/diagnose.ts`, `src/agent/tools.ts`, `src/agent/prompt.ts`
- Test: `tests/guardian/diagnose.test.ts` (unit, with the SDK mocked), `tests/integration/guardian-diagnose.integration.ts` (haiku, `ANTHROPIC_API_KEY`)

**Interfaces:**
- `diagnose(input: { user: GuardianUser; signals: GuardianSignal[]; memory: string; knownClass: boolean }, deps): Promise<{ diagnosis: string; confidence: number; userMessage: string | null; memoryUpdate: string }>`
  - It calls V1 `query()` with `resume: memory.session_id`.
  - Model: `claude-haiku-5-5` if `knownClass`, otherwise `claude-opus-5-5`. Timeout: 60 s through an `AbortController`.
  - The output is parsed with a Zod schema, and `userMessage` is capped at 600 characters.
- Tools, built with `createSdkMcpServer` + `tool()`. All are read-only and bound to the one `clerkUserId`/`handle` at construction:
  - `journey_snapshot`
  - `posthog_events(limit ≤ 50)`
  - `cloud_logs(minutes ≤ 120)`: Cloud Logging `entries.list` with the filter `jsonPayload.clerkUserId="<id>"`
  - `loki_logs(minutes ≤ 60)`: `{handle="<validated>"}`, only for handles enrolled in logship
- Restrict tools with `tools: [...]` and `disallowedTools` (Bash, Write, Edit, WebFetch). `allowedTools` does not filter tools.
- `assertSafeUserMessage(text): string | null` returns null if the text matches provider names (`anthropic|openai|clerk|stripe|hetzner|cloudflare|postgres`), file paths, URLs other than `app.matrix-os.com`, or stack-trace patterns.

- [ ] **Steps 1–5:**
  - The mocked SDK returns oversized or unsafe text, which is nulled.
  - A timeout yields `{ diagnosis: 'unavailable', confidence: 0, userMessage: null }`.
  - Tool scoping is tested by checking that a tool built for user A cannot query user B: the selector is fixed at construction.
  - The integration test diagnoses a canned stalled-provisioning fixture.
  - Commit `feat(guardian): per-user diagnosis agent (ENG-700)`.

### Task 2.5: Case handling, Slack and fleet patterns

**Files:**
- Create: `packages/guardian/src/cases.ts`, `src/slack.ts`, `src/fleet.ts`
- Test: `tests/guardian/cases.test.ts`

**Interfaces:**
- `handleTriage(item, deps): Promise<void>` runs these steps in order:
  1. Upsert the case by dedup key.
  2. Check `canSpend`, then `diagnose`.
  3. Record spend.
  4. Decide whether to send. A message is sent only if all of these hold: `confidence ≥ 0.7`, `userMessage` is non-null, and the autosend flag for the surface is set (`journey.phase` other than `ready`/`first_run` → pre-VPS, otherwise VPS).
  5. `platform.sendMessage`.
  6. Post to Slack: `chat.postMessage` with a 10 s timeout. The post includes handle, phase, diagnosis, confidence, evidence links, the sent text and the platform status. Raw logs are never included.
  7. Save the memory update.
- Fleet: `recordFleetSignal(errorClass, now)`. At a count of 3 or more within 1 hour, post one fleet alert and suppress per-user *Slack* posts for that class until `POST /fleet/:errorClass/ack` is called (service token). User messages are not suppressed.
- Failure rules:
  - Budget exhausted or a diagnosis timeout → a Slack case "diagnosis unavailable" and no send.
  - Platform unreachable → Slack only.

- [ ] **Steps 1–5:**
  - With autosend off, a case is posted to Slack and `sendMessage` is not called.
  - With autosend on and confidence 0.69, there is no send.
  - A fleet alert fires on the 3rd distinct user, and the 4th user gets no Slack case.
  - Budget exhausted posts "diagnosis unavailable".
  - Commit `feat(guardian): slack cases and fleet alerts (ENG-700)`.

### Task 2.6: Deploy wiring (ops VPS + GCP sink)

**Files:**
- Modify: `distro/observability/docker-compose.observability.yml`: add a `guardian` service (built from `packages/guardian/Dockerfile`, env file `/opt/matrix-observability/guardian.env`) and a `guardian-db` service (postgres:16, a volume, internal network only)
- Create: `packages/guardian/Dockerfile`, `scripts/observability/setup-guardian-log-sink.sh`
  - The script creates the Pub/Sub topic `guardian-onboarding` and the sink `guardian-onboarding-sink` with the filter `resource.type="cloud_run_revision" AND (severity>=WARNING OR jsonPayload.event=~"^journey\.") AND jsonPayload.clerkUserId:*`, plus a push subscription with OIDC to `https://<ops-host>/ingest/pubsub`. It is idempotent, and `--dry-run` prints the commands.
- Modify: `scripts/observability/setup-posthog-alerts.mjs`: add an idempotent webhook destination for the 4 PostHog events.
- Create: `docs/dev/onboarding-guardian.md` (ops runbook, public-safe)
- Test: `tests/observability/guardian-sink-script.test.ts`, which runs the script with `--dry-run` and asserts the filter and resource names.

- [ ] **Steps 1–5:** TDD as above, then commit `chore(guardian): ops deploy wiring (ENG-700)`.
- **Hamed-gated:** setting `GUARDIAN_SERVICE_TOKEN` on platform Cloud Run and in `guardian.env`, running the sink script against production, and deploying the platform. Ask; do not do these yourself.

**Layer 2 gate:** same as layer 1, then `gh stack add` / `submit`.

---

## Layer 3: Pre-VPS help card, notice and opt-out

Branch `hamed-eng-700-guardian-3-card`.

### Task 3.1: Journey API carries the message; dismiss and mute

**Files:**
- Modify: `packages/platform/src/journey-routes.ts`:
  - `GET /api/journey` adds `guardianMessage?: { id, text, createdAt, dismissible: true }` from `getActivePreVpsMessage`.
  - New: `POST /api/journey/guardian-message/:id/dismiss`. `:id` is checked with Zod `/^gmsg_[a-f0-9]{32}$/`, and the message must belong to the caller.
  - New: `POST /api/journey/guardian-mute` with `{ muted: boolean }`.
  - Both new routes use the journey user resolver and `bodyLimit` 1 KB.
- Modify: `packages/platform/src/journey.ts`: extend the `JourneyState` type.
- Modify: `shell/src/hooks/useJourney.ts`: mirror the type.
- Test: `tests/platform/journey-routes.test.ts`

- [ ] **Steps 1–5:**
  - Another user's message ID → 404 (generic).
  - Dismissed or expired messages are absent from `GET`.
  - Mute sets the flag.
  - Commit `feat(platform): expose guardian help on journey (ENG-700)`.

### Task 3.2: Help card UI and the onboarding notice

**Files:**
- Create: `shell/src/components/onboarding/GuardianHelpCard.tsx`, using `@matrix-os/brand` tokens and the shadcn `Card` and `Button`. It shows the message text plus two actions: "Got it", which dismisses, and "Stop these tips", which mutes and dismisses. On failure it keeps the card and shows a generic inline error.
- Create: `shell/src/components/onboarding/GuardianNotice.tsx`. Exact copy: "Matrix watches for setup problems and may send you tips. You can turn this off in Settings."
- Modify: `shell/src/components/BootSequence.tsx` (around `useJourney` at line 358) and `shell/src/components/BillingGate.tsx:331`: render the card when `state.guardianMessage` is set, and the notice on the first journey screen.
- Test: `tests/shell/guardian-help-card.test.tsx`

- [ ] **Steps 1–5:**
  - The card renders the text.
  - The card does not clear when the dismiss request fails.
  - Mute calls the mute endpoint and then dismiss.
  - The notice copy matches exactly.
  - Run `npx react-doctor@latest shell` and `bun run build:shell:production`.
  - Commit `feat(shell): guardian help card on onboarding (ENG-700)`.
- **Evidence:** capture live screenshots and a recording from a preview platform for Web Desktop, Electron Desktop and Web Mobile, and post them to Slack #tech. Platform/app-shell deploy is Hamed-gated.

---

## Layer 4: VPS Guardian (detect and deliver)

Branch `hamed-eng-700-guardian-4-vps`.

### Task 4.1: `matrix-guardian` watcher

**Files:**
- Create: `distro/customer-vps/host-bin/matrix-guardian`, a Node script (`#!/usr/bin/env node`, ESM, bundled from `packages/gateway/src/guardian/watcher/*.ts` by the host-bundle build)
- Create: `packages/gateway/src/guardian/watcher/rules.ts`, `watcher/main.ts`
- Create: `distro/customer-vps/systemd/matrix-guardian.service`: `User=matrix`, `MemoryMax=96M`, `CPUQuota=5%`, `Restart=on-failure`, `RestartSec=30`, `Nice=10`; `ExecStart=/opt/matrix/app/bin/matrix-guardian`
- Modify: `distro/customer-vps/host-bin/matrix-sync-agent` (after the developer-tools block, ~line 1594): when the unit exists, enable and start it unless `/home/matrix/home/system/guardian/window.json` exists with `endsAt` in the past, in which case disable it.
- Window source: on startup, and with every incident POST response, the watcher learns `windowEndsAt` from platform. Task 1.3's incidents route returns `{ status, windowEndsAt }`, and a new `GET /internal/guardian/window` uses per-handle auth. The watcher writes `window.json` (`{ endsAt }`, mode 0640). Once it is past, the watcher exits 0 and the next sync-agent run disables it. A user with no guardian row (signed up before this shipped) gets `windowEndsAt = now`, so the watcher exits.
- Modify: `scripts/build-host-bundle.sh`: include the bin and the unit.
- Test: `tests/gateway/guardian-rules.test.ts`, `tests/distro/matrix-guardian-unit.test.ts`

**Interfaces:**
- `evaluateLine(state: RuleState, line: { unit: string; message: string; at: number }): IncidentSummary | null` is pure. Rules (`ruleId`):
  - `crash_loop`: at least 3 `Started`/`Main process exited` cycles in 5 minutes
  - `http_5xx_burst`: at least 10 5xx responses in 1 minute
  - `provider_auth_failed`
  - `chat_run_failed`: a `run.completed outcome=failed` diagnostic code
  - `app_build_failed`
  - `repeated_action_failure`: the same `action` failing 3 times or more in 5 minutes
- A fingerprint is the first 16 hex characters of the sha256 of the normalized error class plus unit. The message text is never included.
- At most 1 summary per rule per hour and 10 per hour in total. Each unit keeps a ring buffer of 500 lines.
- Lines come from `journalctl -f -o json -u <4 units>` plus a tail of `$MATRIX_HOME/system/logs/*.jsonl`.
- The watcher POSTs to the platform's `/internal/guardian/incidents` using the gateway's existing handle token from `/opt/matrix/env`, with a 10 s timeout. On failure it adds to a bounded queue of 200 (oldest dropped) and retries every 60 s.

- [ ] **Steps 1–5:**
  - Each rule has a threshold boundary test.
  - Feed 50k identical error lines: there is 1 summary and the buffers stay at 500. This is the Review Focus 4 test.
  - The summary JSON is at most 2 KB and contains no input text.
  - The queue caps at 200.
  - A unit-file test asserts the limits.
  - Commit `feat(vps): guardian log watcher (ENG-700)`.

### Task 4.2: Gateway delivery: Guardian thread, notification, mute mirror

**Files:**
- Create: `packages/gateway/src/guardian/routes.ts`, `guardian/local-state.ts`, `guardian/thread.ts`
  - `thread.ts` follows `chat/routine-receipt-repository.ts`: append an assistant message in a transaction, plus the outbox.
- Modify: `packages/gateway/src/notifications/events-schema.ts`: add `"guardian_tip"` to `NotificationEventKind`, plus a migration version 7.
- Modify: `packages/gateway/src/server.ts`: mount the routes.
- Modify: the chat run finish path (`chat/shared-execution-coordinator.ts`, the completed branch). On the first `completed` run, POST `/internal/guardian/milestone` once per owner, with a local flag in `local-state`.
- Test: `tests/gateway/guardian-routes.test.ts`

**Routes:**
- `POST /api/guardian/message`
  - Auth: platform-verified only (`auth.ts:156` proof); reject owner sessions. Limit: `bodyLimit` 4 KB.
  - Body: `{ id, text ≤ 600, incidentId }`.
  - Checks the local mirror: when muted or `messagesToday ≥ 3` (UTC day), it returns 409.
  - Otherwise, in one transaction: append to the "Matrix Guardian" chat (created once, ID stored in `local-state`), insert a `guardian_tip` notification, and bump the mirror. Returns 204.
- `POST /api/guardian/mute` (owner session, `bodyLimit` 1 KB): sets the local mute, then forwards to the platform's `/internal/guardian/mute` (10 s timeout). The local mute holds even if the forward fails, and the failure is logged.
- The "Stop these tips" quick action on Guardian thread messages calls the mute route.

**Storage:** local state lives in the owner's Postgres in a table `guardian_local_state (owner_id PK, muted, messages_day, messages_today, thread_id, first_chat_reported)`.

- [ ] **Steps 1–5:**
  - An owner session calling `/api/guardian/message` gets 401.
  - Muted → 409.
  - The 4th message in a day → 409, even if the platform says ok. This is the Review Focus 5 test.
  - The thread is created once and reused.
  - The notification row is inserted.
  - The milestone is posted only once.
  - Commit `feat(gateway): guardian tips thread and mute (ENG-700)`.

### Task 4.3: Settings toggle

**Files:**
- Modify: `shell/src/components/Settings.tsx`: add a "Setup tips" switch (shadcn `Switch`) in the existing notifications preferences area, bound to `POST /api/guardian/mute` and a `GET /api/guardian/state` (add this to Task 4.2's routes).
- Test: `tests/shell/guardian-settings-toggle.test.tsx`

- [ ] **Steps 1–5:**
  - The toggle reflects the state.
  - On failure it reverts and shows a generic error.
  - Run react-doctor and the production build.
  - Commit.
- **Evidence:** live captures on Web Desktop, Electron Desktop, Web Mobile and Native Mobile if Settings renders there; otherwise record an `N/A` with the reason.

---

## Layer 5: Rollout switch

Branch `hamed-eng-700-guardian-5-rollout`.

### Task 5.1: Turn on automatic send

- Modify: `docs/dev/onboarding-guardian.md`: the rollout checklist. Layers 1–4 must be deployed, the onboarding notice must be live, at least 7 days of Slack-only cases must have been reviewed, and the confidence threshold confirmed.
- Modify: the default `guardian.env` template to `GUARDIAN_AUTOSEND_PRE_VPS=1` and `GUARDIAN_AUTOSEND_VPS=1`.
- Acceptance run against a preview platform and test VPS (spec acceptance checks):
  1. Forced provisioning stall → card within 2 minutes plus a Slack case with a Cloud Logging link.
  2. Forced gateway crash loop → Guardian thread message within 2 minutes; the incident row has no raw text.
  3. Central stopped → VPS queue capped at 200, and no messages.
  4. A 4th trigger → no message.
  5. Mute from the thread, the card and Settings → silence on both sides.
- Commit `chore(guardian): enable autosend after review window (ENG-700)`.
- **Hamed-gated:** turning on the flag in production and the deploys.

### Task 5.2: Public docs (separate site PR)

Repository `FinnaAI/matrix-os-site`, its own branch and PR, linked to ENG-700 and this stack. Merge it before Task 5.1 turns on automatic send.

- Create: `content/docs/` page for the onboarding Guardian (place it beside the existing onboarding or notifications docs, and add it to that section's navigation).
- Content, public-safe only:
  - What the Guardian watches during the first 14 days, and that it only sends a message when it is confident it can help.
  - Where tips appear: the help card on the onboarding screen before the computer exists, then the Guardian thread and a notification.
  - Limits: at most 3 tips per day, one per problem. Summaries leave the computer without raw log text.
  - How to mute it: from the thread, the card or Settings, and that muting stops both sides.
  - No internal hostnames, rule IDs, vendors, model names or support-only commands.
- Done when: the page builds in the site preview and the PR links back from ENG-700 and the stack PRs.

---

## Execution notes

- Set up the stack per `docs/dev/stacked-prs.md`: `gh stack init` on layer 1, then `gh stack add` for each later layer. Every PR body links ENG-700 and the stack.
- Run `pnpm install` at the root after Task 2.1, and commit the lockfile.
- Never run `isolation: "worktree"` agents. Work in `/home/hamed/projects/matrix-os-eng-700` and branch layers off it.
