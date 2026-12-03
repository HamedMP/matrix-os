# Matrix-owned X Connect Apps

A Matrix owner can authorize their X account and keep all five existing Connect Apps actions without a Pipedream installation. The public service ID remains `twitter` so existing clients can reselect the new connection. Registry parameter names, field expansions, pagination tokens, and raw X response envelopes remain compatible.

| Entry point | Authority |
| --- | --- |
| Connect, inventory, scoped read, refresh and disconnect | Authenticated Matrix owner, exact selected connection and existing application scopes |
| Browser `GET /api/integrations/twitter/oauth/authorize` | Exact owner and short-lived per-attempt state. The browser receives a secure callback proof and X receives an S256 challenge. |
| Browser `GET /api/integrations/twitter/oauth/callback` | Single-use state, callback proof, confidential client credentials, matching verifier and X identity verified by `/2/users/me` |
| Matrix Core | Existing external client and exact account binding. `create_post` consumes one approved request for its exact text and optional reply target. |
| Authorized account deletion | Existing owner deletion worker, which performs verified grant revocation and retries failures |

Install a confidential Web App in the X Developer Console. Configure `X_CONNECT_OAUTH_CLIENT_ID`, `X_CONNECT_OAUTH_CLIENT_SECRET`, `X_CONNECT_OAUTH_CALLBACK_URL`, and `X_CONNECT_CREDENTIAL_ENCRYPTION_KEY` on the Matrix app origin. Use `tweet.read`, `users.read`, `tweet.write`, and `offline.access`. Consent runs at `x.com`. Token exchange, refresh, revocation and the REST actions use `api.x.com`. Resource requests use only the selected grant. Account selection uses its immutable X user ID rather than a mutable handle or label. The OAuth flow does not request the optional email scope.

Store grants in encrypted owner-scoped Postgres. Consent and credential revisions fence reconnects, provider refresh and approval. Recheck the X identity before persisting a rotated token. On disconnect revoke the refresh and access tokens, then erase the local grant. A failed cleanup leaves the grant unusable and allows an explicit retry. Provider calls use bounded response bodies and deadlines. Dispatch preserves the registry's one text post or reply. An ambiguous write is never retried automatically.

Enable `x-connect-matrix-oauth` for a test owner, confirm consent, and allow the owner to select the new grant in each caller. Keep the legacy grant eligible for explicit cleanup. Enable `x-connect-pipedream-retired` for reconciled owners after verifying actual X behavior. The flag then blocks Pipedream X action calls, refresh and account imports even when Pipedream stays installed for other providers.

Verify the five action IDs on an approved X app with credit and entitlement for the endpoints. Use a test account and a deliberate harmless post. For a self-serve project, use a reply target whose test author mentioned the connected account or quoted one of that account’s posts. Verify the app's rate limits, exact provider consent, refresh rotation, both revocations, reconnect and retired-account cleanup. X controls reply eligibility, text limits, protected content and available API credits. Have the integration maintainers and representative owner review browser consent and reconnection across Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile. Document qualified rollout instructions in a separate `FinnaAI/matrix-os-site` public docs PR.

- [OAuth 2.0 user authorization and revocation](https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token)
- [User-context scopes by endpoint](https://docs.x.com/fundamentals/authentication/guides/v2-authentication-mapping)
- [X posting and self-serve reply rules](https://docs.x.com/x-api/posts/manage-tweets/introduction)
- [X API credits and pricing](https://docs.x.com/x-api/getting-started/pricing)
