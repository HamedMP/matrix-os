# Matrix-owned Slack Connect Apps

Connect Apps keeps the `slack` service and the six existing actions. Matrix verifies a workspace-level Slack user grant and stores it against the Matrix owner, Slack workspace ID and Slack user ID. Connect Apps uses a dedicated OAuth client and encryption key. The separate Slack Messaging and Factory flows keep their existing credentials and permissions.

| Action | Slack method | User permission |
| --- | --- | --- |
| `list_channels` | `conversations.list` | `channels:read`, `groups:read` |
| `list_messages` | `conversations.history` | `channels:history`, `groups:history`, `im:history`, `mpim:history` |
| `list_replies` | `conversations.replies` | `channels:history`, `groups:history`, `im:history`, `mpim:history` |
| `search` | `search.messages` | `search:read` |
| `send_message` | `chat.postMessage` for channel posts and replies | `chat:write` |
| `react` | `reactions.add` | `reactions:write` |

## Matrix route authorization

Paths below share the `/api/integrations` prefix.

| Route | Authorization and validation |
| --- | --- |
| `POST /connect` | Authenticated Matrix owner. Validate the service, account label and any Native Mobile return target. Require the owner's Slack consent flag. |
| `GET /slack/oauth/authorize` | Same authenticated owner as the pending Slack consent. Accept one unexpired owner-bound state and set its signed Secure, HttpOnly, SameSite=Lax browser proof. |
| `GET /slack/oauth/callback` | Public exact GET callback on the Matrix app origin. Require the stored single-use Slack state, matching browser cookie and one code or provider error. Recheck account admission and verify the Slack workspace and user before storing credentials. |
| `GET /`, `GET /:id/status`, `POST /:id/refresh`, `DELETE /:id` | Authenticated Matrix owner. Validate the connection ID and require the exact owned grant for refresh and disconnect. |
| `POST /call`, `POST /read-call`, Matrix Core | Authenticate the owner or approved scoped caller and require the selected account. Validate the action arguments and consume exact approval for writes. Return a generic 403 when Slack denies permission. |

Slack's regular OAuth v2 flow uses `user_scope`, an empty bot `scope`, a server-only client secret and the Matrix-owned browser consent state and cookie. `auth.test` must agree with the workspace and Slack user from the token exchange. Web and Electron return to Connect Apps after the completion page. Native Mobile returns on its existing Matrix deep link. A revoked user token marks only its account expired.

To reply, pass the parent message's exact `ts` string as `params.thread_ts` on `/call` or `arguments.thread_ts` on Core `call_tool`. Omit the field for a channel post. Invalid or misplaced targets must fail before dispatch. A Core approval covers one destination, message and optional thread. Changing, adding or removing the thread requires a new approval. Read back with `list_replies` using the parent `ts`.

Use a dedicated confidential Slack app with workspace installs, user-only scopes and token rotation disabled. Slack's `auth.revoke` revokes the non-rotating user authorization without requesting a workspace-wide uninstall. Matrix encrypts the user token at rest. Explicit refresh rechecks the credential and its identity. [OAuth v2](https://docs.slack.dev/authentication/installing-with-oauth/) · [Token revocation](https://docs.slack.dev/reference/methods/auth.revoke/) · [Token rotation and revocation behavior](https://docs.slack.dev/authentication/using-token-rotation/#uninstalling-apps)

Install `SLACK_CONNECT_OAUTH_CLIENT_ID`, `SLACK_CONNECT_OAUTH_CLIENT_SECRET`, `SLACK_CONNECT_OAUTH_CALLBACK_URL` and `SLACK_CONNECT_CREDENTIAL_ENCRYPTION_KEY` in the platform runtime. Register the platform app origin with `/api/integrations/slack/oauth/callback` as the exact redirect. Test Slack approval for the `search:read` legacy scope and representative channel history rates on the intended app distribution before enabling the owner cohort. Both PostHog flags default off. Enable `slack-connect-matrix-oauth` for validated owners, then enable `slack-connect-pipedream-retired` for owners who have reconnected. After retirement, a legacy grant stays available for explicit disconnect and retry. [Slack search scope](https://docs.slack.dev/reference/scopes/search.read/) · [Slack conversation history](https://docs.slack.dev/reference/methods/conversations.history/)

| User flow | Completion evidence | Failure checked locally |
| --- | --- | --- |
| Owner connects multiple workspaces in Connect Apps | Each browser consent creates a selectable record for the verified workspace and user. Native Mobile returns to its configured deep link. | Foreign owner, missing callback cookie, replay, invalid workspace or token type, missing scopes. |
| Installed app lists channels | Scoped read uses the selected owner account and retains Slack's page cursor. | Different owner and write actions refused. Revoked token blocks only that connection. |
| External Matrix Core user sends a message | Matrix approval matches the saved connection and exact arguments. Slack sees one user-token request. | Missing receipt, changed channel and receipt replay. |
| Owner retires Pipedream for Slack | Retired row gives a reconnect response, direct row works, and explicit revoke can be retried. | Provider revoke failure leaves the row for retry. |

The local lanes use first-party routes and state with synthetic Slack responses. Live Slack consent, scope approval, authorship, history limits, browser and device evidence, and staff-account cleanup remain required for rollout.


Platform startup mounts the shared consent and action routes with a dedicated Slack credential key. Consent state is single-use, owner-bound and expires after ten minutes. Callback and action requests have bounded input and a ten-second provider deadline. Action replies stop at 4 MiB. Disconnect claims a grant revision before contacting Slack and uses the existing recovery lease when the revoke attempt fails. Authorization errors and provider output outside the success contract return generic failures.
