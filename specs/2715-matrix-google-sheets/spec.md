# Matrix-owned Google Sheets connections

People who connect Google Sheets in Settings can select that account from Chat, Matrix Core, and installed apps. Preserve the `google_sheets` service contract for reading metadata or a bounded cell range, updating or appending literal values, creating a spreadsheet, and adding a sheet.

## Consent and cutover

- Configure a dedicated Google OAuth project with the Sheets API and the existing Workspace callback. Google revokes across the project's OAuth clients, so Sheets needs a project separate from the other Matrix Google integrations. The Sheets scope preserves access to spreadsheets people already select by ID and supports existing creation and write actions. Public rollout requires Google's sensitive-scope verification. [Google Sheets API scopes](https://developers.google.com/workspace/sheets/api/scopes)
- Install `GOOGLE_SHEETS_OAUTH_CLIENT_ID` and `GOOGLE_SHEETS_OAUTH_CLIENT_SECRET` with `GOOGLE_WORKSPACE_OAUTH_CALLBACK_URL` and `GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY`. Review the shared Cloud Run bindings for these values before issuing test credentials. The `google-sheets-matrix-oauth` owner flag enables Matrix consent. Once the owner has reconnected and checked their bindings, `google-sheets-pipedream-retired` disables legacy admission, discovery, import, and action transport for that owner. Both flags default off.
- Identify Matrix connections by the verified Google subject under the owner and service. Reauthorizing that subject keeps the Matrix connection ID. A legacy Pipedream row has no independently verified subject, so reconnect creates a separate Matrix connection and requests explicit rebinding. Owners can remove the legacy connection afterward. Provider cleanup failure leaves a retryable record.

## Security and runtime wiring

| Entry point | Authority and validation |
| --- | --- |
| Settings connect, authorize, inventory, refresh, disconnect | Verified selected owner, service and connection binding, first-party browser launch, exact return URL, and owner deletion admission. |
| Workspace callback | Exact callback, one-time expiring state, PKCE, browser proof, verified Google subject and email, required scope, and final owner admission. |
| Read and write calls | Selected owner and account. Use the existing catalog schemas and outer action risk, scope, and approval checks. Recheck the grant revision and rollout eligibility before sending. Installed apps retain their declared grants and read-only route. |
| Legacy import and cleanup | Existing webhook authentication. Deny imports and action calls after owner-specific retirement. Disconnect remains available by exact connection ID. |

Platform startup installs the Sheets adapter in the shared Workspace service, backed by owner-scoped encrypted Postgres grants. Catalog actions keep their provider request mappings. The native adapter sends only requests under the fixed Sheets API origin and resource path. Metadata reads exclude cell grids. Value reads use explicit A1 rectangles bounded at 5,000 cells. Writes retain the existing dimension and size checks, use `RAW`, and append with `INSERT_ROWS`. [Google Sheets API value methods](https://developers.google.com/workspace/sheets/api/guides/values)

Requests and reads use a ten-second provider deadline. Response bodies are limited by the existing per-action budget and chunk limit. Redirects fail closed. Cancellation can prevent dispatch. Writes already sent retain their own deadline, and ambiguous writes are never replayed. A failed consent leaves an existing grant usable. Existing owner-scoped transactions and revocation fencing preserve connection state across retries and concurrent calls. Provider errors returned to clients use the integration error policy.

## Acceptance

| Starting state | Action and result | Fixture or rollout evidence |
| --- | --- | --- |
| Owner with an existing legacy row | Consent using a separate Matrix Sheets project. Select the new connection exactly, then reauthorize the same subject and observe the same ID. | Real integration routes, persisted grants, client response parser, and fake Google boundary. Unowned grant use fails without a provider call. |
| Matrix connection active | Read Sheets metadata and bounded values. Exercise the four writes through the existing write route or Matrix Core. Exact outgoing requests retain formatting and literal values. | Gateway, Core owner approval route and dispatcher, and Sheets request fixtures. Read-only and invalid inputs fail before dispatch. One approved call runs once with the approved arguments. |
| Installed app with a Sheets read grant | Read on the selected owner binding. A write is refused. | Real installed-app capability route and integration route with an existing manifest and capability file fixture. |
| Owner retired from legacy | Explicit legacy selection fails, sync cannot import late rows, and the owner can revoke the legacy grant and independently disconnect the Matrix grant. | Production integration routes and persisted rows with fake provider endpoints. |

Before rollout, have connector maintainers and representative Sheets owners review the consent, reconnect, rebinding, and disconnect journey. Qualify with an approved test identity and disposable spreadsheet in a reviewed environment. Capture the connected state and reconnect journey on Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile. Update the Connect Apps guide in a separate `FinnaAI/matrix-os-site` documentation PR after that qualification.
