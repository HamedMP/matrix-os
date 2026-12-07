# Matrix-managed Zendesk Connect Apps

Zendesk owners connect from the existing Matrix integrations surface, choose their
Zendesk subdomain in the browser, and grant access to Matrix's Zendesk OAuth client.
Keep the existing ticket listing, ticket detail, ticket comments including requester replies, and
approved ticket status or priority updates. Existing installed app account bindings
and Core approval checks apply. The selected tenant and Zendesk user ID identify each
grant, including when multiple tenants use the same user ID or email address.

| Route | Authorization | Endpoint limits |
| --- | --- | --- |
| POST /api/integrations/connect | Existing Matrix owner session | Existing body cap and owner consent quota |
| GET /api/integrations/zendesk/oauth/authorize | Matrix owner session plus one stored state | One opaque state parameter, 10-minute expiry |
| POST /api/integrations/zendesk/oauth/authorize | Same owner plus signed form proof and exact stored state | Bounded URL-encoded body and canonical DNS label |
| GET /api/integrations/zendesk/oauth/callback | Public route with one-use stored state, PKCE, and browser proof cookie | Bounded code and no caller-selected redirect |
| Integration reads, calls, refresh and disconnect | Existing Matrix owner, exact connection, and action admission | Existing input bounds and provider deadlines |

Platform startup loads the dedicated OAuth configuration, prepares the shared grant
store and evaluates separate off-by-default consent and Pipedream retirement flags.
Configure the client ID, secret, callback, and separate encryption key with
`ZENDESK_CONNECT_OAUTH_CLIENT_ID`, `ZENDESK_CONNECT_OAUTH_CLIENT_SECRET`,
`ZENDESK_CONNECT_OAUTH_CALLBACK_URL`, and `ZENDESK_CONNECT_CREDENTIAL_ENCRYPTION_KEY`.
Use the two PostHog flags `zendesk-connect-matrix-oauth` and
`zendesk-connect-pipedream-retired` to stage the transition.
Existing clients open the same-origin browser launcher and receive the existing
completion or native return. Submitting the form binds the tenant exactly once in
an encrypted expiring record. The callback consumes that record before exchanging
the code. The resulting tenant and current Zendesk user are fixed in the encrypted
grant. Provider URLs use the canonical zendesk.com domain and validated label, with
no redirects, validated public DNS addresses, and a 10-second request deadline.
Browser errors and upstream failures return generic messages.

Zendesk refresh rotates both tokens. A database lease serializes refresh and
disconnect. Cleanup persists a rotated credential before attempting a remote
revoke so a failed revoke can be retried. A process loss before persisting a
provider rotation can require new consent. Legacy cleanup stays explicit and
retryable after retirement. The legacy row remains until that provider confirms
revocation.

Use a dedicated local confidential OAuth client for one reviewed Zendesk test
tenant. Customer tenants require Zendesk approval of the global OAuth client.
Review the consent wording with support users before enabling the flags. Validate
a real grant, scoped app reads, the single approved Core write, refresh, disconnect,
and the exact legacy cleanup path on a reviewed test deployment. Capture the
browser flow from each supported client and update the public Connect Apps guide
in a separate site-repository PR before rollout.

Provider references are [global OAuth setup](https://developer.zendesk.com/documentation/marketplace/building-a-marketplace-app/set-up-a-global-oauth-client/),
[PKCE](https://developer.zendesk.com/documentation/authentication/oauth-pkce/),
[rotating refresh tokens](https://developer.zendesk.com/documentation/authentication/refresh-token/),
and [current token revocation](https://developer.zendesk.com/documentation/authentication/revoking-oauth-token/).
