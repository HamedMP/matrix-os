# Matrix-managed Dropbox Connect Apps

A Matrix owner can authorize Dropbox and use the existing Connect Apps actions with a Matrix-managed credential. The Dropbox API response keeps its original metadata, cursor, and `has_more` fields. The rollout uses owner-scoped OAuth and Pipedream retirement flags.

| Action | Dropbox request | Authority |
| --- | --- | --- |
| `list_files` | `POST /2/files/list_folder` with the account root path `""` and limit 100 | Owner or installed app with an exact Dropbox account binding |
| `list_files_continue` | `POST /2/files/list_folder/continue` with the returned cursor | Same read authority |
| `create_folder` | `POST /2/files/create_folder_v2` with the approved Dropbox path and `autorename: false` | Core with one-use owner approval |

Matrix binds each encrypted grant to the owner, connection, and stable Dropbox account ID. Consent uses expiring one-use state, browser binding, and PKCE. The OAuth app requests `account_info.read`, `files.metadata.read`, and `files.content.write` with offline access. Refresh checks the Dropbox account again. Disconnect revokes the Dropbox grant and retains retryable local state if Dropbox cannot confirm revocation. Retired Pipedream accounts stay eligible for explicit cleanup.

## Live validation prerequisites

Register a scoped **Full Dropbox** app so the root matches the prior connection's file visibility. Register the exact Matrix callback `/api/integrations/dropbox/oauth/callback` on the platform origin. Configure `DROPBOX_CONNECT_OAUTH_CLIENT_ID`, `DROPBOX_CONNECT_OAUTH_CLIENT_SECRET`, `DROPBOX_CONNECT_OAUTH_CALLBACK_URL`, and a separate 32-byte `DROPBOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY`. Enable `dropbox-connect-matrix-oauth` for the designated test owner. Run consent, root list and continuation, one approved folder creation, refresh, and disconnect with a test Dropbox account. Verify explicit cleanup of a legacy connection with `dropbox-connect-pipedream-retired` enabled for that owner.

- [Dropbox authorization](https://docs.dropboxapi.com/dropbox-api/docs/get-started/authorization)
- [Dropbox token revocation](https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/auth/token-revoke)
- [Dropbox files SDK reference](https://dropbox.github.io/dropbox-sdk-js/Dropbox.html)
