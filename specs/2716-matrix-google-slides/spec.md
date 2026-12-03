# Matrix-owned Google Slides

Connect Apps owners can connect Google Slides through Matrix-owned consent and
use the five existing actions with their selected account. Keep the existing
parameters, response objects, and action risks. Send only fixed Slides API
requests for presentation and page reads, presentation creation, blank slide
creation, and literal case-sensitive text replacement on a single page.

## Security and activation

| Surface | Required authority |
| --- | --- |
| Connect, list, rename, refresh, disconnect | Authenticated Matrix owner of the selected account |
| OAuth authorization | Authenticated owner of the pending consent |
| OAuth callback | Single-use state, browser binding, PKCE, and verified Google identity |
| Chat, Matrix Core, and installed app actions | Existing action authorization and write approvals, bound to the selected Matrix grant and Google presentation permissions |
| Shared app preview | Owner credentials and selected accounts remain private |

Platform startup registers Slides when a dedicated Google Cloud project's
`GOOGLE_SLIDES_OAUTH_CLIENT_ID` and `GOOGLE_SLIDES_OAUTH_CLIENT_SECRET` are
configured with the existing Workspace callback URL and encryption key.
Request OpenID and email for identity and the sensitive `presentations`
scope for the registered reads and writes. File-specific access requires a
picker or prior app grant and would exclude existing presentations addressed
directly by ID. Keep the Google project separate from other Workspace
connectors to isolate Google project-wide revocation.

The shared Workspace store encrypts the credential and binds it to the owner,
service, connection, and credential revision. An additive constraint migration
preserves existing credentials and in-progress revocation claims. Owner
reconnect verifies the selected account. The independent
`google-slides-matrix-oauth` and `google-slides-pipedream-retired` flags default
off. Retirement requires installed credentials and direct consent enabled.
Explicit owner disconnect retains each provider's revocation path.

Validate parameters against the production registry. Bound the request and
streamed response, refuse redirects, and use the shared ten-second provider
deadline. Full presentation reads can return up to 1 MiB. Provider rate limits use the established sanitized response. A
dispatched write continues under the provider deadline, and a timed-out or
ambiguous write is never retried automatically. Google enforces uniqueness
of the explicit slide object ID. Presentation creation and text replacement
require inspecting the presentation state before choosing to repeat an
uncertain write. The integration creates no local files.

## Acceptance

| Journey | Observable completion |
| --- | --- |
| Reviewed account connects from Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile | OAuth binds the selected verified Google identity and the account appears after returning to each surface. Capture each affected surface in the reviewed preview. |
| Owner uses the five existing actions with a legacy connection present | Both reads and the three approved writes use the selected connection and return the provider result. Missing authority or a mismatched account makes no provider request. |
| Owner retires legacy access | Legacy dispatch and imports stop for this owner. Explicit disconnect revokes the known grant. Active Google Workspace accounts and revocation claims survive startup migration. |
| Provider throttles or a write times out | The caller sees the existing safe error or retry delay. A dispatched write is sent at most once. |

Use an approved Google OAuth test project and disposable presentations for
live verification. Sensitive-scope verification is required for public
rollout. Confirm the use of Slides data and each disclosed onward transfer,
including approved external Matrix Core clients, during Google verification.
Ask Connect Apps owners to review the consent, reconnect, and cleanup
journey before rollout. Update the public integration guide in a separate
`FinnaAI/matrix-os-site` documentation PR.

See Google's [Slides scopes](https://developers.google.com/workspace/slides/api/scopes),
[Slides requests](https://developers.google.com/workspace/slides/api/reference/rest/v1/presentations/request),
[API quotas](https://developers.google.com/workspace/slides/api/limits),
[Workspace user data policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy), and
[OAuth revocation rules](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke).
