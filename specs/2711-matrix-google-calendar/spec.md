# Matrix-owned Google Calendar

Connect Google Calendar through Matrix-owned consent and use the registered
Google Calendar actions directly against Google. Keep the existing service id,
account selection, app bridge, and approval behavior. Owners with Pipedream
connections can reconnect to the same Google account and explicitly disconnect
the previous grant. The direct rollout starts disabled until the approved Google
app and test environment are ready.

## Provider contract

Request OpenID and verified email for account identity, plus Calendar list read,
Calendar events, and event availability scopes. Bind credentials to the stable
Google subject and Matrix owner and persist encrypted grants. Configure Calendar
with `GOOGLE_CALENDAR_OAUTH_CLIENT_ID` and `GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET`
from a dedicated Google Cloud project. Google revokes access across all OAuth
clients in the project, so the platform rejects a Calendar project shared with
Drive or Gmail. Register the Workspace callback with the Calendar OAuth client
and enable `google-calendar-matrix-oauth` for the preview owners once the
Calendar API and consent are ready.

After owners reconnect, `google-calendar-pipedream-retired` stops legacy
Calendar routing for the selected owners and leaves access for other owners in
place. This second flag requires the Calendar credentials and Matrix consent
flag. Explicit disconnect can still remove a retired legacy grant. The direct
grant for each Google Calendar account belongs to one Matrix owner so OAuth
revocation cannot interrupt another Matrix owner's connection.

Use the existing Calendar action schemas and request builders. Preserve page
tokens, selected calendar IDs and event IDs, explicit notification choices,
and conditional event writes. Direct calls accept only requests built for the
fixed Calendar API origin and Calendar v3 paths. The selected Google account
continues to enforce calendar ACLs. The adapter streams complete JSON under the
existing integration reply limits and a ten-second provider deadline. It rejects
redirects, cancels oversized responses, and never retries a mutation. Client
errors contain only safe status information.

The shared Workspace lifecycle owns OAuth state, credential persistence and
revocation. The Calendar adapter runs only after the selected grant is resolved
and the existing authorization and write approval for the invoking surface have
passed. The workflow retains existing grants until an owner explicitly
disconnects them. A caller with a specific connection ID can select that
account even when a legacy connection has the same label. Label-only calls
require distinct labels. A stale or wrong-owner grant cannot authorize a
request. Provider errors leave retry and reconnect under user control.

## Authorization

| Surface | Required authority |
| --- | --- |
| Connect, connection status, refresh and disconnect | Authenticated Matrix owner of the selected connection and machine |
| OAuth callback | One-time state bound to the initiating owner, browser and action, with PKCE |
| Read and write actions | Existing Matrix route, app and tool authorities plus the exact selected Google grant |
| Calendar invitations, event writes and responses | Existing explicit approval and Google Calendar account permission |
| Shared preview | Personal Calendar grants stay unavailable |

## Acceptance

| Journey | Observable result and evidence |
| --- | --- |
| Connect and reconnect from Web Canvas, Web Desktop, Electron Desktop, Web Mobile and Native Mobile | A reviewed owner completes consent, retains the expected account binding, and can disconnect. Rejection, expired consent and the wrong account preserve working access. Capture each surface on the live preview. |
| Calendar app on Web Canvas, Web Desktop and Electron Desktop | The same calendar and event pages render through the existing app bridge. Event edits preserve their notification choice and report conflicts when the provider rejects the version. |
| Calendar tools through Chat and Matrix Core | Existing reads and approved writes use the selected Matrix grant. An unauthorized write or a stale connection produces no Google operation. |
| Legacy migration | Disabled rollout keeps existing connections available. Reconnect and cleanup do not affect a different owner or Google service. |
| Provider refusal or interruption | A failed or oversized reply exposes no provider details. Retrying an uncertain mutation remains an explicit decision. |

Use approved synthetic events on an owner-only preview. Ask Calendar owners to
review reconnect and invitation behavior before rollout. Update the public
integration guide in a separate `FinnaAI/matrix-os-site` documentation PR.

See Google's [Calendar OAuth scopes](https://developers.google.com/workspace/calendar/api/auth),
[Calendar API v3](https://developers.google.com/workspace/calendar/api/v3/reference),
[event version checks](https://developers.google.com/workspace/calendar/api/guides/version-resources),
and [OAuth revocation rules](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke).
