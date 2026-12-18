#!/usr/bin/env bash
# Only render references to installed regional OAuth clients. Never read the secret.
set -euo pipefail
env_bindings=""
secret_bindings=""
for region in US EU; do
  id_key="POSTHOG_REST_${region}_CLIENT_ID"
  version_key="POSTHOG_REST_${region}_CLIENT_SECRET_VERSION"
  id="${!id_key:-}"
  version="${!version_key:-}"
  if [ -z "$id$version" ]; then continue; fi
  if ! [[ "$id" =~ ^[a-zA-Z0-9_-]+$ && "$version" =~ ^[1-9][0-9]*$ ]]; then
    echo "PostHog $region requires a valid OAuth client ID and a pinned secret version." >&2
    exit 1
  fi
  slug=us
  if [ "$region" = EU ]; then slug=eu; fi
  env_bindings+="|$id_key=$id"
  secret_bindings+=",POSTHOG_REST_${region}_CLIENT_SECRET=posthog-rest-$slug-client-secret:$version"
done
case "${1:-validate}" in
  validate) ;;
  env-bindings) printf '%s' "$env_bindings" ;;
  secret-bindings) printf '%s' "$secret_bindings" ;;
  *) exit 1 ;;
esac
