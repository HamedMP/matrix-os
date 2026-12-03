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
| Cloud Logging sink | GCP, `scripts/observability/setup-guardian-log-sink.sh` | Sends platform Cloud Run warnings and `journey.*` entries that carry `clerkUserId` to Pub/Sub. |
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
is not interpolated). Compose sets `LOKI_URL=http://loki:3100` and `PORT=8790`.

| Variable | Secret | Notes |
| --- | --- | --- |
| `GUARDIAN_SERVICE_TOKEN` | yes | 32-512 chars. Must equal the platform's `GUARDIAN_SERVICE_TOKEN`. Also authorizes fleet acks. |
| `GUARDIAN_DATABASE_URL` | yes | `postgres://<user>:<password>@guardian-db:5432/<db>`, matching `guardian-db.env`. |
| `ANTHROPIC_API_KEY` | yes | Diagnosis agent. |
| `SLACK_BOT_TOKEN` | yes | Posts cases to the guardian channel. |
| `POSTHOG_WEBHOOK_SECRET` | yes | HMAC key for `x-posthog-signature`; same value given to the PostHog script. |
| `POSTHOG_PERSONAL_API_KEY` | yes, optional | Read-only PostHog queries for the agent. |
| `LOKI_USER` / `LOKI_PASSWORD` | yes, optional | Only if Loki sits behind auth; set both or neither. |
| `PLATFORM_INTERNAL_URL` | no | Platform base URL. |
| `SLACK_CHANNEL_ID` | no | Channel for cases and fleet alerts. |
| `PUBSUB_AUDIENCE` | no | Must equal the sink script's `--audience`. |
| `PUBSUB_SERVICE_ACCOUNT_EMAIL` | no | Must equal `--push-service-account`; push tokens from any other account are rejected. |
| `POSTHOG_APP_HOST` | no | Default `eu.posthog.com`; person/replay links must use it. |
| `POSTHOG_PROJECT_ID`, `GCP_PROJECT_ID` | no | Enable the PostHog and Cloud Logging agent tools. |
| `GUARDIAN_DAILY_BUDGET_USD` | no | Default 20. Past it, cases are Slack-only. |
| `GUARDIAN_MAX_RUN_USD` | no | Default 0.50 per diagnosis. |
| `GUARDIAN_AUTOSEND_PRE_VPS`, `GUARDIAN_AUTOSEND_VPS` | no | `0`/`1`, **default `0`**. See rollout below. |

`/opt/matrix-observability/guardian-db.env` (template
`distro/observability/guardian-db.env.example`): `POSTGRES_USER`,
`POSTGRES_DB`, `POSTGRES_PASSWORD` (secret).

A missing or invalid variable stops startup; the log names the variable,
never its value.

## Prerequisites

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
   `docker compose -f docker-compose.platform.yml -f observability/docker-compose.observability.yml up -d --build guardian-db guardian logs-edge`.
   Check `docker compose ps guardian` reports healthy.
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
5. PostHog destination: `GUARDIAN_POSTHOG_WEBHOOK_URL=https://<ops-host>/ingest/posthog`
   plus `POSTHOG_WEBHOOK_SECRET`, `POSTHOG_PERSONAL_API_KEY` (with
   `hog_function:write`) and `POSTHOG_PROJECT_ID` in the environment, then
   `node scripts/observability/setup-posthog-alerts.mjs --with-guardian-webhook --dry-run`,
   and again without `--dry-run`. **This destination's API payload and Hog
   signing code are not yet verified against live PostHog.** After creating
   it, open it in the PostHog UI, send a test event, and confirm the Guardian
   logs no 401 for `/ingest/posthog`. If the signature does not match, fix the
   Hog template in the script rather than weakening the Guardian check.

## Rollout order

1. Platform layer (journey, `user.created`, internal API) deployed.
2. Central Guardian running with both autosend flags `0`: **Slack-only**.
3. Pre-VPS help card and opt-out shipped, then the VPS Guardian.
4. After the team reviews a week of Slack-only cases, set
   `GUARDIAN_AUTOSEND_PRE_VPS=1`, restart, watch; then `GUARDIAN_AUTOSEND_VPS=1`.
   Turning a flag back to `0` and restarting stops user messages at once.

User messages are **English and ASCII-only at launch** (plus a few
typographic quotes and dashes). The Guardian drops any message that fails the
allowlist instead of sending it.

## Operating notes

- **Dead-letter queue.** Pub/Sub retries a rejected push (for example a 400
  for a malformed entry) up to 5 times, then moves it to
  `guardian-onboarding-dlq`, kept 7 days on `guardian-onboarding-dlq-sub`.
  Inspect with `gcloud pubsub subscriptions pull guardian-onboarding-dlq-sub --project=<id> --limit=10`
  (add `--auto-ack` only once handled). A growing DLQ means the Guardian is
  down, the audience or service account is mismatched, or the payload shape changed.
- **Incident delivery lag.** The Guardian reads platform incidents with a
  cursor that only returns rows older than `pg_snapshot_xmin`. A long
  idle-in-transaction session on the platform database holds that horizon
  back, so incidents stop flowing until it ends. If incidents look stuck,
  check `pg_stat_activity` for `idle in transaction` sessions.
- **Health.** `GET /healthz` is reachable only on the docker network (the
  compose healthcheck uses it).
- **Spend.** Past `GUARDIAN_DAILY_BUDGET_USD` diagnoses stop and cases go to
  Slack with no diagnosis until the next UTC day.

## Acknowledging a fleet alert

When several users hit the same error class in one window, the Guardian posts
one fleet alert and pauses per-user Slack cases for that class until the alert
is acknowledged (or for 24 h). After a fix or decision, acknowledge it with
the error class from the alert (URL-encode it; classes may contain `:`):

```bash
curl -fsS -X POST \
  -H "Authorization: Bearer $GUARDIAN_SERVICE_TOKEN" \
  "https://<ops-host>/fleet/<url-encoded-error-class>/ack"
```

The response `{"ok":true,"acknowledged":N}` reports how many open alert
windows were closed. Read the token from the secret manager into the shell; do not paste
it into tickets or chat.
