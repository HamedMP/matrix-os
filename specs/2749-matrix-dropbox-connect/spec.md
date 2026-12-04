# Matrix-managed Dropbox Connect Apps

A Matrix owner can authorize Dropbox and use the existing Connect Apps actions with a Matrix-managed credential. The Dropbox API response keeps its original metadata, cursor, and `has_more` fields. The rollout uses owner-scoped OAuth and Pipedream retirement flags.

| Action | Dropbox request | Authority |
| --- | --- | --- |
| `list_files` | `POST /2/files/list_folder` with the account root path `""` and limit 100 | Owner or installed app with an exact Dropbox account binding |
| `list_files_continue` | `POST /2/files/list_folder/continue` with the returned cursor | Same read authority |
| `create_folder` | `POST /2/files/create_folder_v2` with the approved Dropbox path and `autorename: false` | Core with one-use owner approval |

Matrix binds each encrypted grant to the owner, connection, and stable Dropbox account ID. Consent uses expiring one-use state, browser binding, and PKCE. The OAuth app requests `account_info.read`, `files.metadata.read`, and `files.content.write` with offline access. Refresh checks the Dropbox account again. Disconnect revokes the Dropbox grant and retains retryable local state if Dropbox cannot confirm revocation. Retired Pipedream accounts stay eligible for explicit cleanup.

## Matrix route authorization

Paths below share the `/api/integrations` prefix.

| Route | Authorization and validation |
| --- | --- |
| `POST /connect` | Authenticated Matrix owner with Dropbox consent enabled. The shared router limits and validates the request. The runtime validates the service, account label, and optional registered native return target. |
| `GET /dropbox/oauth/authorize` | The same Matrix owner and one unexpired state issued for Dropbox. Require exactly one state parameter and set the signed Secure, HttpOnly, SameSite=Lax browser proof for ten minutes. |
| `GET /dropbox/oauth/callback` | Public exact GET route on the Matrix app origin. Require one code or provider error, single-use state, and matching browser proof. Exchange the code using the original PKCE verifier. Recheck owner eligibility and account deletion admission before persisting a grant. |
| `GET /`, `GET /:id/status`, `POST /:id/refresh`, `DELETE /:id` | The authenticated owner and exact saved connection. Validate connection IDs and enforce owner and service binding during refresh and removal. Disconnect remains available for retired legacy accounts. |
| `POST /read-call`, `POST /call`, Matrix Core | Validate the action ID, action-specific input, and exact saved owner and account. Installed apps may read through a scoped grant for the bound account. Writes consume the existing exact-action approval and recheck the grant revision before dispatch. |

## Startup, limits, and recovery

- Platform loads the Dropbox app configuration and dedicated encryption key through Connect Apps startup. The callback must match the configured Matrix app origin. Startup initializes the shared Postgres integration store, then mounts the Gateway OAuth and action handlers on Platform. Per-owner PostHog evaluation gates consent and retirement. Shutdown closes the Workspace runtime before closing its owned database.
- Provider requests use fixed Dropbox HTTPS origins, reject redirects, and have a ten-second deadline. Token and identity responses are capped at 64 KiB, parsed provider errors at 8 KiB, and action responses at 1 MiB. Listing begins with a 100-item limit and accepts a validated continuation cursor. Route errors return generic messages.
- Postgres stores encrypted, owner-bound state for ten minutes and atomically consumes it before exchange. Pending attempts per owner are bounded and expired attempts are removed. A failed or canceled consent preserves the previous grant. If a process stops after exchanging a code and before persisting a grant, the owner starts a new consent attempt and can remove a leftover authorization in Dropbox.
- The shared store fences refresh and disconnect with revision checks and 30-second leases. It makes provider requests outside database transactions. A failed revocation retains a retryable grant and keeps it unavailable for actions. After the lease expires, a new attempt can retry cleanup. A timed-out folder creation may have succeeded upstream. Confirm the provider state before a new approved attempt.

## Live validation prerequisites

Register a scoped **Full Dropbox** app so the root matches the prior connection's file visibility. Register the exact Matrix callback `/api/integrations/dropbox/oauth/callback` on the Matrix app origin. Configure `DROPBOX_CONNECT_OAUTH_CLIENT_ID`, `DROPBOX_CONNECT_OAUTH_CLIENT_SECRET`, `DROPBOX_CONNECT_OAUTH_CALLBACK_URL`, and a separate 32-byte `DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY`. Enable `dropbox-connect-matrix-oauth` for the designated test owner. Run consent, root list and continuation, one approved folder creation, refresh, and disconnect with a test Dropbox account. Verify explicit cleanup of a legacy connection with `dropbox-connect-pipedream-retired` enabled for that owner.

- [Dropbox authorization](https://docs.dropboxapi.com/dropbox-api/docs/get-started/authorization)
- [Dropbox token revocation](https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/auth/token-revoke)
- [Dropbox files SDK reference](https://dropbox.github.io/dropbox-sdk-js/Dropbox.html)
