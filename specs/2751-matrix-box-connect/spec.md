# Matrix-managed Box Connect Apps

Matrix owners can connect their Box accounts through a dedicated OAuth Platform App. Connect Apps preserves the existing actions and raw responses. The registered Box MCP preset has its own audience and tool contract. Its folder tool documents a fixed field set and a limit parameter, so Connect Apps uses the Box REST endpoints for marker and metadata parity.

| Action | Box request | Authority |
| --- | --- | --- |
| `list_files` | `GET /2.0/folders/0/items` with marker pagination by default. Accepts bounded limit, continuation marker or offset, and optional Box fields. | Owner or installed app with an exact Box account binding |
| `get_file` | `GET /2.0/files/{id}` with optional Box fields. | Same read authority |
| `create_folder` | `POST /2.0/folders` with the selected parent and folder name. | Core with one-use owner approval |

| Matrix route | Auth |
| --- | --- |
| `POST /api/integrations/connect` | Integration owner, Box capability configured, OAuth flag enabled |
| `GET /api/integrations/box/oauth/authorize` | Integration owner and their unexpired consent state |
| `GET /api/integrations/box/oauth/callback` | Public entry with the matching secure browser proof and one-use consent state |
| `POST /api/integrations/call`, `POST /api/integrations/read-call` | Existing owner and installed-app authorization with exact account selection |
| `POST /api/integrations/{id}/refresh`, `DELETE /api/integrations/{id}` | Integration owner of that connection |

Box uses confidential OAuth authorization-code exchange. Matrix binds the encrypted grant to the selected owner, connection, and Box user ID. Box enterprise identity, when returned, is bound and rechecked with the user on refresh. The consent request asks for `root_readwrite`, the Box scope needed to create folders on the consenting user's account. Installed apps can reach only the approved read actions. Matrix serializes rotating refresh tokens through a revision-checked credential lease and independently checks approved writes before sending them. Disconnect uses Box grant revocation and preserves a retryable cleanup record when Box cannot confirm. The owner-scoped retirement flag blocks legacy data access and leaves explicit Pipedream revocation available.

Platform loads the dedicated OAuth settings and mounts the integration gateway with owner-targeted flags. Existing action schemas validate identifiers, folder names, fields, and page bounds before provider I/O. Requests target fixed Box endpoints, reject redirects, and use ten-second deadlines with bounded responses. A rejected or ambiguous rotating refresh requires reconsent when Box has already consumed the token. A failed disconnect leaves the grant unusable until explicit retry.

## Live validation and rollout

Register a dedicated Box Platform App using User Authentication (OAuth 2.0) and enable the read/write files and folders scope. Register the exact Matrix callback `/api/integrations/box/oauth/callback` on the platform origin. A managed Box enterprise may require an administrator to approve the app. Configure `BOX_CONNECT_OAUTH_CLIENT_ID`, `BOX_CONNECT_OAUTH_CLIENT_SECRET`, `BOX_CONNECT_OAUTH_CALLBACK_URL`, and an independent 32-byte `BOX_CONNECT_CREDENTIAL_ENCRYPTION_KEY`.

Enable `box-connect-matrix-oauth` for a test owner. Exercise browser consent, root list and continuation, metadata read, one approved folder creation, refresh rotation, and disconnect with test Box content. Enable `box-connect-pipedream-retired` for that owner and verify retryable cleanup of the legacy connection. Update the public Connect Apps docs in the separate site repository during rollout.

- [Box OAuth authorization](https://developer.box.com/guides/authentication/oauth2/without-sdk)
- [Box content scopes](https://github.com/box/developer.box.com/blob/main/content/guides/api-calls/permissions-and-errors/scopes.md)
- [Box MCP tools](https://developer.box.com/guides/box-mcp/tools)
- [Box token refresh](https://developer.box.com/reference/post-oauth2-token--refresh)
- [Box SDK grant revocation](https://box-python-sdk.readthedocs.io/en/stable/_modules/boxsdk/auth/oauth2.html)
