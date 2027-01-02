# Matrix-owned Google Docs

Owners can connect Google Docs in Connect Apps and use the existing
`get_document`, `create_document`, and `batch_update_document` actions through
Matrix-owned consent. Keep the `google_docs` service ID, account selection,
action parameters, response bodies, and existing approval for both writes.
Owners can reconnect and explicitly disconnect their previous grant.

## Security and wiring

| Surface | Required authority |
| --- | --- |
| Connect, list, rename, refresh, disconnect | Authenticated Matrix owner of the selected account |
| OAuth authorization | Authenticated owner of the pending consent |
| OAuth callback | Single-use state, browser proof, PKCE, and verified Google identity |
| Chat, Matrix Core and installed-app actions | Existing surface authority and write approval where required, plus the selected Matrix grant and Google document permissions |
| Shared app preview | Owner Google grants stay private |

The platform uses the existing Workspace startup and credentials store. It
registers a Docs adapter when the dedicated Google Cloud project's
`GOOGLE_DOCS_OAUTH_CLIENT_ID` and `GOOGLE_DOCS_OAUTH_CLIENT_SECRET` are configured
with the Workspace callback and encryption key. The Docs API receives only the
selected credential and the existing action payload. The verifier requests
OpenID and email for account identity, plus the sensitive
`https://www.googleapis.com/auth/documents` scope. The three existing actions
include reading and editing accessible documents by ID without a file-picker
step. A Docs-only scope preserves that behavior without a grant to other
Drive file types. Use the existing Workspace provider binding and store secrets
encrypted with the existing owner and connection association. A dedicated
project separates revocation from the other Google connectors.

After a preview owner reconnects, `google-docs-pipedream-retired` stops legacy
dispatch and imports for that owner. This requires installed credentials and
`google-docs-matrix-oauth`. Both flags default to off. Explicit disconnect
continues to revoke either grant with its own provider. The additive
credential-table migration preserves existing Google Drive and Calendar rows
and revocation leases.

Validate action parameters against the production registry and send only fixed
Docs API routes. Bound the request body and streamed JSON response with the
existing integration budgets. Block redirects and redact provider error
bodies. The provider has a ten-second deadline. Caller cancellation can stop
admission, and a dispatched write runs to the provider deadline without retry.
Account and credential revision are checked immediately before dispatch.
Existing OAuth state expiration and revocation claims govern retries and
recovery. The adapter creates no files.

## Acceptance

| Journey | Completion and evidence |
| --- | --- |
| Connect from Web Canvas, Web Desktop, Electron Desktop, Web Mobile and Native Mobile | A reviewed owner finishes consent, then sees the connected Docs account. Capture each affected surface in the live preview, including explicit disconnect. |
| Use an existing Google document in Chat, Matrix Core or an installed app | The selected grant returns the full bounded document or the original write result. A missing grant, wrong owner, or write attempted through a read-only surface produces no Google operation. |
| Migrate a Docs connection | Disabled rollout retains legacy access. After reconnect and retirement, the old grant needs reconnection or explicit revocation. Existing Drive and Calendar grants and in-progress revocation claims continue to work. |
| Google interruption | A denied, malformed, or oversized response surfaces a safe error. Retrying an uncertain mutation requires a new action. |

Run the local startup, OAuth and action route, Workspace storage upgrade, and
existing approval suites. Use an approved Google OAuth test project and
synthetic documents for live verification. Ask Connect Apps owners to review
the Docs grant, reconnect, and cleanup journey before rollout. Update the
public integration guide in a separate `FinnaAI/matrix-os-site` documentation PR.

See Google's [Docs OAuth scopes](https://developers.google.com/workspace/docs/api/auth),
[Docs API methods](https://developers.google.com/workspace/docs/api/reference/rest),
and [OAuth revocation rules](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke).
