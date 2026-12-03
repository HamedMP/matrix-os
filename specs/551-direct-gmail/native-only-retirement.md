# Gmail without Pipedream

## Owner journey

An eligible pilot owner can connect, read, and use approved Gmail actions when the platform has no Pipedream installation. Settings offers Matrix consent in that environment. An account reconnected through Matrix receives its own Matrix grant. A label match never transfers execution from a legacy account to that grant.

The `gmail-legacy-connector-retired` flag can retire the legacy Gmail path for selected eligible owners while retaining Pipedream for other services. Set it only for reviewed pilot owners prepared to reconnect. The server requires the installed native capability, current pilot eligibility, and an affirmative result from the shared server-side flag evaluator. An unset, unknown, or off flag retains the mixed-runtime behavior. Once the legacy client is absent, configuration alone prevents any legacy calls. An owner with a legacy Gmail account can still explicitly revoke it through Settings while the legacy connection remains reachable. Turning off or removing the native pilot eligibility keeps stored native grants revocable. The pilot allowlist, processing approvals, verified consumer routes, Google verification, and CASA requirements continue to apply.

## Authorization and operational boundaries

| Surface | Required authority |
| --- | --- |
| Connection options, connect, inventory, and sync | Verified Matrix owner. Native consent requires the existing Gmail capability and immutable pilot identity. |
| Google consent callback | Exact callback URL, single-use state, PKCE, and browser proof from the authenticated initiator. Account deletion admission fences the final write. |
| Call and scoped read | Existing owner and stored account selection, action schema, processing admission and write approvals. Native Gmail follows the qualified Chat path and does not gain access through the legacy Core MCP adapter. |
| Refresh and disconnect | Verified owner and exact saved account. Native refresh preserves authorization checks. Revocation uses the saved connection method and needs provider confirmation before removing the Matrix row. |
| Legacy callbacks | Existing authenticated webhook and receipt checks. Callback events never choose an owner with unverified request data. |

Platform opens the integration database for installed Gmail independently from legacy settings. It loads the Pipedream SDK only for an installed legacy connector. The signed VPS proxy, verified browser identity, process admission, credential store and Google transport retain their existing roles. The transport chosen for action execution follows the persisted account marker, while legacy account discovery and mutations require an installed legacy client. Native-only sync returns owner inventory without contacting Pipedream. A legacy grant remains recorded if its provider cannot confirm cleanup. New access retains existing body, grant, timeout and streamed response limits. OAuth state, credential leases, account deletion, and usage settlement retain their existing transaction and revision fences. Errors remain coarse.

During staged retirement or when the legacy client is absent, the owner sees each legacy Gmail row as requiring reconnect. Legacy reads, actions, refresh, explicit connect, and Core execution stop. Account sync and verified callbacks do not add newly authorized legacy grants. A callback issued before retirement may still finish at the provider without creating an actionable Matrix row. The owner can revoke that grant with the former provider. Already-dispatched requests finish within their existing deadlines. Stored legacy grants are not automatically revoked by a flag change.

## External Matrix Core MCP

Native Gmail remains unavailable on external `/mcp`. The [external Core adapter](../../packages/platform/src/mcp-core-tools.ts) receives a verified owner and OAuth client ID with `harness: null`. Core's existing owner approval binds a write to that client, connection, tool and arguments. Reads can run without that approval. The [Connect Apps adapter](../../packages/gateway/src/integrations/custom-mcp/core-connected-apps.ts) receives the owner, account, action, arguments and cancellation signal at dispatch. Those inputs lack the receiving model, endpoint, credential generation, downstream recipients and retained-copy controls. The existing [Gmail processing gate](provider-data-api.md) requires an attested run, a matching reviewed route and separate owner consent, with exact request binding and rechecks before sending and releasing data.

Before retiring external Core Gmail for an owner who uses it, qualify an exact client path or agree with that owner on a qualified Chat workflow. Qualification requires a server-attested recipient chain and run lifetime, a reviewed processor profile and deletion evidence, and affirmative consent for the exact account, recipient, purpose and data kinds. Keep the existing per-write approval. Test that unknown clients and stale or changed attestations make zero Gmail calls, that revocation during dispatch suppresses data release, and that replay cannot repeat a write. Demonstrate retention and deletion on the exact candidate using synthetic mail before rollout. See [Google Workspace user data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy), [Gmail restricted scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), [live Chat validation](https://linear.app/matrix-os/issue/ENG-637/check-gmail-in-chat-on-a-live-computer-and-fix-the-remaining-bugs), and [verification and CASA](https://linear.app/matrix-os/issue/ENG-638/confirm-what-is-left-for-google-verification-and-casa).

## Checks and rollout

Exercise consent, signed scoped reads, approved writes, refresh, disconnect, deletion cleanup, and a denied foreign owner on the actual local route path with no Pipedream SDK instance. Run the existing mixed-mode regressions to preserve old access while the replacement is being rolled out. Verify Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile on a reviewed test runtime before release. Ask the Gmail pilot owner and integration maintainers to review reconnect and legacy cleanup. Update the public Gmail help in a separate `FinnaAI/matrix-os-site` PR when the approved rollout supports the new behavior.

The shared platform startup file receives composition only. Extract the integration bootstrap and its shutdown ownership into a focused module before adding another provider runtime to that file.
