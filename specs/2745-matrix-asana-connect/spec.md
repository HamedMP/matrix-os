# Matrix-owned Asana Connect Apps

An owner connects Asana through a dedicated Matrix-owned REST OAuth app. The existing Asana service keeps all five actions, request shapes, and account labels. Owners can retain and explicitly disconnect legacy grants during rollout. Review the consent and reconnection journey with integration maintainers and owners of representative multi-workspace Asana accounts.

The Asana MCP preset uses a separate Asana OAuth registration whose grant is accepted only by the MCP server. The MCP tools expose workspace selection and batch write contracts. Connect Apps uses the REST API to preserve listing all workspaces visible to the selected Asana account, raw pagination metadata, and the exact single-task write responses. Asana enforces access to each requested workspace, project, and task through that account's bearer token. [Asana MCP tools](https://developers.asana.com/docs/mcp-tools-reference) · [Asana REST OAuth](https://developers.asana.com/docs/oauth) · [REST scopes](https://developers.asana.com/docs/oauth-scopes)

| Route or boundary | Authority |
| --- | --- |
| Connect and authorize | Authenticated Matrix owner. Bound OAuth attempt, HTTPS launcher, S256 PKCE, and an expiring secure browser proof. |
| Callback | Public exact GET path. One-use owner-bound state, browser proof, PKCE, and active account admission. Validate the returned Asana user GID, client ID, and access scopes before persisting a grant. |
| Read, write, refresh, disconnect | Exact owner and connection ID. Registry action schemas and the installed app and Matrix Core approval paths continue to apply. |
| Legacy cleanup | Owner explicitly revokes legacy grants. Retirement blocks legacy dispatch, refresh, and inventory imports for an enabled owner while retaining access to revoke. |

Startup reads ASANA_CONNECT_OAUTH_CLIENT_ID, ASANA_CONNECT_OAUTH_CLIENT_SECRET, ASANA_CONNECT_OAUTH_CALLBACK_URL (exact app-origin /api/integrations/asana/oauth/callback), and ASANA_CONNECT_CREDENTIAL_ENCRYPTION_KEY. The app requests workspaces:read, projects:read, tasks:read, and tasks:write. Configure a dedicated REST app with those scopes and the intended workspace distribution. Keep it separate from the MCP preset registration. Flags asana-connect-matrix-oauth and asana-connect-pipedream-retired default off. Consent, encrypted grants, claim leases, and account deletion use the shared platform runtime. A refresh claim serializes provider token replacement against revoke and reconnect. Provider calls are bounded and pinned to Asana. Writes check approval and grant revision before dispatch and preserve the provider result once dispatched.

| Starting state | Action | Observable result and recovery | Local lane |
| --- | --- | --- | --- |
| Matrix owner with access to multiple Asana workspaces | Connect, list workspaces, page projects and tasks | Correct selected account, Asana response shape and opaque pagination preserved. A different Matrix owner cannot finish or use the connection. | Gateway route plus Postgres fixture |
| Owner with connected Asana grant | Create and update through the registered actions | Workspace, project, task identifiers and supplied fields match the existing API. Scoped reads cannot send writes. | Gateway request and provider contract fixture |
| Owner with legacy and native accounts | Enable retirement, refresh, revoke | Native account works without Pipedream; explicit legacy revoke retries after provider failure. Native revoke uses the most recent refresh token. | Gateway and migration fixture |

Reviewed provider consent, user walkthroughs on Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile, and a public docs update precede rollout.
