# Matrix-owned GitHub Connect Apps

GitHub Connect Apps keeps the current `github` action IDs, parameters, one-page
responses, and exact account binding. It uses a dedicated Matrix-owned OAuth app
for repository access and notifications. GitHub Developer continues to manage
owner-local CLI and SSH. Those credentials and Clerk or MCP credentials serve
separate applications.

## Provider contract

- Preserve the existing repository, issue, pull request, review, file, commit,
  check-run, and notification API mappings. `create_issue` remains a write in
  the existing tool approval policy. Scoped app reads cannot execute it.
- GitHub OAuth `repo` is required for private repositories. GitHub's fine-grained
  GitHub App tokens offer repository permissions but cannot use user-wide
  `GET /notifications`. The OAuth scope reference advertises notification read
  access, while the Notifications REST reference says classic personal access
  tokens only. Treat `get_notifications` as pending real GitHub.com OAuth
  acceptance. Leave legacy retirement off until the exact owned app passes it.
- Use GitHub.com's web authorization code with S256 PKCE, a one-use state, and
  Matrix owner browser proof. Verify the immutable GitHub user ID on `/user`.
  The existing per-service subject uniqueness protects app-wide grant revocation.
- Accept known GitHub OAuth app tokens. Long-lived access is checked during an
  explicit refresh, and expiring token pairs renew through an exclusive revision
  lease. Disconnect checks the token pair and deletes the app authorization.
  It persists any required rotation before deleting the grant so retry can finish.
  Token exchanges and provider calls have fixed HTTPS destinations and deadlines.
  User-facing failures contain coarse status and reconnect guidance.

[Scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) · [Notifications](https://docs.github.com/en/rest/activity/notifications#list-notifications-for-the-authenticated-user) ·
[PKCE and token lifetime](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps) ·
[Grant management](https://docs.github.com/en/rest/apps/oauth-applications)

| Existing or added boundary | Auth | Behavior |
| --- | --- | --- |
| Connect and launcher | Matrix owner, writable connection consent | Expiring encrypted attempt and exact approved browser origin |
| GitHub callback | Exact public GET, one-use state and initiating browser proof | Exchange once and persist only the canonical owner/subject grant under deletion admission |
| Call, agent catalog, scoped read, Core MCP | Existing Matrix principal and exact action/account checks | Use the direct grant; keep replay and approve rules for issue creation |
| Sync, refresh, disconnect and account deletion | Existing owner or account-deletion principal | Stop legacy imports at retirement and keep explicit revoke/retry possible |

Matrix preserves the legacy account for explicit disconnect, owner data and
mappings remain intact, and new grants never fall back to Pipedream. Default-off
PostHog switches require a configured dedicated OAuth client and key. Before
retirement, exercise the exact connect, private repo read, notifications,
approved issue creation, and disconnect in the reviewed environments. Review
Web Canvas, Web Desktop, Electron, Web Mobile, and Native Mobile with the
integration owner. The public setup and reconnect guide belongs in the site repo.

Configure the dedicated OAuth App with `GITHUB_CONNECT_OAUTH_CLIENT_ID`,
`GITHUB_CONNECT_OAUTH_CLIENT_SECRET`, `GITHUB_CONNECT_OAUTH_CALLBACK_URL`, and
`GITHUB_CONNECT_CREDENTIAL_ENCRYPTION_KEY`. The callback must equal the canonical
Platform origin followed by `/api/integrations/github/oauth/callback`. The
credential key is a unique 32-byte value encoded as base64url.
