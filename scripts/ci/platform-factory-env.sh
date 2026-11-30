#!/usr/bin/env bash
# Software factory (spec 2730) platform credentials. Explicitly enabled with the
# FACTORY_ENABLED GitHub Actions variable; every credential stays in GCP Secret
# Manager (never a GitHub repo secret). Docs: docs/dev/software-factory.md.
set -euo pipefail
mode="${1:-validate}"
enabled="${FACTORY_ENABLED:-false}"
key_version="${FACTORY_LINEAR_TOKEN_ENCRYPTION_KEY_VERSION:-1}"
case "$enabled" in true|false) ;; *) echo "FACTORY_ENABLED must be true or false." >&2; exit 1 ;; esac
if [ "$enabled" = "true" ] && ! [[ "$key_version" =~ ^[1-9][0-9]{0,9}$ ]]; then
  echo "Factory Linear token encryption requires a pinned numeric secret version." >&2; exit 1
fi
bindings=(
  MATRIX_FACTORY_GITHUB_APP_ID=factory-github-app-id:latest
  MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY=factory-github-app-private-key:latest
  MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET=factory-github-webhook-secret:latest
  MATRIX_FACTORY_LINEAR_CLIENT_ID=factory-linear-client-id:latest
  MATRIX_FACTORY_LINEAR_CLIENT_SECRET=factory-linear-client-secret:latest
  MATRIX_FACTORY_LINEAR_WEBHOOK_SECRET=factory-linear-webhook-secret:latest
  "MATRIX_FACTORY_LINEAR_TOKEN_ENCRYPTION_KEY=factory-linear-token-encryption-key:${key_version}"
)
case "$mode" in
  validate) ;;
  secret-bindings)
    if [ "$enabled" = "true" ]; then printf ',%s' "${bindings[@]}"; fi
    ;;
  preflight-secrets)
    if [ "$enabled" = "false" ]; then exit 0; fi
    : "${GCP_PROJECT_ID:?GCP_PROJECT_ID is required}"
    : "${CLOUD_RUN_SERVICE_ACCOUNT:?CLOUD_RUN_SERVICE_ACCOUNT is required}"
    umask 077
    secret_dir="$(mktemp -d)"
    trap 'rm -rf "$secret_dir"' EXIT
    for binding in "${bindings[@]}"; do
      name="${binding%%=*}"
      reference="${binding#*=}"
      secret_name="${reference%%:*}"
      version="${reference##*:}"
      state="$(gcloud secrets versions describe "$version" --secret "$secret_name" --project "$GCP_PROJECT_ID" --format='value(state)')"
      if [ "$state" != "ENABLED" ]; then echo "The factory requires an enabled version for $name." >&2; exit 1; fi
      gcloud secrets versions access "$version" --secret "$secret_name" --project "$GCP_PROJECT_ID" > "$secret_dir/$name"
      if [ ! -s "$secret_dir/$name" ] || [ "$(wc -c < "$secret_dir/$name")" -gt 8192 ]; then
        echo "Factory configuration is invalid for $name." >&2; exit 1
      fi
      accessor="$(gcloud secrets get-iam-policy "$secret_name" --project "$GCP_PROJECT_ID" --flatten='bindings[].members' \
        --filter="bindings.role:roles/secretmanager.secretAccessor AND bindings.members:serviceAccount:${CLOUD_RUN_SERVICE_ACCOUNT}" --format='value(bindings.members)' | head -1)"
      if [ "$accessor" != "serviceAccount:${CLOUD_RUN_SERVICE_ACCOUNT}" ]; then echo "Factory runtime secret access is unavailable for $name." >&2; exit 1; fi
    done
    node - "$secret_dir" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const { createPrivateKey } = require('node:crypto');
class FactoryConfigurationError extends Error {}
try {
  const read = name => fs.readFileSync(path.join(process.argv[2], name), 'utf8').trim();
  if (!/^[0-9]{1,12}$/.test(read('MATRIX_FACTORY_GITHUB_APP_ID'))) throw new FactoryConfigurationError();
  try { createPrivateKey(read('MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY').replace(/\\n/g, '\n')); }
  catch { throw new FactoryConfigurationError(); }
  const webhook = read('MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET');
  if (webhook.length < 20 || webhook.length > 256) throw new FactoryConfigurationError();
  if (!/^[A-Za-z0-9]{8,128}$/.test(read('MATRIX_FACTORY_LINEAR_CLIENT_ID'))) throw new FactoryConfigurationError();
  for (const name of ['MATRIX_FACTORY_LINEAR_CLIENT_SECRET', 'MATRIX_FACTORY_LINEAR_WEBHOOK_SECRET']) {
    const value = read(name);
    if (value.length < 16 || value.length > 512) throw new FactoryConfigurationError();
  }
  const encoded = read('MATRIX_FACTORY_LINEAR_TOKEN_ENCRYPTION_KEY');
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32 || key.toString('base64') !== encoded) throw new FactoryConfigurationError();
} catch (error) {
  const type = error instanceof FactoryConfigurationError ? 'invalid_configuration'
    : error instanceof Error && 'code' in error ? 'file_unavailable'
    : error instanceof Error ? 'unexpected_error' : 'unknown_error';
  process.stderr.write(`Factory secret validation failed (${type}).\n`); process.exit(1);
}
NODE
    ;;
  verify-revision)
    revision="${2:?A reviewed revision is required}"
    : "${GCP_PROJECT_ID:?GCP_PROJECT_ID is required}"
    : "${GCP_REGION:?GCP_REGION is required}"
    revision_file="$(mktemp)"
    trap 'rm -f "$revision_file"' EXIT
    gcloud run revisions describe "$revision" --project "$GCP_PROJECT_ID" --region "$GCP_REGION" --format=json > "$revision_file"
    node - "$revision_file" "$enabled" "${bindings[@]}" <<'NODE'
const fs = require('node:fs');
class FactoryConfigurationError extends Error {}
try {
  const containers = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).spec?.containers;
  if (!Array.isArray(containers) || containers.length !== 1 || !Array.isArray(containers[0].env)) throw new FactoryConfigurationError();
  for (const binding of process.argv.slice(4)) {
    const [name, reference] = binding.split('=');
    const [secret, version] = reference.split(':');
    const matches = containers[0].env.filter(entry => entry.name === name);
    if (process.argv[3] === 'false') { if (matches.length !== 0) throw new FactoryConfigurationError(); }
    else if (matches.length !== 1 || matches[0].value !== undefined
      || matches[0].valueFrom?.secretKeyRef?.name !== secret || String(matches[0].valueFrom?.secretKeyRef?.key) !== version) throw new FactoryConfigurationError();
  }
} catch (error) {
  const type = error instanceof FactoryConfigurationError ? 'invalid_configuration'
    : error instanceof SyntaxError ? 'invalid_json'
    : error instanceof Error && 'code' in error ? 'file_unavailable'
    : error instanceof Error ? 'unexpected_error' : 'unknown_error';
  process.stderr.write(`Factory revision validation failed (${type}).\n`); process.exit(1);
}
NODE
    ;;
  *) echo "Unknown factory deployment mode." >&2; exit 1 ;;
esac
