# Matrix-owned Zoom Connect Apps

A Matrix owner can authorize their Zoom user and continue listing scheduled meetings, reading a meeting, and creating a scheduled meeting with the existing write approval. Settings, Chat, Matrix Core, and installed apps keep the same action IDs and exact Matrix connection binding. Ask the Connect Apps maintainers and representative Zoom users to review consent, reconnect, and uninstall before rollout.

| Endpoint | Authority and behavior |
| --- | --- |
| Connect and action routes | Verified Matrix owner and exact saved account. Existing action schemas, installed-app permissions, and one-use Core write approvals apply. |
| `GET /api/integrations/zoom/oauth/authorize` | Verified Matrix owner, one-use state, and the existing signed browser proof. |
| `GET /api/integrations/zoom/oauth/callback` | Exact callback, unexpired state, and matching browser proof. Exchange the code using the confidential OAuth client and resolve the Zoom user and account via `/v2/users/me`. |
| `POST /api/integrations/webhook/zoom/deauthorized` | Configured Zoom webhook secret, signed raw request, bounded timestamp and body, and exact client, user and account. A valid older event cannot remove a reconnected grant. |

Use a dedicated user-managed Zoom General App with `user:read:user`, `meeting:read:list_meetings`, `meeting:read:meeting`, and `meeting:write:meeting`. OAuth and API requests go to fixed Zoom origins with deadlines, rejected redirects, and capped responses. Reuse the shared encrypted grant, refresh lease, consent sweep, and owner deletion admission. Preserve registry pagination, meeting identifiers, and scheduled-meeting body. Do not retry a meeting creation. Treat a confirmed create with an unreadable response as completed and withhold the payload.

Install the configured client, exact callback, independent encryption key, and webhook secret on Platform. Enable `zoom-connect-matrix-oauth` for a test owner. After reviewed consent and reconnection, enable `zoom-connect-pipedream-retired` for reconciled owners. Keep explicit retryable legacy disconnect and prevent retired calls, refresh, and sync or webhook reimport. A matching Zoom email never transfers an existing Pipedream grant.

Confirm fresh consent, two individual Zoom users, scoped meeting reads, one approved creation, token rotation, explicit disconnect, provider uninstall and replay after reconnect on a reviewed test runtime. Zoom supports local testing for accounts in the developer's Zoom account. External beta sharing and Marketplace rollout require the provider's corresponding approval. See [Zoom General App setup](https://developers.zoom.us/docs/build-flow/create-oauth-apps/), [Zoom OAuth](https://developers.zoom.us/docs/integrations/oauth/), and [Zoom webhook verification](https://developers.zoom.us/docs/api/webhooks/).

Publish the supported Zoom scopes, reconnect and uninstall journey in a separate `FinnaAI/matrix-os-site` documentation change after qualification.

Configure `ZOOM_CONNECT_OAUTH_CLIENT_ID`, `ZOOM_CONNECT_OAUTH_CLIENT_SECRET`, `ZOOM_CONNECT_OAUTH_CALLBACK_URL`, `ZOOM_CONNECT_CREDENTIAL_ENCRYPTION_KEY`, and `ZOOM_CONNECT_WEBHOOK_SECRET`. Test the callback on the intended Matrix app origin. Verify Zoom's signed production uninstall delivery and paired refresh revocation before enabling retirement for migrated owners.

Uninstall and consent writes serialize on the same Zoom account and user identity. The authenticated uninstall removes matching credentials and the connection row in one transaction. A 15-minute hash fence prevents a pending, earlier OAuth flow from restoring the grant. Cleanup sweeps the fence through the existing Platform integration timer. The exact action grant is checked again before each provider request.
