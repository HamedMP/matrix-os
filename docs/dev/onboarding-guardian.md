# Onboarding Guardian: ops runbook

The Onboarding Guardian watches each new signup for its first 14 days. It
notices failures and stalls, diagnoses them with a scoped, read-only agent,
posts a case to Slack and, once enabled, sends the user a short help message.
Spec: `specs/2711-onboarding-guardian/spec.md`. Ticket: ENG-700.

This page covers the **central Guardian** (`packages/guardian`), which runs on
the ops VPS next to the observability stack. It is public-safe: no hostnames,
customer identifiers or secrets. Keep real values in the secret manager.

## Components

| Component | Where | Role |
| --- | --- | --- |
| `guardian` | ops VPS, `distro/observability/docker-compose.observability.yml` | Hono service on port 8790 (docker network only). Ingests signals, runs the stall detector and diagnoses, posts Slack cases, sends user messages. |
| `guardian-db` | ops VPS, same compose file | `postgres:16-alpine` case store. Network `guardian-internal` (`internal: true`), no host port, volume `guardian-db-data`. |
| `logs-edge` | ops VPS, `distro/observability/logs-edge/Caddyfile` | The existing Caddy edge. Forwards only `POST /ingest/pubsub`, `POST /ingest/posthog` and `POST /fleet/<errorClass>/ack` to the Guardian; everything else (including `/healthz`) stays 404 from outside. |
| Cloud Logging sink | GCP, `scripts/observability/setup-guardian-log-sink.sh` | Sends platform Cloud Run warnings and `journey.*` entries that carry `clerkUserId` to Pub/Sub. Only WARNING-or-higher entries can open a case; `journey.*` INFO entries (every phase transition) are kept as case context and only make the stall detector re-check that user, except a `journey.phase` transition to `provisioning_failed`, which opens a case as a warning because some provisioning failures log nothing else. The Guardian drops its own `guardian.*` and `journey.guardian_*` logs. |
| Pub/Sub | GCP, same script | Topic `guardian-onboarding`, OIDC push subscription `guardian-onboarding-push` to `https://<ops-host>/ingest/pubsub`, dead-letter topic `guardian-onboarding-dlq` with pull subscription `guardian-onboarding-dlq-sub`. |
| PostHog destination | PostHog, `scripts/observability/setup-posthog-alerts.mjs --with-guardian-webhook` | Signed webhook for `$exception`, `onboarding_failed`, `matrix_vps_provision_failed` and `journey.*` events. |
| Platform internal API | Cloud Run platform | Journey snapshots, incidents and message delivery, authenticated with `GUARDIAN_SERVICE_TOKEN`. |

The Guardian keeps Agent SDK session transcripts under `$HOME/.claude`. Compose
mounts the named volume `guardian-home` at `/home/guardian` so diagnoses can
resume after a restart. Do not delete that volume casually.

`stop_grace_period` is 20 s: on `SIGTERM` the Guardian stops its loops and
drains in-flight triage for up to 15 s before closing the database.

## Environment

`/opt/matrix-observability/guardian.env` (template:
`distro/observability/guardian.env.example`, mode 600, `format: raw` so `$`
is not interpolated). The `env_file` `format: raw` key needs **Docker Compose
2.30 or newer** (`docker compose version`); older versions reject the file. Compose sets `LOKI_URL=http://loki:3100` and `PORT=8790`.

| Variable | Secret | Notes |
| --- | --- | --- |
| `GUARDIAN_SERVICE_TOKEN` | yes | 32-512 chars. Must equal the platform's `GUARDIAN_SERVICE_TOKEN`. Also authorizes fleet acks. |
| `GUARDIAN_DATABASE_URL` | yes | `postgres://<user>:<password>@guardian-db:5432/<db>`, matching `guardian-db.env`. URL-encode the password (`@`, `:`, `/`, `%`, `#`, `?` break parsing), e.g. `node -e 'console.log(encodeURIComponent(process.argv[1]))' "<password>"`. |
| `ANTHROPIC_API_KEY` | yes | Diagnosis agent. |
| `SLACK_BOT_TOKEN` | yes | Posts cases to the guardian channel. |
| `POSTHOG_WEBHOOK_SECRET` | yes | HMAC key for `x-posthog-signature`; same value given to the PostHog script. |
| `POSTHOG_PERSONAL_API_KEY` | yes, optional | Read-only PostHog queries for the agent. |
| `LOKI_USER` / `LOKI_PASSWORD` | yes, optional | Only if Loki sits behind auth; set both or neither. |
| `PLATFORM_INTERNAL_URL` | no | Platform base URL. |
| `SLACK_CHANNEL_ID` | no | Channel for cases and fleet alerts. |
| `PUBSUB_AUDIENCE` | no | Must equal the sink script's `--audience`. |
| `PUBSUB_SERVICE_ACCOUNT_EMAIL` | no | **Required**; startup fails without it. Must equal `--push-service-account`; push tokens from any other account are rejected. |
| `POSTHOG_APP_HOST` | no | Default `eu.posthog.com`; person/replay links must use it. |
| `POSTHOG_PROJECT_ID`, `GCP_PROJECT_ID` | no | Enable the PostHog and Cloud Logging agent tools. Cloud Logging also needs the credentials below. |
| `GUARDIAN_DAILY_BUDGET_USD` | no | Default 20. Past it, cases are Slack-only. |
| `GUARDIAN_MAX_RUN_USD` | no | Default 0.50 per diagnosis. |
| `GUARDIAN_AUTOSEND_PRE_VPS`, `GUARDIAN_AUTOSEND_VPS` | no | `0`/`1`, **default `0`**. See rollout below. |

Cloud Logging credentials: compose mounts `/opt/matrix-observability/guardian-gcp/`
read-only at `/run/secrets/guardian-gcp/` and sets
`GOOGLE_APPLICATION_CREDENTIALS=/run/secrets/guardian-gcp/credentials.json`
(Application Default Credentials). Put a service-account key with only
`roles/logging.viewer` there as `credentials.json`, owned by the container
user (uid 1001) with mode `0400`; the directory itself can stay root-owned
(`0755`). Without that file the Guardian still starts and the `cloud_logs`
tool answers "unavailable", so diagnoses lack platform log details.

`/opt/matrix-observability/guardian-db.env` (template
`distro/observability/guardian-db.env.example`): `POSTGRES_USER`,
`POSTGRES_DB`, `POSTGRES_PASSWORD` (secret).

A missing or invalid variable stops startup; the log names the variable,
never its value.

## Prerequisites

- **`<ops-host>`** below is the existing cloudflared hostname that routes to
  `http://logs-edge:8080` in `distro/cloudflared.yml` (the authenticated Loki
  push edge). Do not add a new tunnel hostname for the Guardian. Confirm with
  `grep -B1 'logs-edge:8080' distro/cloudflared.yml`, then after deploy
  `curl -s https://<ops-host>/healthz` returns `ok` (the edge) and
  `curl -s -o /dev/null -w '%{http_code}' -X POST https://<ops-host>/ingest/pubsub`
  returns `401` (the Guardian, rejecting a missing token).
- **Image not yet verified.** Before the first deploy run
  `docker build -f packages/guardian/Dockerfile .` from the repo root and a
  container smoke: start it with a valid `guardian.env` on a network with a
  Postgres, then `GET /healthz` returns `{"ok":true}`.
- **Clerk `user.created`.** The Clerk user webhook (`/webhooks/clerk/users`)
  must subscribe to `user.created` in the Clerk dashboard, and the platform
  must have `CLERK_USER_WEBHOOK_SIGNING_SECRET` set. Without it no guardian
  row is created and new signups are never watched.
- The platform release that contains the guardian internal API (layer 1).

## Deploy

Steps marked **Hamed-gated** change production secrets, GCP resources or the
platform deploy. Agents prepare them; a human with access runs them.

1. **Hamed-gated:** generate one `GUARDIAN_SERVICE_TOKEN` (for example
   `openssl rand -hex 32`), set it on the platform Cloud Run service and in
   `guardian.env`.
2. **Hamed-gated:** deploy the platform (see the `release-platform` skill).
3. On the ops VPS, write `guardian.env` and `guardian-db.env` from the
   templates, then from the checkout's `distro/` directory:
   `docker compose --profile guardian -f docker-compose.platform.yml -f observability/docker-compose.observability.yml up -d --build guardian-db guardian logs-edge`.
   Check `docker compose --profile guardian -f docker-compose.platform.yml -f observability/docker-compose.observability.yml ps guardian` reports healthy.
   `guardian` and `guardian-db` are in the compose profile `guardian`, so the
   observability stack started without `--profile guardian` (or
   `COMPOSE_PROFILES=guardian`) neither starts them nor needs `guardian.env`
   or `guardian-db.env`. Keep passing the profile for later `up`, `logs` and
   `ps` commands that should include the Guardian.
4. **Hamed-gated:** create the log sink and Pub/Sub wiring. Review a dry run
   first, then run without `--dry-run`:

   ```bash
   scripts/observability/setup-guardian-log-sink.sh \
     --project <gcp-project-id> --ops-host <ops-host> \
     --push-service-account <name>@<gcp-project-id>.iam.gserviceaccount.com \
     --audience https://<ops-host>/ingest/pubsub --dry-run
   ```

   The script is idempotent: re-running converges the sink filter and
   subscription settings. The push service account must exist; the caller
   needs Logging, Pub/Sub and IAM admin rights on the project.
5. **Hamed-gated:** PostHog destination: `GUARDIAN_POSTHOG_WEBHOOK_URL=https://<ops-host>/ingest/posthog`
   plus `POSTHOG_WEBHOOK_SECRET`, `POSTHOG_PERSONAL_API_KEY` (with
   `hog_function:write`) and `POSTHOG_PROJECT_ID` in the environment, then
   `node scripts/observability/setup-posthog-alerts.mjs --with-guardian-webhook --dry-run`,
   and again without `--dry-run`. **This destination's API payload and Hog
   signing code are not yet verified against live PostHog.** After creating
   it, open it in the PostHog UI, send a test event, and confirm the Guardian
   logs no 401 for `/ingest/posthog`. If the signature does not match, fix the
   Hog template in the script rather than weakening the Guardian check.

   Identity mapping: the template uses a `clerkUserId` event property as the
   distinct id when present, else the event's `distinct_id`. VPS gateway
   `gateway_product` events (including `onboarding_failed`) carry no
   `clerkUserId` property; their `distinct_id` is the Clerk user id from
   `MATRIX_USER_ID`/`MATRIX_CLERK_USER_ID`, but falls back to the handle (or
   `matrix-gateway`) when that is unset. Those fallback events are dropped by
   the Guardian, which accepts only Clerk user ids.
6. **Hamed-gated (optional, for `cloud_logs`):** create a service account
   (for example `guardian-logs-reader`) with only `roles/logging.viewer` on
   the platform project, create a JSON key for it, and copy the key to the ops
   VPS as `/opt/matrix-observability/guardian-gcp/credentials.json`
   (`chown 1001 credentials.json && chmod 0400 credentials.json`), then
   restart `guardian`. Never commit the key; rotate it by replacing the file
   and restarting. Skip this step and Cloud Logging lookups stay "unavailable".

## Rollout order

1. Platform layer (journey, `user.created`, internal API) deployed.
2. Central Guardian running with both autosend flags `0`: **Slack-only**.
3. Pre-VPS help card and opt-out shipped, then the VPS Guardian.
4. Enabling automatic send is **Hamed-gated** and follows the checklist in
   "Turning on automatic send" below (preconditions, acceptance run, flip
   order, kill switch). Do not change the flags from this list.

User messages are **English and ASCII-only at launch** (plus a few
typographic quotes and dashes). The Guardian drops any message that fails the
allowlist instead of sending it.

## Turning on automatic send

Every production step here is **Hamed-gated**: do not flip a flag or deploy
without his go-ahead. The env template (`distro/observability/guardian.env.example`)
ships both flags at `0`; test environments set them to `1` in their own env
file. Production keeps `0` until this checklist passes. The service's own default in `packages/guardian/src/config.ts`
stays `0`.

### Preconditions

- Layers 1-4 are deployed (Hamed-gated).
- The onboarding notice and the Settings "Setup tips" toggle are live.
- At least 7 days of Slack-only cases have been reviewed by the team.
- The confidence threshold is confirmed after that review.
- The Guardian docker image is built and the `/healthz` smoke passed.
- The Clerk `user.created` subscription is active.

### Acceptance run (preview platform + test VPS)

Run all six against a preview platform and a disposable test VPS with both
flags `1` there. Use a throwaway test account.

1. **Provisioning stall.** Force a stall (hold provisioning past the stall
   threshold). Observe: the in-product help card appears within 2 minutes and a
   Slack case is posted whose evidence line reads `stall_rule: <rule name>` for
   the forced rule. Pass: both present. (Slack links only PostHog evidence; find
   the Cloud Run entries yourself in Cloud Logging by `clerkUserId`.)
2. **Gateway crash loop.** Force the test VPS gateway to crash-loop. Observe:
   a message arrives in the Guardian thread within 2 minutes. Inspect the
   incident row in the platform database. Pass: message delivered and the row
   holds no raw log text.
3. **Central stopped.** Stop the central Guardian while the VPS Guardian keeps
   producing events. The platform still accepts incidents, so the VPS queue
   keeps draining; this step does not test the queue cap (step 4 does).
   Observe: incident rows arrive in the platform database and no user messages
   are sent. Pass: zero messages. Restart central afterwards.
4. **VPS queue cap (preview test VPS only, never a customer VPS).** The live
   watcher sends at most 10 summaries an hour, so filling its 200-entry queue
   through real log lines would take a 20-hour outage. Instead drive the
   shipped reporter, with its real queue, against an incident endpoint that
   refuses connections (a closed local port stands in for the platform, so
   nothing reaches it), and enqueue 250 summaries:

   ```bash
   sudo bash -c 'set -a; . /opt/matrix/env/host.env; set +a; cd /opt/matrix/app &&
     /opt/matrix/runtime/node/bin/node --disable-warning=ExperimentalWarning --input-type=module -e "
       const { createGuardianReporter } = await import(\"/opt/matrix/app/packages/gateway/dist/guardian/watcher/reporter.js\");
       const reporter = createGuardianReporter({ baseUrl: \"http://127.0.0.1:9\", handle: process.env.MATRIX_HANDLE,
         token: process.env.UPGRADE_TOKEN, log: () => {}, onWindow: () => {} });
       for (let i = 0; i < 250; i += 1) reporter.enqueue({ handle: process.env.MATRIX_HANDLE,
         clerkUserId: process.env.MATRIX_CLERK_USER_ID, ruleId: \"queue_cap_check\", errorClass: \"queue_cap_check\",
         phase: \"ready\", service: \"matrix-gateway\", action: \"acceptance\", count: 1,
         fingerprint: i.toString(16).padStart(16, \"0\"), at: new Date().toISOString() });
       await reporter.flush();
       console.log(\"queued\", reporter.queued());
     "'
   ```

   Pass: it prints `queued 200` (the 50 oldest were dropped) and the platform
   database has no `queue_cap_check` incident. The harness keeps its queue in
   memory only and exits; the running `matrix-guardian` is untouched.
5. **Fourth case.** Repeating one condition within an hour opens only one case
   (cases are keyed by user, error class and UTC hour, and each VPS rule fires
   at most once an hour). So open four distinct qualifying cases for the same
   user within one UTC day: different error classes, or the same class in
   different UTC hours, each meeting the other send checks. Pass: the first
   three messages send, the fourth does not.
6. **Mute.** Mute separately from each user-facing path: the "Stop these
   tips" action on a Guardian tip in Chat, the pre-VPS help card, and the
   Settings "Setup tips" toggle (re-enable between runs). There is no mute
   from Slack. Pass: after each mute, no further
   messages or cards appear on either the pre-VPS or VPS side.

Record the results in ENG-700.

### Flip order

1. Set `GUARDIAN_AUTOSEND_PRE_VPS=1` on the ops VPS, restart the guardian, and
   watch Slack and the platform incident feed (Hamed-gated).
2. After a clean observation period, set `GUARDIAN_AUTOSEND_VPS=1`, restart,
   watch again (Hamed-gated). The two flags are independent.

### Kill switch

Set the flag(s) to `0` and restart the guardian. The send gate abandons any
pending retries, so user messages stop immediately. Slack cases continue.

### Known limits

- Native Mobile has no Setup tips toggle yet (follow-up).
- `ready_without_chat` is off until enabled per "Enabling ready_without_chat".
- Guardian user messages are English and ASCII-only.
- The `chat_run_failed` and `http_5xx_burst` rules have no log source yet
  (follow-up), so they never fire.

## Operating notes

- **Dead-letter queue.** Pub/Sub retries a rejected push (for example a 400
  for a malformed entry) up to 5 times, then moves it to
  `guardian-onboarding-dlq`, kept 7 days on `guardian-onboarding-dlq-sub`.
  Inspect with `gcloud pubsub subscriptions pull guardian-onboarding-dlq-sub --project=<id> --limit=10`
  (add `--auto-ack` only once handled). A growing DLQ means the Guardian is
  down, the audience or service account is mismatched, or the payload shape changed.
- **Watch DLQ depth.** Alert on the Cloud Monitoring metric
  `pubsub.googleapis.com/subscription/num_undelivered_messages` for
  `guardian-onboarding-dlq-sub` (anything above 0), and on
  `subscription/oldest_unacked_message_age` for `guardian-onboarding-push`.
  Quick check without consuming anything (messages are not acked, so they
  return after the ack deadline):
  `gcloud pubsub subscriptions pull guardian-onboarding-dlq-sub --project=<id> --limit=100 --format='value(message.messageId)' | wc -l`.
  What to do: check `docker compose --profile guardian logs guardian` and the edge for 401
  (audience or service account mismatch), 400 (payload shape) or 413 (entry
  larger than the 256 KiB edge/app cap); fix the cause; then ack the dead
  letters with `--auto-ack`. Replaying is rarely worth it: the stall detector
  and the platform incident feed re-surface users who are still stuck.
- **Incident delivery lag.** The Guardian reads platform incidents with a
  cursor that only returns rows older than `pg_snapshot_xmin`. A long
  idle-in-transaction session on the platform database holds that horizon
  back, so incidents stop flowing until it ends. If incidents look stuck,
  check `pg_stat_activity` for `idle in transaction` sessions.
- **Health.** `GET /healthz` is reachable only on the docker network (the
  compose healthcheck uses it).
- **`surface_mismatch` cases.** Central asks the platform to deliver on the
  surface it gated automatic send on (pre-VPS card or VPS thread, from the
  journey phase). When the platform would route elsewhere (for example a
  lapsed plan with the old VPS still running), it answers `surface_mismatch`
  without spending a daily slot, and the case is final: the Slack case shows
  that status and no message is sent.
- **Spend.** Past `GUARDIAN_DAILY_BUDGET_USD` diagnoses stop and cases go to
  Slack with no diagnosis until the next UTC day.

## Enabling ready_without_chat

The `ready_without_chat` stall rule (a `ready` user with no successful first
chat after 24 h) ships **disabled**. Its input, the gateway's first-chat
report, only exists in host bundles that include the Guardian gateway layer
(4b). On an older bundle every ready user would look stalled, so the rule
stays off until the whole fleet runs a bundle with that reporter.

Enable it only after Hamed confirms the fleet is on such a bundle
(**Hamed-gated**, platform database):

```sql
UPDATE onboarding_stall_rules SET enabled = true WHERE phase = 'ready_without_chat';
```

The central Guardian picks the change up on its next scan (30 s); the
platform's `/internal/guardian/stall-rules` returns only enabled rules.
Disable with the same statement and `enabled = false`. Migrations never
re-disable a rule an operator enabled.

## Acknowledging a fleet alert

When several users hit the same error class in one window, the Guardian posts
one fleet alert and pauses per-user Slack cases for that class until the alert
is acknowledged (or for 24 h). After a fix or decision, acknowledge it with
the error class from the alert (URL-encode it; classes may contain `:`).
An error class can never contain `/`: the edge only forwards
`/fleet/<one path segment>/ack`, and the Guardian rejects anything else.

```bash
curl -fsS -X POST \
  -H "Authorization: Bearer $GUARDIAN_SERVICE_TOKEN" \
  "https://<ops-host>/fleet/<url-encoded-error-class>/ack"
```

The response `{"ok":true,"acknowledged":N}` reports how many open alert
windows were closed. Read the token from the secret manager into the shell; do not paste
it into tickets or chat.
