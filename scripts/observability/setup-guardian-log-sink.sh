#!/usr/bin/env bash
# Wires platform Cloud Run logs to the central Onboarding Guardian (ENG-700):
#
#   Cloud Logging sink guardian-onboarding-sink
#     -> Pub/Sub topic guardian-onboarding
#     -> push subscription guardian-onboarding-push (OIDC) -> https://<ops-host>/ingest/pubsub
#        after 5 failed deliveries -> topic guardian-onboarding-dlq
#                                     -> pull subscription guardian-onboarding-dlq-sub (7 d)
#
# Idempotent: every resource is described before it is created; existing
# sinks and subscriptions are updated to the values below. IAM bindings use
# add-iam-policy-binding, which is a no-op when the binding exists.
#
# Usage:
#   scripts/observability/setup-guardian-log-sink.sh \
#     --project <gcp-project-id> \
#     --ops-host <ops hostname> \
#     --push-service-account <name>@<project>.iam.gserviceaccount.com \
#     --audience https://<ops-host>/ingest/pubsub \
#     [--dry-run]
#
# --dry-run prints every gcloud command and runs none (no gcloud needed).
# The audience must equal the Guardian's PUBSUB_AUDIENCE and the service
# account its PUBSUB_SERVICE_ACCOUNT_EMAIL.

set -euo pipefail

TOPIC="guardian-onboarding"
DLQ_TOPIC="guardian-onboarding-dlq"
DLQ_SUBSCRIPTION="guardian-onboarding-dlq-sub"
SINK="guardian-onboarding-sink"
SUBSCRIPTION="guardian-onboarding-push"
MAX_DELIVERY_ATTEMPTS=5
FILTER='resource.type="cloud_run_revision" AND (severity>=WARNING OR jsonPayload.event=~"^journey\.") AND jsonPayload.clerkUserId:*'

PROJECT_RE='^[a-z][a-z0-9-]{4,28}[a-z0-9]$'
LABEL='[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
HOST_RE="^${LABEL}(\\.${LABEL})+\$"
SA_RE='^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$'
AUDIENCE_RE="^https://${LABEL}(\\.${LABEL})+(/[A-Za-z0-9._~-]+)*/?\$"

usage() {
  sed -n '14,25p' "$0" | sed 's/^# \{0,1\}//' >&2
}

fail_usage() {
  echo "error: $1" >&2
  usage
  exit 2
}

project="" ops_host="" push_sa="" audience="" dry_run=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --project|--ops-host|--push-service-account|--audience)
      [[ $# -ge 2 ]] || fail_usage "missing value for $1"
      case "$1" in
        --project) project="$2" ;;
        --ops-host) ops_host="$2" ;;
        --push-service-account) push_sa="$2" ;;
        --audience) audience="$2" ;;
      esac
      shift 2
      ;;
    --dry-run) dry_run=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail_usage "unknown argument" ;;
  esac
done

[[ -n "$project" && -n "$ops_host" && -n "$push_sa" && -n "$audience" ]] \
  || fail_usage "--project, --ops-host, --push-service-account and --audience are required"
[[ "$project" =~ $PROJECT_RE ]] || fail_usage "invalid --project"
[[ ${#ops_host} -le 253 && "$ops_host" =~ $HOST_RE ]] || fail_usage "invalid --ops-host (hostname only, no scheme, port or path)"
[[ "$push_sa" =~ $SA_RE ]] || fail_usage "invalid --push-service-account (must be a *.iam.gserviceaccount.com account)"
[[ ${#audience} -le 2048 && "$audience" =~ $AUDIENCE_RE ]] || fail_usage "invalid --audience (https URL without query or fragment)"

ENDPOINT="https://${ops_host}/ingest/pubsub"
TOPIC_PATH="projects/${project}/topics/${TOPIC}"
DLQ_TOPIC_PATH="projects/${project}/topics/${DLQ_TOPIC}"

# Print one command the way a shell would accept it back.
print_cmd() {
  local out="+" arg
  for arg in "$@"; do
    if [[ "$arg" =~ ^[A-Za-z0-9_./:=@,+-]+$ ]]; then
      out+=" $arg"
    else
      out+=" '${arg//\'/\'\\\'\'}'"
    fi
  done
  printf '%s\n' "$out"
}

# Mutating command: printed in dry-run, executed otherwise.
run() {
  print_cmd "$@"
  if [[ $dry_run -eq 0 ]]; then "$@"; fi
}

# Existence check: printed in dry-run (and reported missing), executed otherwise.
exists() {
  print_cmd "$@"
  if [[ $dry_run -eq 1 ]]; then return 1; fi
  "$@" >/dev/null 2>&1
}

# Read-only lookup whose value later commands need.
lookup() {
  local placeholder="$1"; shift
  print_cmd "$@" >&2
  if [[ $dry_run -eq 1 ]]; then printf '%s\n' "$placeholder"; return 0; fi
  "$@"
}

if [[ $dry_run -eq 0 ]] && ! command -v gcloud >/dev/null 2>&1; then
  echo "error: gcloud not found on PATH" >&2
  exit 1
fi
[[ $dry_run -eq 1 ]] && echo "# dry run: printing gcloud commands, executing none"

# 1. Topics. The DLQ topic needs a subscription or dead letters are dropped.
for topic in "$TOPIC" "$DLQ_TOPIC"; do
  if ! exists gcloud pubsub topics describe "$topic" "--project=${project}"; then
    run gcloud pubsub topics create "$topic" "--project=${project}"
  fi
done
if ! exists gcloud pubsub subscriptions describe "$DLQ_SUBSCRIPTION" "--project=${project}"; then
  run gcloud pubsub subscriptions create "$DLQ_SUBSCRIPTION" "--topic=${DLQ_TOPIC}" \
    --message-retention-duration=7d "--project=${project}"
fi

# 2. Logging sink, kept converged on the filter above.
if exists gcloud logging sinks describe "$SINK" "--project=${project}"; then
  run gcloud logging sinks update "$SINK" "pubsub.googleapis.com/${TOPIC_PATH}" \
    "--log-filter=${FILTER}" "--project=${project}"
else
  run gcloud logging sinks create "$SINK" "pubsub.googleapis.com/${TOPIC_PATH}" \
    "--log-filter=${FILTER}" "--project=${project}"
fi

# 3. The sink's writer identity may publish to the topic.
writer="$(lookup "serviceAccount:<sink-writer-identity>" \
  gcloud logging sinks describe "$SINK" "--project=${project}" "--format=value(writerIdentity)")"
[[ "$writer" =~ ^serviceAccount:[^[:space:]]+$ ]] || { echo "error: unexpected sink writer identity" >&2; exit 1; }
run gcloud pubsub topics add-iam-policy-binding "$TOPIC" "--member=${writer}" \
  --role=roles/pubsub.publisher "--project=${project}"

# 4. Push subscription with OIDC and a dead-letter policy. Without the DLQ a
#    message the Guardian rejects with 400 would be redelivered forever.
push_flags=(
  "--push-endpoint=${ENDPOINT}"
  "--push-auth-service-account=${push_sa}"
  "--push-auth-token-audience=${audience}"
  "--dead-letter-topic=${DLQ_TOPIC_PATH}"
  "--max-delivery-attempts=${MAX_DELIVERY_ATTEMPTS}"
  --ack-deadline=30
  --min-retry-delay=10s
  --max-retry-delay=600s
  "--project=${project}"
)
if exists gcloud pubsub subscriptions describe "$SUBSCRIPTION" "--project=${project}"; then
  run gcloud pubsub subscriptions update "$SUBSCRIPTION" "${push_flags[@]}"
else
  run gcloud pubsub subscriptions create "$SUBSCRIPTION" "--topic=${TOPIC}" "${push_flags[@]}"
fi

# 5. Dead lettering runs as the Pub/Sub service agent: it must publish to the
#    DLQ topic and acknowledge on the source subscription.
project_number="$(lookup "<project-number>" \
  gcloud projects describe "$project" "--format=value(projectNumber)")"
[[ "$project_number" =~ ^[0-9]{1,20}$ || $dry_run -eq 1 ]] || { echo "error: unexpected project number" >&2; exit 1; }
agent="serviceAccount:service-${project_number}@gcp-sa-pubsub.iam.gserviceaccount.com"
run gcloud pubsub topics add-iam-policy-binding "$DLQ_TOPIC" "--member=${agent}" \
  --role=roles/pubsub.publisher "--project=${project}"
run gcloud pubsub subscriptions add-iam-policy-binding "$SUBSCRIPTION" "--member=${agent}" \
  --role=roles/pubsub.subscriber "--project=${project}"

echo "# done: ${SINK} -> ${TOPIC} -> ${SUBSCRIPTION} -> ${ENDPOINT} (DLQ ${DLQ_TOPIC})"
