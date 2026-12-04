# Matrix-owned Todoist Connect Apps

A Matrix owner connects Todoist through Matrix’s OAuth app. The six existing actions continue to return Todoist API v1 results. Task lists support the optional `projectId` alongside `limit` and `cursor`. Reads and writes use the selected owner account. Matrix Core keeps one-use approval for task creation, updates, and completion, including recurring tasks.

| Entry point | Authority and limits |
| --- | --- |
| Connect and authorize | Matrix owner session, configured app capability, per-owner consent flag, and one-use browser-bound state. |
| Public callback | Exact GET path, matching browser proof, consumed state, and owner deletion admission. The confidential app exchanges the code and identifies the account through Todoist’s user endpoint. |
| Action and installed app | Exact owner and connection, registered input schema, provider scopes, and grant revision check before dispatch. Installed apps have read access through the scoped route. |
| Matrix Core | Existing owner and client authority. Each approved write binds the task, arguments, and connection and is consumed before dispatch. |
| Refresh, disconnect, owner deletion | Existing encrypted grant storage and revision leases fence rotation and revocation. Failed provider revocation can be retried. |
| Legacy cleanup | A separate per-owner flag ends legacy selection and reactivation. Explicit owner revocation of a stored legacy account stays available until cleanup succeeds. |

The platform uses `TODOIST_CONNECT_OAUTH_CLIENT_ID`, `TODOIST_CONNECT_OAUTH_CLIENT_SECRET`, `TODOIST_CONNECT_OAUTH_CALLBACK_URL` at the app origin under `/api/integrations/todoist/oauth/callback`, and `TODOIST_CONNECT_CREDENTIAL_ENCRYPTION_KEY`. Register a refresh-enabled confidential Todoist app. Request `data:read_write` and enforce the granted scopes. Todoist rotates the refresh token, so a response missing its replacement requires owner reconnection. Account identity stays bound across rotation. Calls to fixed Todoist endpoints reject redirects, bound response sizes and deadlines, and return safe errors. Disconnect calls Todoist’s documented access-token revocation endpoint and clears Matrix’s encrypted grant after success. The live provider check should establish whether revoking an access token also invalidates its refresh-token family. Todoist owners can remove the app from [their integration settings](https://app.todoist.com/app/settings/integrations).

| Acceptance scenario | Local verification |
| --- | --- |
| Owner connects and reads from the intended account or project | Browser callback, Gateway and installed app routes, and shared SQL store |
| Six actions preserve pagination and task responses | Exact provider request and response fixtures |
| Complete one approved recurring task once | Matrix Core approval and dispatch fixture |
| Rotate credentials and clean up new and legacy grants | Shared lease, refresh, explicit retry, and revocation fixtures |
| Verify provider consent, refresh, and revocation behavior | Reviewed Todoist OAuth app and a test account across Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile |

Ask integration maintainers and Todoist owners to review the consent, account selection, and disconnect flow before rollout. Update the public docs in `FinnaAI/matrix-os-site/content/docs/` alongside the rollout PR.

- [Todoist API v1 and OAuth](https://developer.todoist.com/api/v1/)
- [Todoist OpenAPI contract](https://developer.todoist.com/openapi.json)
