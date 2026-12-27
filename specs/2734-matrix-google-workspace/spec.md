# Matrix-owned Google Workspace connections

## Goal

Connect Google Drive with Matrix-owned Google OAuth and execute the existing Connect Apps actions against Google. Keep the service ID, account labels, approval boundaries, and file limits. Share the consent and credential lifecycle with Google Calendar so each service can keep its own scopes and OAuth client. Google Gmail retains its existing processing admission.

## User journey

- An eligible owner connects Drive from Settings, signs into the same Matrix owner in the browser, and grants the configured Google scopes. The existing connection inventory identifies the new grant and the normal read and approval flows can use it.
- Legacy Drive connections stay usable during qualification. Owners authorize their Google accounts through Matrix and rebind saved tasks to the new connection. An unverified identity never substitutes for the original account in a saved app grant. Once reconnection is verified for an eligible owner, the separate `google-drive-pipedream-retired` flag blocks old grants from dispatch, refresh, or import. The old grants remain visible with reconnect-required status and explicit disconnect.
- Owners can revoke either method. Revocation of the registered Google grant is confirmed before Matrix discards the associated encrypted token. Separate Google Cloud projects keep revocation of one service from affecting other services. A Google subject can connect to one Matrix owner per service because Google revokes the subject’s grant across the whole project.

## Boundaries

| Entry point | Authority and input |
| --- | --- |
| Connect, authorize, inventory, refresh, disconnect | Authenticated Matrix owner, service allowlist, bounded payload, exact connection or consent state |
| Google callback | Exact HTTPS callback, one-use expiry-bound stored state, PKCE verifier, browser-bound authorization proof |
| Read and write actions | Existing owner and exact account binding, validated action parameters, provider scope, existing approval policy |
| Shared Preview | Keep the existing actor-bound Drive metadata exception. Other personal Drive actions require the owner's private runtime. |

The platform's Postgres database owns rows and encrypted credentials. Consent and refresh publish only under the current owner binding. Also apply the existing account-deletion admission and credential cleanup. Google requests use fixed HTTPS origins, reject redirects, and enforce deadlines and streamed response limits. Do not retry writes. File reads keep the current 512 KiB ceiling and file uploads accept up to 8 KiB of text. Safe responses omit provider bodies and credentials.

## Qualification and rollout

Configure `GOOGLE_DRIVE_OAUTH_CLIENT_ID` and `GOOGLE_DRIVE_OAUTH_CLIENT_SECRET`
from Drive’s dedicated Google Cloud project. Register the Matrix app origin’s
exact `/api/integrations/google-workspace/oauth/callback` path as
`GOOGLE_WORKSPACE_OAUTH_CALLBACK_URL`. Use a dedicated 32-byte
`GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY` encoded as base64 or hex. Keep the
client installed while any Matrix-held grant still needs owner or account-deletion
revocation. The `google-drive-matrix-oauth` flag governs use, including during
rollback.

| Scenario | Expected result |
| --- | --- |
| Fresh consent, inventory, file list, content read and approved write | Works with no Pipedream configuration for the Drive path |
| Wrong owner, wrong bound Google account or rejected write | No provider action and no existing account replacement |
| Cancelled login, stale callback, refresh contention, revoked credential | Stable account state or actionable reconnect; no duplicate or late write |
| Existing Preview Drive grant | Its existing owner and metadata restrictions still apply |

Capture Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile on an approved owner-only preview. Verify OAuth with real test accounts, and update the public Connect Apps docs in a companion PR in `FinnaAI/matrix-os-site`. Have affected Drive users and integration maintainers review the account migration and file access model before rollout. Enable the runtime flag only after scope verification and any required security assessment. Drive-wide read, upload, and sharing parity requires restricted Drive scope. [Google Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)
