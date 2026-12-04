# Matrix-owned Airtable Connect Apps

Airtable owners can grant Matrix access to selected bases and workspaces, select the exact Airtable connection, and continue using `list_bases`, `list_tables`, `list_records`, `create_record`, and `update_record`. Connect Apps uses Airtable's REST endpoints and preserves their cursor, schema, and single-record response contracts. The existing remote MCP preset remains available for its tool contracts. [Web API](https://airtable.com/developers/web/api/introduction) · [MCP tools](https://airtable.com/developers/agents/mcp/tools)

The registered Matrix app requires `schema.bases:read`, `data.records:read`, `data.records:write`, and `user.email:read` for account display. Airtable enforces both OAuth scope and current access to the selected base. Store each authorization independently because one Airtable user can authorize separate sets of bases. Verify the provider user ID and scopes when exchanging and refreshing, keep the same Matrix connection ID through rotation, and bind every scoped call to its owner and selected connection. [OAuth reference](https://airtable.com/developers/web/api/oauth-reference) · [Get user info](https://airtable.com/developers/web/api/get-user-id-scopes)

| Path | Authority |
| --- | --- |
| Connect Apps and Airtable browser launcher | Signed-in Matrix owner, one-use state with PKCE and browser proof |
| Airtable GET callback | Exact allowlisted callback path, one-use browser-bound state, eligibility rechecked and account deletion admission before persistence |
| Catalog, read, and refresh | Existing owner and app/runtime gates, selected provider grant |
| Core write | Existing approval bound to the owner, caller, connection, and exact arguments |
| Disconnect and account deletion | Owner-scoped deletion of the encrypted local credential and connection, fenced against concurrent refresh |

The platform uses `AIRTABLE_OAUTH_CLIENT_ID`, `AIRTABLE_OAUTH_CLIENT_SECRET`, `AIRTABLE_OAUTH_CALLBACK_URL` (the Matrix application origin with `/api/integrations/airtable/oauth/callback`), and a distinct `AIRTABLE_CREDENTIAL_ENCRYPTION_KEY`. Enable `airtable-matrix-oauth` per owner only after installing the app configuration. A separate `airtable-pipedream-retired` gate blocks legacy import, refresh, and execution for those owners while preserving explicit retryable legacy cleanup. Both flags default off.

## Startup and error handling

Platform startup validates the complete Airtable configuration, including the exact browser callback and distinct credential key. It passes the validated configuration and owner gates to `createConfiguredGoogleWorkspace`, which registers the Airtable OAuth and action adapters and migrates the shared credential store before mounting the integration routes. Connect Apps and Core use that same runtime. Native Airtable consent stays disabled when configuration is absent or the owner gate is off.

Browser consent and callback failures return a generic connection error. Integration actions use the shared client error mapping and expose only safe failure messages. Server logs identify the failing operation and error type without recording tokens, credentials, or raw provider response bodies.

## Credential lifecycle and verification

The shared store provides limited-lifetime encrypted consent and a revision-fenced refresh lease. Airtable rotates both tokens on refresh. If a rotation outcome or returning identity is uncertain, expire the local grant and request fresh consent. Calls use bounded bodies and deadlines, fixed Airtable hosts, existing per-action schemas, and no redirect following. Approved writes preserve the existing provider dispatch fence and report the provider outcome without retrying a possible duplicate. Matrix disconnect removes its ability to use the OAuth grant. Airtable documents owner or admin revocation in its own settings and does not provide API revocation of OAuth refresh tokens. [OAuth authorization and revocation](https://support.airtable.com/articles/6811769763-third-party-integrations-via-oauth-overview)

The local fixture exercises the real Connect Apps, Core approval, and credential store paths with simulated Airtable responses. Before rollout, register and allowlist the dedicated OAuth app, walk through Airtable's base picker, check both scoped grants and provider-side revocation, and record consent and disconnect on Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile. Share the spec with integration maintainers and Airtable users for review before rollout, and update the public Connect Apps guide in the site repository.
