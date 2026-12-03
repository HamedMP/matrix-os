# Matrix-owned Figma and PostHog connections

[ENG-91](https://linear.app/matrix-os/issue/ENG-91/validate-launch-integrations-end-to-end)

Matrix owns sign-in, credential storage, and tool execution for Figma and PostHog. Their settings, account diagnostics, and tools work without reaching Pipedream. Other apps keep their existing connection methods. Integration maintainers and users of the existing connections should review the reconnect experience and tool parity.

## User journey

- A user opens Connect Apps and sees one Figma entry and one PostHog entry. On an eligible personal computer, each opens provider consent and shows the direct account after return. A shared preview explains the personal connection restriction.
- Existing users can identify a legacy Figma or PostHog account and reconnect with the provider. Legacy credentials stay with the old provider until disconnected. New connects and reconnects use Matrix-owned credentials. After the rollout, legacy rows cannot authorize tool calls.
- PostHog retains managed scope checks for event queries and saved insights. Connect Apps and Matrix Core use the same bounded actions and pin analytics requests to the selected project. Core writes require approval for the connection revision and exact arguments. Figma preserves file and node reads and comment reads and writes through the REST API. Writes require the existing Matrix approval path and a provider grant.
- A user can refresh account status and disconnect. Missing or revoked credentials require explicit reconnection. Both apps use icons hosted by Matrix or the provider.

## Saved PostHog calls

Reconnect to the intended PostHog account and region. Save the new connection ID with general calls or save the account snapshot with scoped reads. Remove the old REST `region` parameter after confirming the OAuth account's region. Project-specific calls require the saved project ID. The gateway accepts the six existing action names on an explicitly rebound request. `update_insight` reaches `update_insight_metadata` with the same name and description. Core callers select the new OAuth service in Core discovery and obtain a fresh approval for an update.

The native `list_insights` supports `limit` and `offset`. `list_projects` lists authorized projects in the current PostHog organization and takes no REST pagination parameters. PostHog's native insight descriptions are limited to 400 characters. Caller parameters and provider results follow the [PostHog MCP contract](https://posthog.com/docs/model-context-protocol/tools).

## Verification

| Scenario | Expected result |
| --- | --- |
| Fresh authorize, list, and use a tool | Owner sees the active account and the same actions from Settings and the agent integration layer. No Pipedream credentials or requests are needed for either app. |
| Reconnect a legacy account | User sees the replacement and can disconnect the previous credential. Tools cannot silently fall back to the old account after cutover. |
| Expired token, concurrent refresh, invalid callback, or removal | Refresh is fenced, OAuth state is owner-bound and single-use, and a late callback cannot revive a disconnected account. Errors use safe copy. |
| User explicitly approves an action | Project or file is within the provider-granted account and requested scopes. Denied actions produce no provider write. |
| Shared preview, another owner, or unavailable configuration | Personal connection boundaries hold. Catalog and other eligible connections remain usable. |

Exercise Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile, plus the existing agent integration entry points. Use first-party test accounts for live qualification. Figma public REST OAuth requires provider review. Its remote MCP client approval is separate from the REST app. Update the public Connect Apps guide in the site repository.

## Wiring and security

| Endpoint | Authority and validation |
| --- | --- |
| Integration catalog | Public service metadata only. Entries depend on available connector configuration. |
| Integration inventory, connect, sync, status, and disconnect | Existing owner-authenticated platform routes. Bound request bodies and validated identifiers. Shared previews cannot open personal connections. |
| Scoped read and agent integration call | Existing owner and organization checks. Registry validates action and parameters. Writes also require Matrix and provider approval. |
| Provider OAuth callback | Exact registered HTTPS callback. Exchange a validated code only after claiming expiring, owner-bound state. |

The platform starts Matrix-owned routes independently of legacy Pipedream setup. Managed apps use the encrypted credential store and existing owner-bound dispatch. Provider traffic uses fixed HTTPS endpoints, bounded reads, timeouts, and safe errors. No database transaction spans a provider request. Compare-and-swap claims fence token exchanges, refresh, and disconnect. A failed or expired claim cannot publish an active account. Teardown reuses the owner account-deletion path.


## OAuth deployment

Register the exact platform `MCP_OAUTH_CALLBACK_URL` for the Matrix Figma REST app. Request `file_content:read`, `file_comments:read`, and `file_comments:write`. Cloud Run takes the client ID from `FIGMA_OAUTH_CLIENT_ID` and the credential from the configured version of `figma-oauth-client-secret`. The tagged platform preview uses the separate `FIGMA_PREVIEW_OAUTH_CLIENT_ID` and `figma-oauth-client-secret-preview` bindings. Configure the preview app for the tagged API callback before using a test account. Leave the Figma cutover deployment pending until those bindings and the applicable provider approval are verified.

For Matrix Core, Figma file tools use the stored provider grant under the existing revision-bound tool policies. Posting a comment requires an owner approval for that exact request. No custom MCP projection or remote MCP registration is required for the Figma REST tools.
