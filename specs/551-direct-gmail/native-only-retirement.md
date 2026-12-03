# Gmail without Pipedream

## Owner journey

An eligible pilot owner can connect, read, and use approved Gmail actions when the platform has no Pipedream installation. Settings offers Matrix consent in that environment. An account reconnected through Matrix receives its own Matrix grant. A label match never transfers execution from a legacy account to that grant.

A later rollout can retire the legacy Gmail path for selected eligible owners while retaining Pipedream for other services. An owner with a legacy Gmail account can still explicitly revoke it through Settings while the legacy connection remains reachable. Turning off or removing the native pilot eligibility keeps stored grants revocable. The pilot allowlist, processing approvals, verified consumer routes, Google verification, and CASA requirements continue to apply.

## Authorization and operational boundaries

| Surface | Required authority |
| --- | --- |
| Connection options, connect, inventory, and sync | Verified Matrix owner. Native consent requires the existing Gmail capability and immutable pilot identity. |
| Google consent callback | Exact callback URL, single-use state, PKCE, and browser proof from the authenticated initiator. Account deletion admission fences the final write. |
| Call and scoped read | Existing owner and stored account selection, action schema, processing admission and write approvals. Native Gmail follows the qualified Chat path and does not gain access through the legacy Core MCP adapter. |
| Refresh and disconnect | Verified owner and exact saved account. Native refresh preserves authorization checks. Revocation uses the saved connection method and needs provider confirmation before removing the Matrix row. |
| Legacy callbacks | Existing authenticated webhook and receipt checks. Callback events never choose an owner with unverified request data. |

Platform opens the integration database for installed Gmail independently from legacy settings. It loads the Pipedream SDK only for an installed legacy connector. The signed VPS proxy, verified browser identity, process admission, credential store and Google transport retain their existing roles. The transport chosen for action execution follows the persisted account marker, while legacy account discovery and mutations require an installed legacy client. Native-only sync returns owner inventory without contacting Pipedream. A legacy grant remains recorded if its provider cannot confirm cleanup. New access retains existing body, grant, timeout and streamed response limits. OAuth state, credential leases, account deletion, and usage settlement retain their existing transaction and revision fences. Errors remain coarse.

## Checks and rollout

Exercise consent, signed scoped reads, approved writes, refresh, disconnect, deletion cleanup, and a denied foreign owner on the actual local route path with no Pipedream SDK instance. Run the existing mixed-mode regressions to preserve old access while the replacement is being rolled out. Verify Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile on a reviewed test runtime before release. Ask the Gmail pilot owner and integration maintainers to review reconnect and legacy cleanup. Update the public Gmail help in a separate `FinnaAI/matrix-os-site` PR when the approved rollout supports the new behavior.
