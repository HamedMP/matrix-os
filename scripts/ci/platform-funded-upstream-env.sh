#!/usr/bin/env bash
set -euo pipefail

mode="${1:-}"
target="${2:-}"
if [[ "$mode" != "env-bindings" && "$mode" != "secret-bindings" && "$mode" != "verify-revision" ]] \
  || [[ "$target" != "production" && "$target" != "staging" && "$target" != "preview" ]]; then
  echo "Usage: platform-funded-upstream-env.sh <env-bindings|secret-bindings|verify-revision> <production|staging|preview>" >&2
  exit 2
fi

revision_json=""
if [[ "$mode" == "verify-revision" ]]; then
  revision_json="$(head -c 1048577)"
  if (( ${#revision_json} > 1048576 )); then
    echo "Deployed revision contract is too large to verify." >&2
    exit 1
  fi
fi

enabled="${AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED:-false}"
bedrock_models="${AI_FUNDED_BEDROCK_MODEL_IDS:-}"
if [[ "$target" == "production" ]]; then
  # Production always installs the approved Bedrock routes. Postgres and PostHog govern routing.
  enabled="true"
  bedrock_models='[
    "bedrock/openai.gpt-oss-120b-1:0",
    "bedrock/nvidia.nemotron-super-3-120b",
    "bedrock/qwen.qwen3-next-80b-a3b",
    "bedrock/openai.gpt-oss-20b-1:0",
    "bedrock/moonshotai.kimi-k2.5",
    "bedrock/deepseek.v3.2"
  ]'
  if [[ "${MATRIX_FUNDED_AI_RUNTIME_ENABLED:-false}" != "true" ]]; then
    echo "Production Bedrock requires the funded AI runtime." >&2
    exit 1
  fi
fi
case "$enabled" in
  true|false) ;;
  *)
    echo "AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED must be true or false." >&2
    exit 1
    ;;
esac

if [[ "$enabled" == "false" ]]; then
  if [[ "$mode" == "env-bindings" ]]; then
    printf '|AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED=false'
  elif [[ "$mode" == "verify-revision" ]]; then
    if ! jq -e '
      [.spec.containers[0].env[]?] as $env
      | ([$env[] | select(.name == "AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED") | .value] == ["false"])
      and ([$env[] | select(.name == "AI_FUNDED_BEDROCK_MODEL_IDS")] | length == 0)
      and ([$env[] | select(.name == "AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH")] | length == 0)
      and ([$env[] | select(.name == "AI_FUNDED_UPSTREAM_PREFERENCE_OWNER_IDS")] | length == 0)
      and ([$env[] | select(.name == "AI_FUNDED_UPSTREAM_SELECTION_SECRET")] | length == 0)
    ' <<< "$revision_json" >/dev/null; then
      echo "Deployed funded upstream preference contract is missing or incorrect." >&2
      exit 1
    fi
  fi
  exit 0
fi

if [[ "${MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED:-false}" != "true" ]]; then
  echo "Funded upstream preference requires the funded AI control plane." >&2
  exit 1
fi
if [[ "$target" != "preview" && "${POSTHOG_SERVER_FLAGS_ENABLED:-false}" != "true" ]]; then
  echo "Funded upstream preference requires PostHog server flags." >&2
  exit 1
fi

canonical_bedrock_models="$(jq -ce '
  select(type == "array" and length >= 1 and length <= 8)
  | select(length == (unique | length))
  | select(all(.[]; type == "string" and test("^[A-Za-z0-9@][A-Za-z0-9@._:/-]{0,255}$")))
' <<< "$bedrock_models")" || {
  echo "AI_FUNDED_BEDROCK_MODEL_IDS is invalid." >&2
  exit 1
}

valid_through="${AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH:-}"
if [[ -n "$valid_through" ]] && ! node -e '
  const value = process.argv[1];
  const parsed = Date.parse(value);
  const now = Date.now();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    || !Number.isFinite(parsed) || new Date(parsed).toISOString() !== value || parsed - now > 30 * 24 * 60 * 60 * 1000) process.exit(1);
' "$valid_through"; then
  echo "AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH must be a UTC instant no more than 30 days ahead." >&2
  exit 1
fi

if [[ "$mode" == "env-bindings" ]]; then
  printf '|AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED=true|AI_FUNDED_BEDROCK_MODEL_IDS=%s' "$canonical_bedrock_models"
  if [[ -n "$valid_through" ]]; then
    printf '|AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH=%s' "$valid_through"
  fi
  exit 0
fi

suffix=""
if [[ "$target" == "preview" ]]; then suffix="-preview"; fi
posthog_flag_secret="posthog-feature-flags-secure-api-key${suffix}"
posthog_project_secret="posthog-project-token${suffix}"
if [[ "$mode" == "verify-revision" ]]; then
  owner_secret="ai-funded-upstream-preference-owner-ids${suffix}"
  selection_secret="ai-funded-upstream-selection-secret${suffix}"
  if ! jq -e \
    --arg target "$target" \
    --arg models "$canonical_bedrock_models" \
    --arg valid_through "$valid_through" \
    --arg owner_secret "$owner_secret" \
    --arg selection_secret "$selection_secret" \
    --arg flag_secret "$posthog_flag_secret" \
    --arg project_secret "$posthog_project_secret" '
      [.spec.containers[0].env[]?] as $env
      | ([$env[] | select(.name == "AI_FUNDED_UPSTREAM_PREFERENCE_ENABLED") | .value] == ["true"])
      and ($target != "production" or (
        ([$env[] | select(.name == "MATRIX_FUNDED_AI_CONTROL_PLANE_ENABLED") | .value] == ["true"])
        and ([$env[] | select(.name == "MATRIX_FUNDED_AI_RUNTIME_ENABLED") | .value] == ["true"])
      ))
      and ([$env[] | select(.name == "AI_FUNDED_BEDROCK_MODEL_IDS") | .value] == [$models])
      and ([$env[] | select(.name == "AI_FUNDED_UPSTREAM_PREFERENCE_VALID_THROUGH") | .value] == (if $valid_through == "" then [] else [$valid_through] end))
      and ([$env[] | select(.name == "AI_FUNDED_UPSTREAM_PREFERENCE_OWNER_IDS")
             | "\(.valueFrom.secretKeyRef.name):\(.valueFrom.secretKeyRef.key)"] == (if $valid_through == "" then [] else [($owner_secret + ":latest")] end))
      and ([$env[] | select(.name == "AI_FUNDED_UPSTREAM_SELECTION_SECRET")
             | "\(.valueFrom.secretKeyRef.name):\(.valueFrom.secretKeyRef.key)"] == [($selection_secret + ":latest")])
      and ([$env[] | select(.name == "POSTHOG_FEATURE_FLAGS_SECURE_API_KEY")
             | "\(.valueFrom.secretKeyRef.name):\(.valueFrom.secretKeyRef.key)"] == [($flag_secret + ":latest")])
      and ([$env[] | select(.name == "POSTHOG_PROJECT_TOKEN")
             | "\(.valueFrom.secretKeyRef.name):\(.valueFrom.secretKeyRef.key)"] == [($project_secret + ":latest")])
    ' <<< "$revision_json" >/dev/null; then
    echo "Deployed funded upstream preference contract is missing or incorrect." >&2
    exit 1
  fi
  exit 0
fi

if [[ -n "$valid_through" ]]; then
  printf ',AI_FUNDED_UPSTREAM_PREFERENCE_OWNER_IDS=ai-funded-upstream-preference-owner-ids%s:latest' "$suffix"
fi
printf ',AI_FUNDED_UPSTREAM_SELECTION_SECRET=ai-funded-upstream-selection-secret%s:latest' "$suffix"
if [[ "$target" == "preview" ]]; then
  printf ',POSTHOG_FEATURE_FLAGS_SECURE_API_KEY=%s:latest,POSTHOG_PROJECT_TOKEN=%s:latest' \
    "$posthog_flag_secret" "$posthog_project_secret"
fi
