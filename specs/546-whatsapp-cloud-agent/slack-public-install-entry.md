# Public Slack installation entry

Slack public distribution is enabled, but its share button does not create Matrix's actor/organization-bound OAuth state. A bare share URL reaches the callback with empty state and fails authorization.

Hosted installation CTAs point to https://app.matrix-os.com/slack/install. The entry allows sign-in without provisioning a computer, selects a Clerk organization, refreshes the user's session, and calls the existing authenticated POST installation endpoint. Only the server creates OAuth state. Before redirecting, the client validates Slack's exact consent origin/path, nonce and same-origin callback. Invalid browser callbacks drop their code and redirect to a new installation. API authorization remains unchanged.

Signed-out visitors retain the exact local `/slack/install` destination through sign-in, sign-up and toggling between those pages. Existing account sign-in preserves exact local tokenized employee links. Switching to sign-up discards the employee challenge, and a direct sign-up request with that link returns to the app home. Malformed and repeated return targets fall back to the app home. The existing Clerk satellite allowlist still applies. Return navigation grants no installation authority.

The platform owns the exact `/slack/install` and `/slack/oauth/complete` shell pages, alongside runtime setup. They bypass customer-computer selection for human browser sessions so a provisioning or older customer computer cannot replace them with its boot page or a missing route. Other Slack paths and API authentication retain their existing routing. The focused platform-shell path module owns this classification; the session-routing composition imports it.

| Route | Authentication | Public |
| --- | --- | --- |
| GET /slack/install | Human page with Clerk sign-in; no authority or mutation | Yes |
| POST /api/slack/install | Fresh Clerk actor, current organization admin, exact origin or existing cookieless Bearer policy, 256 KiB body limit | No |
| GET /api/slack/oauth/callback | Actor-bound nonce and revalidated organization admin | No; browser refresh/restart handoff only |

Web Canvas, Web Desktop, Web Mobile and Electron Desktop show the same Messaging panel and Add to Slack component. Electron opens the fixed hosted entry in the system browser. No installed or AI-ready status is inferred from a link. After installation, every employee sends connect in a private DM and links their own Matrix account. Organization channels remain an explicit administrator action.

## Private Preview and Dev

A Private Preview may ship before the hosted installer. In Web Canvas, Web Desktop and Electron, Settings opens `/vm/<preview-handle>/slack/install` on the authenticated Matrix host. Web checks that the current origin matches and reads the handle from the active VM path. Electron reads the selected runtime slot from the authenticated connection and opens the system browser. A personal username beginning with `pv-` on the primary slot still gets the hosted installer. A malformed Preview handle disables the link. Ordinary computers keep the hosted `/slack/install` route. WhatsApp always opens the hosted `/whatsapp/connect` page. The preview cannot issue OAuth state or authorize a company installation. The user must explicitly choose **Continue on Dev** to leave it.

On the trusted Matrix web origin, check the signed-in owner's computer inventory and the existing Dev OAuth configuration. Show the link only for one available customer Dev slot with a matching handle and machine-bound callback. Reject incomplete or invalid inventories, unsupported origins, and stale sessions. Carry no query, fragment, personal credential or organization selection to Dev. The Dev page performs its own owner check and starts its read-only flow only on confirmation. A successful Dev installation does not establish employee linking or shared workspace subscription delivery.

## Distribution

Public website deliverable: separate site PR adds the entry component to landing, desktop download page, footer, docs sidebar and customer Slack/channel guides. Publish its buttons only after the production platform endpoint/page are live. Distribution is distinct from a Slack Marketplace listing.

Bounds: strict organization schema, no arbitrary destinations, fresh session deadline 10 seconds, installation fetch deadline 10 seconds, no-store and no-referrer, safe errors only. Account/organization changes invalidate in-flight UI results. Tests exercise authenticated install, missing session/org, forbidden/unavailable states, unsafe/stateless redirects, stalled refresh, signed-out and signed-in browser callback restarts, and Electron navigation.

Production release sequence: merge review-qualified stack and this entry, deploy platform/web and verify nonce-bearing authorization, enable event subscriptions, install in the first workspace, verify private connect/reply and shared-channel denial/approval, then deploy hosted bundles and Electron release. Existing WhatsApp Settings and Web Mobile navigation work remains separately scoped.

### Shared installation in a private test workspace

An isolated, tagged Platform can opt into a shared installation with
`SLACK_PREVIEW_SHARED_WORKSPACE`. This profile excludes the Dev and single-owner
pilots. It pins an administrator, a test organization, internal membership, a
workspace, private test channels and a one-to-one employee roster. The operator
sets `MATRIX_SLACK_SHARED_PREVIEW` on each matching Private Preview shell only.
It contains the exact handle, tagged platformOrigin, organizationId and teamId.
No URL parameter can select the origin receiving a session token.

The installer returns to the administrator's authenticated Preview with a sealed
ticket. Each employee sends `connect` privately and confirms a single-use link on
their own Preview. Workspace installation alone grants no employee access.
Use only synthetic messages. Check that revoking one employee stops their
delivery while the other continues under the original installation. A successful
install or employee link alone does not establish Gateway delivery.

### Register a Private Preview Gateway

Keep the existing test application, workspace installation, signing keys and
tagged OAuth and Events URLs. For #2275 the callback stays on `pr-3613`.
The runtime handles are distinct `pv-2275-<8 lowercase hex>` values.

Repeating Add to Slack for an active shared installation refreshes its encrypted
credential only when the app, team, organization and bot user still match.
The delivery generation stays stable. Existing employee links and approved
subscriptions continue to route to their own private Chats. A pending or
in-flight consent from before the refresh can no longer overwrite that team's
credential. Consent for other teams remains valid. Removing the installation
still revokes access. A fresh installation never restores the old links.

1. Verify the final commit on the registered bundle, both running computers
   and the isolated Platform image. Obtain each machine's status, public IPv4,
   original UTC provisioning time and TLS public key hash from the trusted
   Preview operator. Never infer a machine address from a browser URL.
2. On the isolated Platform keep `PLATFORM_PREVIEW=true`, the existing
   `SLACK_PREVIEW_RUNTIME_HANDLE` and matching tagged `SLACK_PUBLIC_BASE_URL`.
   In `SLACK_PREVIEW_SHARED_WORKSPACE`, add a server-only `home` to each
   approved member. Pin `publicIPv4`, `tlsSpkiSha256` (lowercase hex),
   `provisionedAt` and the exact `confirmedBundleVersion`. Both machines must
   run the same PR build and have distinct addresses and keys. A member
   without a home can link an account but cannot access a Gateway.
3. In an isolated operator process use those profile settings, `SLACK_APP_ID`,
   `MATRIX_INTERNAL_CLERK_ORG_ID` and only the dedicated `SLACK_PREVIEW_DATABASE_URL`.
   Run `node --import tsx scripts/register-slack-private-preview.ts check`
   from the repository root with the reviewed inventory on standard input.
   Default mode checks eligibility without writing. The explicit `register`
   argument inserts and verifies the selected machines in one transaction.
   One linked employee can be enrolled first. Any mismatch aborts the batch.
4. Supply a JSON object with `checkedAt` (UTC, at most five minutes old),
   `installationGeneration` and `machines` (one or two). Each machine contains
   the four home fields above plus `machineId`, `clerkUserId`, `handle`,
   `runtimeSlot`, `sourcePr`, `substrate`, `provisioningClass`, `status`,
   `activationState`, `deletedAt` and `accessClerkUserIds`. Export just these
   facts from trusted inventory. The command neither contacts the source
   control plane nor authenticates a caller-supplied inventory independently.
   Keep the operator environment, input and secrets private.
5. Derive each Slack token **on the isolated Platform** with
   `buildSharedSlackPreviewToken(member, platformOrigin, platformSecret)`
   from the parsed roster. Deliver only the resulting token to its Gateway as
   `MATRIX_SLACK_PLATFORM_TOKEN`. Set `MATRIX_SLACK_PLATFORM_URL` to the exact
   tagged origin. Set `MATRIX_SLACK_PRIVATE_PREVIEW_TARGET` to a JSON object
   containing `ownerId` (the member's actor ID), `machineId`, `handle` and
   `platformOrigin`. Preserve the original control credentials and keep
   collaboration disabled. Leave these secrets out of the Shell.

Each Gateway must read its own identity from `/internal/slack/workspace-source`
using its handle and Slack bearer. Verify delivery at the corresponding signed
`/api/internal/slack/workspace-event` receiver. A successful response alone
does not prove an Agent Chat received a result. Check both private Chats
after repeating Add to Slack and again after unlinking A. Expect two eligible
subscriptions after refresh and only B after unlink. Remove revoked machines from the approved roster
or retire their isolated rows promptly. Registration never updates an existing
machine, revives a deleted one or extends the original 72-hour lifetime.
