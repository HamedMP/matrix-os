#!/usr/bin/env bash
# App Store purchases (spec 2796): off unless APP_STORE_PURCHASES_ENABLED is exactly 'true'.
# The In-App Purchase key, key ID, issuer ID and sandbox allowlist are Secret Manager secrets at
# pinned versions. Only the switch and the version numbers are GitHub variables, because the
# repository is public and the job's environment is printed in its logs. Never print a value.
# APP_STORE_ALLOW_XCODE_ENVIRONMENT is for local platforms only and is never deployed.
set -euo pipefail

mode="${1:-validate}"
fail() { echo "$1" >&2; exit 1; }

# Anything but 'true' is off, matching the platform: no bindings, no checks, no gcloud call.
if [ "${APP_STORE_PURCHASES_ENABLED:-}" != "true" ]; then
  case "$mode" in
    validate|env-bindings|secret-bindings|preflight-secrets|verify-revision) exit 0 ;;
    *) fail "Unknown App Store deployment mode." ;;
  esac
fi

# NAME:secret-name:version-variable
settings=(
  APP_STORE_SERVER_API_KEY:app-store-server-api-key:APP_STORE_SERVER_API_KEY_VERSION
  APP_STORE_SERVER_KEY_ID:app-store-server-key-id:APP_STORE_SERVER_KEY_ID_VERSION
  APP_STORE_ISSUER_ID:app-store-issuer-id:APP_STORE_ISSUER_ID_VERSION
  APP_STORE_SANDBOX_ALLOWLIST:app-store-sandbox-allowlist:APP_STORE_SANDBOX_ALLOWLIST_VERSION
)
# NAME=plain:<value> | NAME=secret:<secret>:<version> | NAME=absent
expected=(APP_STORE_PURCHASES_ENABLED=plain:true)
for setting in "${settings[@]}"; do
  IFS=: read -r name secret version_variable <<< "$setting"
  version="${!version_variable:-}"
  # Every version lands in a ','-delimited gcloud list, so it must be a plain pinned number.
  [[ "$version" =~ ^[1-9][0-9]{0,9}$ ]] ||
    fail "App Store purchases need $version_variable set to a pinned version number of the Secret Manager secret $secret ($name)."
  expected+=("$name=secret:$secret:$version")
done
expected+=(APP_STORE_ALLOW_XCODE_ENVIRONMENT=absent)

case "$mode" in
  validate) ;;
  env-bindings) printf '|%s' "APP_STORE_PURCHASES_ENABLED=true" ;;
  secret-bindings)
    for entry in "${expected[@]}"; do
      name="${entry%%=*}"; spec="${entry#*=}"
      if [[ "$spec" == secret:* ]]; then printf ',%s=%s' "$name" "${spec#secret:}"; fi
    done
    ;;
  preflight-secrets)
    : "${GCP_PROJECT_ID:?GCP_PROJECT_ID is required}"
    : "${CLOUD_RUN_SERVICE_ACCOUNT:?CLOUD_RUN_SERVICE_ACCOUNT is required}"
    umask 077
    secret_dir="$(mktemp -d)"
    trap 'rm -rf "$secret_dir"' EXIT
    accessor_member="serviceAccount:${CLOUD_RUN_SERVICE_ACCOUNT}"
    # Malformed or unreadable IAM metadata is an error, not absent access.
    validate_access_policy() {
      jq -e '
        type == "object" and ((.bindings // []) | type == "array") and
        all(.bindings[]?; type == "object" and (.role | type == "string") and
          (.members | type == "array") and all(.members[]; type == "string"))
      ' <<< "$1" >/dev/null 2>&1 || fail "$2"
    }
    has_unconditional_accessor() {
      jq -e --arg member "$accessor_member" '
        any(.bindings[]?; .role == "roles/secretmanager.secretAccessor" and .condition == null and
          any(.members[]?; . == $member))
      ' <<< "$1" >/dev/null
    }
    project_policy=""
    for entry in "${expected[@]}"; do
      name="${entry%%=*}"; spec="${entry#*=}"
      [[ "$spec" == secret:* ]] || continue
      reference="${spec#secret:}"
      secret="${reference%%:*}"
      version="${reference##*:}"
      state="$(gcloud secrets versions describe "$version" --secret "$secret" --project "$GCP_PROJECT_ID" --format='value(state)')" ||
        fail "App Store purchases need version $version of the Secret Manager secret $secret ($name)."
      [ "$state" = "ENABLED" ] ||
        fail "App Store purchases need version $version of the Secret Manager secret $secret ($name) to be enabled."
      gcloud secrets versions access "$version" --secret "$secret" --project "$GCP_PROJECT_ID" > "$secret_dir/$name" ||
        fail "App Store purchases cannot read version $version of the Secret Manager secret $secret ($name)."
      # Access is a grant on this secret or an inherited project grant; conditional grants never count.
      secret_policy="$(gcloud secrets get-iam-policy "$secret" --project "$GCP_PROJECT_ID" --format=json --quiet)" ||
        fail "App Store purchases cannot read the access policy of the Secret Manager secret $secret ($name)."
      validate_access_policy "$secret_policy" "The access policy of the Secret Manager secret $secret ($name) is unreadable."
      if has_unconditional_accessor "$secret_policy"; then continue; fi
      if [ -z "$project_policy" ]; then
        project_policy="$(gcloud projects get-iam-policy "$GCP_PROJECT_ID" --format=json --quiet)" ||
          fail "App Store purchases cannot read the project access policy."
        validate_access_policy "$project_policy" "The project access policy is unreadable."
      fi
      has_unconditional_accessor "$project_policy" ||
        fail "The Cloud Run runtime identity cannot read the Secret Manager secret $secret ($name)."
    done
    # The platform's startup rules (packages/platform/src/app-store/config.ts), checked here so a
    # bad value stops the deploy before the image is built. Prints secret names only.
    node - "$secret_dir" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const { createPrivateKey } = require('node:crypto');
const secrets = {
  APP_STORE_SERVER_API_KEY: 'app-store-server-api-key',
  APP_STORE_SERVER_KEY_ID: 'app-store-server-key-id',
  APP_STORE_ISSUER_ID: 'app-store-issuer-id',
  APP_STORE_SANDBOX_ALLOWLIST: 'app-store-sandbox-allowlist',
};
const isEcKey = (raw) => {
  try {
    return createPrivateKey(raw.replace(/\\n/g, '\n').trim()).asymmetricKeyType === 'ec';
  } catch (error) {
    if (error instanceof Error) return false;
    throw error;
  }
};
const rules = {
  APP_STORE_SERVER_API_KEY: (raw) => raw.length >= 1 && raw.length <= 4096 && isEcKey(raw),
  APP_STORE_SERVER_KEY_ID: (raw) => /^[A-Z0-9]{10}$/.test(raw),
  APP_STORE_ISSUER_ID: (raw) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw),
  APP_STORE_SANDBOX_ALLOWLIST: (raw) => {
    const ids = raw.split(',').map((entry) => entry.trim()).filter(Boolean);
    return raw.length <= 4096 && ids.length <= 50 && ids.every((id) => /^user_[A-Za-z0-9_]{1,64}$/.test(id));
  },
};
const invalid = [];
for (const [name, valid] of Object.entries(rules)) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(process.argv[2], name), 'utf8');
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    invalid.push(name);
    continue;
  }
  if (!valid(raw)) invalid.push(name);
}
for (const name of invalid) {
  process.stderr.write(`App Store purchases: the Secret Manager secret ${secrets[name]} (${name}) does not hold a valid value.\n`);
}
if (invalid.length > 0) process.exit(1);
NODE
    ;;
  verify-revision)
    revision="${2:?A reviewed revision is required}"
    : "${GCP_PROJECT_ID:?GCP_PROJECT_ID is required}"
    : "${GCP_REGION:?GCP_REGION is required}"
    revision_file="$(mktemp)"
    trap 'rm -f "$revision_file"' EXIT
    gcloud run revisions describe "$revision" --project "$GCP_PROJECT_ID" --region "$GCP_REGION" --format=json > "$revision_file"
    node - "$revision_file" "${expected[@]}" <<'NODE'
const fs = require('node:fs');
class AppStoreConfigurationError extends Error {}
try {
  const containers = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).spec?.containers;
  if (!Array.isArray(containers) || containers.length !== 1 || !Array.isArray(containers[0].env)) {
    throw new AppStoreConfigurationError('the revision has no single container environment');
  }
  for (const entry of process.argv.slice(3)) {
    const separator = entry.indexOf('=');
    const name = entry.slice(0, separator);
    const spec = entry.slice(separator + 1);
    const matches = containers[0].env.filter((item) => item.name === name);
    if (spec === 'absent') {
      if (matches.length !== 0) throw new AppStoreConfigurationError(`${name} must not be set`);
      continue;
    }
    if (matches.length !== 1) throw new AppStoreConfigurationError(`${name} must be set exactly once`);
    const [match] = matches;
    if (spec.startsWith('plain:')) {
      if (match.value !== spec.slice('plain:'.length) || match.valueFrom !== undefined) {
        throw new AppStoreConfigurationError(`${name} has the wrong value`);
      }
    } else {
      const [, secret, version] = spec.split(':');
      if (match.value !== undefined || match.valueFrom?.secretKeyRef?.name !== secret
        || String(match.valueFrom?.secretKeyRef?.key) !== version) {
        throw new AppStoreConfigurationError(`${name} must come from ${secret} version ${version}`);
      }
    }
  }
} catch (error) {
  const reason = error instanceof AppStoreConfigurationError ? error.message
    : error instanceof SyntaxError ? 'invalid revision JSON'
    : error instanceof Error && 'code' in error ? 'revision file unavailable'
    : 'unexpected error';
  process.stderr.write(`App Store revision validation failed: ${reason}.\n`);
  process.exit(1);
}
NODE
    ;;
  *) fail "Unknown App Store deployment mode." ;;
esac
