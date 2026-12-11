# 2711: Onboarding Guardian

Status: Draft · Ticket: [ENG-700](https://linear.app/matrix-os/issue/ENG-700/watch-every-new-signup-live-and-unblock-them-automatically)

## Intent

Every person who signs up for Matrix should finish onboarding without getting stuck. Today a failed checkout, a slow provision or a broken first boot is found only when the user complains, if they ever do. The Guardian watches each new signup live. It notices errors and stalls as they happen, works out what the user was trying to do, and helps them. It messages the user directly, and it gives the team a case with a diagnosis.

**Why it matters beyond Matrix:** the central part (journey stages, stall rules, per-customer agent memory, alerting) should later become a product. Other companies could use it to give a personal onboarding agent to each customer they onboard. Keep the central part independent of Matrix wherever that costs little.

## Goals

- Watch every signup from Clerk sign-up through checkout, provisioning, first run and first successful use. Each signup is watched for its first 14 days (the onboarding window).
- Detect errors and stalls within about 1 minute.
- Send the user an automatic message inside Matrix that helps them get unblocked, from day one.
- Give the team one Slack case per affected user, with the diagnosis, the evidence and the message the user was sent.
- Read three sources: customer VPS logs, platform Cloud Run logs and PostHog (events, exceptions, replay links).

## Non-goals

- Changing anything on the user's VPS, account or billing. The Guardian only reads, explains and guides. Automatic repair comes later.
- Email, SMS or push outreach.
- Watching users after the onboarding window, i.e. general support.
- Packaging it for other companies. That is a later spec, but keep the boundaries of the central part.
- Making `matrix-install-logship` enroll automatically. It ships whole service logs and would need a redaction filter first.

## Anti-goals (failure even if it "works")

- User chat, file, terminal or prompt content leaving the user's VPS.
- Spamming users, or giving them confident advice that is wrong.
- An LLM that runs continuously for every user, so cost grows with signups instead of with problems.
- Raw private logs in Slack.
- A second list of onboarding stages that drifts from the one users see.

## Decisions

| Decision | Choice | By |
| --- | --- | --- |
| Live or batch | Live, per user | Hamed |
| Placement | Hybrid: central support box plus a VPS watcher | Hamed |
| User messaging | Automatic send from day one, with the guardrails below | Hamed |
| Who pays for AI runs | Matrix, on the central box only. No platform keys on VPSes | Hamed |
| Pre-VPS message surface | Help card on the existing onboarding/journey screen | Hamed |
| Stage model | Extend the existing `JourneyPhase` / `onboarding_journey_events`. No new table of stages | Agent's call |
| Central ↔ platform | Internal platform API. The support box has no direct access to the platform database. VPS traffic in both directions routes through platform, so the only new credential is `GUARDIAN_SERVICE_TOKEN` | Agent's call |
| VPS limits while central is down | The VPS keeps a mirror of the mute flag and rate limits and obeys it | Agent's call |
| Enrolling existing VPSes | Host-bundle migration enables the unit | Agent's call |
| Opt-out toggle + notice | Ship in this stack, before the first user message | Agent's call |

### Approaches considered

| Approach | Trade-off | Outcome |
| --- | --- | --- |
| Batch agent on a schedule (every 15 min) | Simplest, but not live, and the journey logic lives in a prompt | Rejected: Hamed wants live |
| Central support box only | Full visibility and the most sellable, but raw user logs leave the VPS | Rejected as the only placement |
| VPS only | Most private, but blind before the VPS exists or while it is down, and cannot see fleet patterns | Rejected as the only placement |
| **Hybrid** | Covers the full journey, keeps raw logs on the VPS, and its central half is the core we could sell | **Chosen** |

## Architecture

```
       Clerk / Stripe / provisioning (Cloud Run platform)
         │ structured logs ──▶ Cloud Logging sink ──▶ Pub/Sub ─┐
         │ journey store + internal Guardian API ◀────────────┤
         ▼                                                     │
  Onboarding screen ◀── help card (GET /api/journey)           │
                                                               ▼
 PostHog webhooks ───────────────────────▶  CENTRAL GUARDIAN (ops VPS)
                                             - stall detector
                                             - per-user agent (Matrix key)
                                             - Slack cases, fleet patterns
                                                 ▲              │ message
                                  incident summary│              ▼
                     CUSTOMER VPS ── matrix-guardian (rules only, no LLM)
                                     - tails own journald + kernel logs
                                     - delivers messages to Guardian thread + notification
```

### 1. Journey store (platform, extends existing)

- The stage model stays `JourneyPhase` in `packages/platform/src/journey.ts`: `account_required → plan_required → payment_settling → install_choices_required → provisioning (→ provisioning_failed) → first_run → ready`. Transitions continue to append to `onboarding_journey_events`.
- A new `onboarding_guardian_state` table, one row per Clerk user, keyed by Clerk user ID. Its columns are:
  - `phase_entered_at`
  - `stalled_since`
  - `last_error_at`, `error_count`
  - `window_ends_at`
  - `muted`
  - `messages_today`, `messages_day`
  - `last_message_at`

  It stores Guardian state only. It holds no stages of its own.
- Add a `user.created` case to the Clerk webhook. Today the webhook handles only `user.deleted`, `user.updated` and `session.*`. The new case creates the guardian row (`ON CONFLICT DO NOTHING`) and starts the window.
- Add a `ready_used` signal: the first successful chat run reported by the gateway. Today `POST /internal/first-run` only records that first-run onboarding completed. Add `POST /internal/guardian/milestone` with a Zod enum of milestones (`first_chat_ok` to start). It is authenticated the same way as `/internal/first-run`.
- **Stall rules are data**, kept in an `onboarding_stall_rules (phase, max_duration, severity)` table. Starting values:
  - `payment_settling` longer than 10 minutes
  - `provisioning` longer than 15 minutes
  - `first_run` longer than 30 minutes
  - `ready` with no `first_chat_ok` after 24 hours

  Another company would swap this table for their own rules.
- **Internal Guardian API** on the platform (`/internal/guardian/*`, service auth). The central box uses it to read the journey and state, update counters and mute, and post pre-VPS messages. Counter updates are single atomic SQL statements (`UPDATE ... SET messages_today = messages_today + 1 WHERE messages_today < 3 RETURNING`).

### 2. Platform log attribution (Cloud Run)

- Add a small structured logger. It writes JSON with `severity`, `event`, `clerkUserId`, `handle`, `requestId` and `phase`.
- Move the signup, checkout, Stripe webhook, provisioning and VPS-activation paths onto this logger first. Today only a handful of the roughly 620 non-test `console.*` calls in platform name a user.
- Add a Cloud Logging sink. It sends entries with `severity>=WARNING` plus all `event=journey.*` entries to Pub/Sub, and the central Guardian receives them through a push subscription. If Pub/Sub cannot be set up, poll `gcloud logging read` every 30 seconds instead.

### 3. VPS Guardian (each customer VPS: detect and deliver, no LLM)

- `matrix-guardian.service` ships in the host bundle. Cloud-init enables it on new VPSes. A host-bundle migration enables it on existing VPSes that are still inside their window. The service disables itself when the window ends.
- It tails journald for `matrix-gateway`, `matrix-shell`, `matrix-sync-agent` and `matrix-code`, plus the kernel `.jsonl` logs under `$MATRIX_HOME/system/logs/`, read-only.
- Detection uses cheap pattern rules:
  - crash loops
  - repeated 5xx responses
  - provider auth failures
  - failed chat runs
  - failed app builds
  - the same user action failing 3 or more times within 5 minutes
- When a rule fires, the service sends an **incident summary** to the central Guardian. The summary has a fixed schema and is at most 2 KB: rule ID, phase, service, error class, user action (route or feature name), counts, and a redacted fingerprint. It never contains raw log lines, chat, file or terminal text.
- **Delivery:** the gateway exposes `POST /api/guardian/message`, signed by the central box. Each message lands in two places, both stored in the owner's Postgres:
  - a dedicated "Matrix Guardian" chat thread
  - a Guardian-kind notification in the existing notifications store (spec 652)
- The VPS keeps a local mirror of `muted` and the daily message count, refreshed from each central response. It refuses messages that are over the limit or arrive while the user is muted, even if central asks for them.
- If central cannot be reached, summaries go into a bounded local queue (200 entries, oldest dropped). Nothing is sent to the user while central is down.

### 4. Central Guardian (ops VPS)

- A separate deployable on the ops VPS, beside Loki: a Hono API plus a worker. It has its own small Postgres for per-user agent memory, cases and dedup keys. It reaches journey data only through the platform's internal Guardian API.
- **Inputs:**
  - the Pub/Sub push from Cloud Run
  - signed PostHog webhooks for `$exception`, `onboarding_failed`, `matrix_vps_provision_failed` and journey events
  - VPS incident summaries
  - stall checks every 30 seconds
- **On a trigger:**
  - It wakes that user's agent: Agent SDK `query()` with `resume` on a per-user session, paid for with a **Matrix-owned key**.
  - Context: the journey and guardian state, recent events, matched logs, and the user's memory notes.
  - Tools are read-only and scoped to that one user: platform journey API, PostHog query, Cloud Logging query, and a Loki query scoped to the user's handle (only VPSes enrolled in logship).
  - Haiku handles known rule classes. Opus handles unknown error classes.
- **Output:**
  - A user message, sent to the VPS (section 3) once a VPS exists, or as a pre-VPS card (section 5) before that.
  - A Slack case in `#onboarding-guardian`: handle, phase, diagnosis, links (PostHog person and replay, Cloud Logging query, Loki query), and the exact text sent to the user. Raw private logs are never included.
- **Fleet patterns:** when 3 or more users hit the same error class within an hour, the box posts one fleet alert and pauses per-user cases for that class until someone acknowledges the alert. Per-user messages continue.
- **Dedup:** each incident is keyed by `(user, rule, error_class, hour)` with a unique index and `ON CONFLICT DO NOTHING`.

### 5. Pre-VPS help card (platform onboarding screen)

- `GET /api/journey` gains an optional `guardianMessage` object: `id`, `text` (at most 600 characters), `createdAt` and `dismissible`.
- The existing journey/provisioning screen on `app.matrix-os.com` renders it as a dismissible help card. Dismissing it calls `POST /api/journey/guardian-message/:id/dismiss`.
- The card shows the next time the screen polls the journey, or on the user's next visit. It uses `@matrix-os/brand` tokens.
- Because this is pre-VPS UI, shipping it needs a platform/app-shell deploy (Hamed), and the PR needs live visual evidence for Web Desktop, Electron Desktop and Web Mobile, wherever the onboarding screen renders.

### 6. Automatic-send guardrails

- Messages appear only inside Matrix: the Guardian thread, a notification, or the pre-VPS card.
- At most 1 message per incident and 3 per user per day. The platform enforces this atomically, and the VPS enforces it again through its mirror.
- If the diagnosis is below the confidence threshold, the case goes to Slack only.
- Every sent message is mirrored to Slack.
- Messages never contain provider names, raw errors, paths or internal hostnames.
- **Mute:** "Stop these tips" in the Guardian thread or on the card, or the Settings toggle, sets `muted`. Both the platform and the VPS respect it. On a Matrix computer the change is saved locally and on the account together: if the account save fails, the local change is undone and the surface shows a retryable error, so a mute never looks saved while other computers would still send tips.
- **Launch gate:** the onboarding notice ("Matrix watches for setup problems and may send you tips; turn off in Settings") and the Settings toggle must be live before any automatic send is turned on.

## Security architecture

| Caller → callee | Endpoint | Auth and limits |
| --- | --- | --- |
| Clerk → platform | `/webhooks/clerk/users` (`user.created`) | Existing Svix signature verification |
| Gateway → platform | `POST /internal/guardian/milestone` | Same per-handle auth as `/internal/first-run`; `bodyLimit` 4 KB; Zod enum |
| Central → platform | `/internal/guardian/*` | New Guardian service credential (**credentials change: Hamed approves**); `bodyLimit` 16 KB; Zod on every route |
| VPS → platform (central pulls) | `POST /internal/guardian/incidents` | Existing per-handle `verifyInternalToken` + owner binding; `bodyLimit` 4 KB; fixed Zod summary schema |
| PostHog → central | `POST /ingest/posthog` | HMAC webhook secret; `bodyLimit` 64 KB |
| Pub/Sub → central | `POST /ingest/pubsub` | Google OIDC token, audience pinned to the endpoint |
| Central → platform → VPS gateway | `POST /api/guardian/message` | Platform forwards with the existing per-handle bearer (`UPGRADE_TOKEN`), like other platform-to-VPS calls; owner sessions refused; no new VPS key; `bodyLimit` 4 KB |
| User → platform | `POST /api/journey/guardian-message/:id/dismiss` | Clerk session; the message must belong to the caller; `bodyLimit` |

- Clerk IDs and handles are validated (Clerk ID format / `SAFE_SLUG`) at every boundary. Loki selectors are built only from validated handles.
- Every outbound fetch from central (PostHog, Cloud Logging, Loki, Slack, the platform, VPSes) carries `AbortSignal.timeout`.
- Errors returned to clients are generic. Detail goes to logs only.

## Failure modes

- **Central down:** VPS watchers queue summaries (bounded) and send nothing. When central comes back, stall checks catch up from the journey store, which is the source of truth.
- **VPS down or unreachable:** the stall rules for `first_run`/`provisioning` catch it centrally. The user gets a pre-VPS card if their screen is still on onboarding; otherwise the case goes to Slack only.
- **LLM timeout (60 seconds) or budget exhausted:** no user message. The Slack case says "diagnosis unavailable".
- **Platform API down:** central sends no user messages, because it cannot enforce the limits. It sends Slack only.
- **Duplicate triggers:** handled by the dedup key.
- **Wrong diagnosis sent:** the Slack mirror lets the team follow up. Cases feed rule and threshold tuning.

## Resource limits

- **VPS watcher:** `MemoryMax=96M`, `CPUQuota=5%`. Detector windows are capped at the last 500 lines per unit. At most 10 summaries per hour.
- **Central:**
  - Per-user in-memory state uses an LRU (10k users) backed by Postgres.
  - At most 20 agent runs at a time; further runs queue (queue length 500).
  - A daily cap on spend with the Matrix key. Once reached, cases go to Slack only.
  - Agent memory notes are capped at 8 KB per user, with the oldest entries summarized.
- **Platform:** guardian rows are deleted 30 days after the window ends. Pre-VPS messages expire after 7 days.

## Rollout (one native stack, about 5 layers)

1. Platform: extend the journey (`onboarding_guardian_state`, stall rules, `user.created`, milestone endpoint, internal Guardian API) and add structured logging on onboarding paths.
2. Central Guardian: Pub/Sub sink, PostHog webhooks, stall detector, agent, Slack cases and fleet patterns. **Slack only, no user messages yet.**
3. Pre-VPS help card, onboarding notice and Settings toggle.
4. VPS Guardian: the host-bundle unit and migration, the gateway `/api/guardian/message` endpoint, the Guardian thread and the notification.
5. Turn on automatic send, after the team reviews a week of Slack-only cases.

Public docs: a separate PR in the private `FinnaAI/matrix-os-site` repository adds a user page under `content/docs/`. It ships before automatic send is turned on (layer 5) and covers what the Guardian watches, what a user sees (help card, Guardian thread, notification), the 3-per-day limit and the 14-day window, and how to mute it. It names no internal hosts, rules or vendors. The internal runbook `docs/dev/onboarding-guardian.md` does not replace it.

Later: a separate spec to package the central Guardian for other companies.

## Acceptance checks

- A test signup with provisioning forced to stall shows a help card on the onboarding screen within 2 minutes of the rule threshold. Slack gets a case with a working Cloud Logging link.
- A test VPS with a forced gateway crash loop gets a Guardian thread message within 2 minutes. The summary central receives contains no raw log text.
- With central stopped, the VPS sends nothing and queues at most 200 summaries.
- A 4th trigger on the same day sends nothing to the user, even when central asks the VPS directly.
- Muting from the thread, the card or Settings stops all messages from both sides.
- Cloud Logging can filter each onboarding path by `jsonPayload.clerkUserId`.

## Left to the builder

- Exact stall thresholds (start from the values above).
- How confidence is scored.
- Pub/Sub push or pull.
- Guardian prompt wording.
- The exact incident-summary fingerprint method.
