# Matrix-owned Jira Connect Apps

A Matrix owner connects their Jira Cloud account through a Matrix-owned Atlassian OAuth 2.0 app. Existing Jira tools keep their IDs, strict parameters, and REST JSON results. Site selection uses the explicit `cloudId` reported by `list_sites`. A grant can expose several sites, and Matrix checks the selected site and required scope against Atlassian on each action. The existing Atlassian MCP preset remains available for Rovo workflows. Jira Connect Apps uses REST so it keeps the current cursor and Atlassian Document Format contracts.

| Entry point | Authority and limits |
| --- | --- |
| Connect and browser authorize | Existing Matrix owner session and configured capability plus per-owner consent flag. One-use local consent state, browser binding, exact HTTPS callback, and confidential client exchange. |
| Public callback | Exact GET path, matching browser proof, consumed state, and owner deletion admission. The Jira app uses Atlassian's documented account-level grant and validates the account through its Identity API. |
| Gateway calls and installed apps | Exact owner and connection, registered input schemas, live Atlassian site and scope check, and revision check before a provider operation. The scoped route permits reads only. |
| Matrix Core | Existing owner and client authority. The three writes retain exact one-use approval. |
| Refresh and disconnect | Owner and service-bound SQL revisions fence rotation, revoke, and writes. Disconnect atomically revokes Matrix's connection and deletes its stored Jira grant. To revoke consent at Atlassian, the owner uses [Atlassian Connected Apps](https://id.atlassian.com/manage-profile/apps). |
| Legacy cleanup | A second per-owner flag ends legacy selection, sync, refresh, and webhook reactivation. Explicit owner revocation through the old broker stays available for stored legacy grants. |

The platform capability uses `JIRA_CONNECT_OAUTH_CLIENT_ID`, `JIRA_CONNECT_OAUTH_CLIENT_SECRET`, `JIRA_CONNECT_OAUTH_CALLBACK_URL` with the app origin and `/api/integrations/jira/oauth/callback`, and `JIRA_CONNECT_CREDENTIAL_ENCRYPTION_KEY`. The app requests `read:me`, `read:jira-work`, `write:jira-work`, and `offline_access`. Matrix sends Jira Cloud calls through Atlassian’s fixed API origin using the selected cloud ID. The transport rejects redirects, bounds response sizes and deadlines, and sends a write once after rechecking consent. Encrypted credentials and pending state use the existing shared store. The shared check grows monotonically across upgrades. Provider errors map to safe connection or action failures. Jira Cloud product permissions remain authoritative. The platform entry point delegates Jira validation and flag policy to `google-workspace-startup.ts`. Consolidate the provider-config assembly in that module as the remaining providers move into Matrix.

| Acceptance scenario | Local verification |
| --- | --- |
| Connect and act on either authorized Jira site | Browser callback and real Gateway routes with PGlite and deterministic provider responses |
| Reject a different owner, missing site scope, and removed site | Gateway and installed-app read fixtures |
| Paginated project and issue reads plus bounded ADF writes | Exact request and response fixtures for all seven actions |
| Complete one approved Matrix Core write once | Core approval and dispatch fixture |
| Rotate credentials and clean up legacy grants | Shared lease, refresh, and revocation tests |
| Verify actual consent and site policy before rollout | Reviewed Atlassian app and fixture Jira Cloud sites across Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile |

Ask integration maintainers and owners with multiple Jira sites to review the consent, tenant selection, and disconnect journey before rollout. Complete the public documentation update in `FinnaAI/matrix-os-site/content/docs/` with the reviewed provider consent and disconnect flow.

- [Atlassian OAuth 2.0 and accessible resources](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/)
- [Jira enhanced JQL search](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/)
- [Atlassian MCP tools](https://support.atlassian.com/atlassian-ai-gateway/docs/supported-tools)
- [Provider-side consent removal](https://support.atlassian.com/jira/kb/non-admin-users-able-to-install-app-in-jira-site/)
