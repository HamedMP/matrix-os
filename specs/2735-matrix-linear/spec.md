# Connect Linear directly to Matrix

Connect Apps owners can authorize Linear, import selected data, run existing actions, and disconnect without Pipedream. The grant belongs to the Matrix owner who authorized a specific Linear workspace and user. This change covers the personal Connect Apps integration used by Settings, Chat, scoped reads, Gallery imports, and Matrix Core.

Maintain all nine actions. The five reads are `viewer`, `list_teams`, `list_projects`, `list_workflow_states`, and `list_issues`. The four writes are `create_issue`, `update_issue`, `comment_issue`, and `create_workflow_state`. Preserve the existing action risk, account selection, input, and GraphQL result contracts. Linear enforces the user's team permissions, including permission to manage the team's issue statuses.

## Consent and authority

| Operation | Authority |
| --- | --- |
| Start consent and open the authorization page | The same authenticated Matrix owner. Linear's user actor grants read and write scopes with S256 PKCE. |
| Complete consent | The exact callback accepts a one-use, expiring state and an HTTP-only browser cookie. The returned Linear workspace and user together identify the grant. |
| Call an action | The current owner and exact saved connection must match. Scoped reads and Gallery imports deny writes. Writes pass through existing product approval rules and require the current Linear write scope. |
| Refresh | One per-connection lease fences rotating refresh tokens. Scope removal applies to the next action. |
| Disconnect or owner deletion | An owned grant is fenced first, then revoked before deleting its connection record. The owner may explicitly disconnect a legacy grant after retirement. |

Different workspaces can use the same Linear email. Reconnecting the same workspace and user preserves the Matrix connection ID. Connecting another workspace creates a separate record. Keep existing installation permissions and allow the owner to select a replacement for saved legacy connections. Credentials are encrypted in platform Postgres. Consent and token expiry, API responses, and provider requests are bounded.

## Reconnect and cleanup

Linear identifies the workspace after it issues credentials. A 30-second database lease serializes token exchange for one Matrix owner. Before exchange, check for outstanding rotation, revocation, a full cleanup queue or a changed OAuth client. Existing unexpired grants remain readable. A rejected callback requires fresh consent.

The replacement transaction preserves up to eight encrypted previous grants per connection. After commit, retire distinct previous refresh tokens. Retry pending cleanup on reconnect or explicit disconnect. Keep a failed disconnect fenced until cleanup succeeds. A crashed exchange lease expires, and a stale callback cannot release a newer lease.

## Issued grants before commit

Before validating scope or asking for an identity, seal the returned token pair in the owner’s exchange lease. Only revocation may consume this record. A successful connection clears it in the same transaction. A failed callback preserves any active refresh token and defers a shared access token to the connection’s removal queue. Retire a distinct grant immediately with a separate deadline.

A Linear refresh reserves the connection before dispatch. Store the returned pair encrypted, expired, and without scopes before validating the response. A successful promotion under the same revision restores only validated scopes. A rejected or interrupted promotion leaves the new pair available for disconnect, owner deletion or retirement during a fresh consent. A local refusal, an explicit OAuth rejection such as `invalid_client`, or HTTP 429 on the first attempt releases the lease without a replay. Expire a rejected `invalid_grant` for fresh consent. A refusal after an ambiguous attempt cannot resolve that earlier attempt.

A lost response can hide a completed rotation. Follow [Linear's 30-minute recovery rule](https://linear.app/developers/oauth-2-0-authentication). Start the clock at the original dispatch lease. Replay the same refresh token once after an ambiguous result, including a timeout or 5xx, only while the same owner, connection and revision have time for the request. Never retry an authorization code or a user action. Once a pair arrives, retry receipt storage locally before asking the provider again.

If uncertainty remains, expire dispatch. A later explicit refresh, consent, disconnect or account deletion may claim one idle rotation within the original window. The upgrade derives this deadline from the prior 30-second lease. Retries and restarts never extend it. Disconnect and deletion can revoke a recovered pair even without read scope and never reactivate it.

After the window and any active lease end, fresh consent, disconnect or deletion can retire the old revision without an operator. Keep the previous credential only for cleanup. Never replay or dispatch it. Revoke all known grants and keep genuine revoke failures retryable. A lost replacement may still exist at Linear. Disconnect returns `providerRevocation: "unconfirmed"` in this case. Check authorized applications in Linear and revoke any remaining grant there. Check pending rotations, earlier grants and outstanding exchanges before rollback.

One uncommitted pair per owner can survive a provider outage. Retry on the next consent, refresh, disconnect or account removal. Refuse another exchange while cleanup is unavailable. In-flight exchanges block owner erasure even if no connection was saved. No provider call holds a database transaction. A lost provider reply or a crash before durable receipt still requires a manual provider check.

## Rollout

The connection transaction maintains separate keyed references for access and refresh tokens. Cleanup checks for overlap without fetching another owner’s credentials. A matching refresh token stays with the active owner. An access-only overlap or an unreadable legacy grant pauses uncertain cleanup. Repair the affected credential or key and restart to retry indexing. A failed disconnect leaves the selected connection fenced.

Drain old callback, refresh and disconnect writers before starting this version. Startup rebuilds missing references and reconciles changed revisions in batches of 32, including rotations by a previous build. Resolve pending exchanges and prior-grant queues before rollback.

Use a dedicated Linear OAuth app with the exact `/api/integrations/linear/oauth/callback` path at the Matrix app origin. Install `LINEAR_OAUTH_CLIENT_ID`, `LINEAR_OAUTH_CLIENT_SECRET`, `LINEAR_OAUTH_CALLBACK_URL`, and a separate 32-byte `LINEAR_CREDENTIAL_ENCRYPTION_KEY` on Platform. Both owner-scoped flags default off.

Apply the additive migration before enabling Linear. Drain old callback and disconnect handlers before cutover. Disconnect existing grants with the original client before changing the OAuth client ID. Before rolling back to a build without retirement support, stop new consents and drain pending revocations with the current build.

1. Enable `linear-matrix-oauth` for staff. Verify from the supported shells that a staff owner can select the intended workspace, read, import, approve a write, and disconnect. Verify workflow state creation with an owner who can manage the test team's settings.
2. Invite affected owners to connect their workspace through Matrix while the legacy connection remains selectable. Saved legacy actions remain pinned to their original connection ID until their owner selects another.
3. Enable `linear-pipedream-retired` for the verified cohort. Hide retired connections from action selection and block linear legacy dispatch, refresh, and import. Retain the owner's ability to revoke the existing Pipedream grant.
4. Repeat with Pipedream credentials absent once legacy grants in scope have been cleared. The shared Pipedream runtime can be removed after the other connectors complete retirement.

## Public documentation

Before rollout, open a separate PR in `FinnaAI/matrix-os-site` under `content/docs/` to document Linear consent, workspace selection, reconnecting saved actions, and the behavior after Pipedream retirement. Link the public docs PR from the rollout ticket.

Protocol references are the [Linear OAuth guide](https://linear.app/developers/oauth-2-0-authentication) and the [published API schema](https://github.com/linear/linear/blob/master/packages/sdk/src/schema.graphql).
