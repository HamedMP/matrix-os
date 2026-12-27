# Matrix-owned ClickUp Connect Apps

Owners can connect ClickUp and continue using `list_workspaces`, `get_task`, `create_task`, and `update_task` with their selected ClickUp account. The implementation uses the existing REST action schemas and returns the original REST payloads. ClickUp MCP requires a workspace selection for users with multiple workspaces and returns task summaries or mutation IDs. [ClickUp MCP tools](https://developer.clickup.com/docs/mcp-tools)

## Authority and storage

| Boundary | Authority |
| --- | --- |
| Connect and authorize | Authenticated Matrix owner and explicitly enabled ClickUp consent |
| OAuth callback | Dedicated ClickUp client, exact Matrix HTTPS callback, and owner-bound browser proof with an expiring one-use state |
| List and scoped reads | The exact active connection and application's existing read grant |
| Task writes | The existing Matrix authority checks and single-use owner approval for external Matrix Core writes |
| Disconnect and account deletion | Connection owner or established account-deletion worker authorized for that owner |

Matrix stores the encrypted grant under the owner and verified ClickUp user ID. Reauthorization for the same provider user updates the same grant and confirms its current workspace authorization through ClickUp. ClickUp enforces the selected token's workspace, List, and task permissions. Matrix sends the token only to fixed ClickUp API hosts, validates explicit List and task IDs, and bounds response sizes and deadlines. Matrix does not follow provider redirects.

ClickUp currently issues access tokens without an expiry and documents no automatic refresh or programmatic revocation flow. Matrix rechecks the authenticated ClickUp user when an owner refreshes a connection. Known revoked-token failures cause the connection to require consent again. Matrix disconnect erases its encrypted credential. Confirm the provider-side revocation procedure for the configured ClickUp app during rollout. [ClickUp authentication](https://developer.clickup.com/docs/authentication) · [ClickUp token errors](https://developer.clickup.com/docs/common_errors)

## Rollout and acceptance

- Configure `CLICKUP_CONNECT_OAUTH_CLIENT_ID`, `CLICKUP_CONNECT_OAUTH_CLIENT_SECRET`, `CLICKUP_CONNECT_OAUTH_CALLBACK_URL`, and a separate `CLICKUP_CONNECT_CREDENTIAL_ENCRYPTION_KEY`. Enable `clickup-connect-matrix-oauth` for approved test owners.
- Verify consent from Web, Electron, and Native Mobile for an owner with multiple ClickUp workspaces. Confirm the selected account's allowed and denied List access, preservation of complete read and write results, and protected writes.
- Enable `clickup-connect-pipedream-retired` after reconnection. Legacy dispatch, refresh, and account import stop for that owner. Explicit legacy disconnect still retries Pipedream revocation.
- Publish the onboarding and provider-side revocation details in the public docs repository when the rollout is ready.
