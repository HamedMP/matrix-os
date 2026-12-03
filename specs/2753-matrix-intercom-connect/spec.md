# Matrix-owned Intercom Connect Apps

A Matrix owner can connect a verified Intercom workspace and use the six existing actions through Matrix-owned consent. Keep the existing service and action IDs, argument validation, page defaults and cursors, and raw Intercom 2.14 response envelopes.

| Action | Intercom request | Authority |
| --- | --- | --- |
| `list_contacts`, `get_contact` | `GET /contacts`, `GET /contacts/{id}` | Selected owner or installed app with an exact grant |
| `list_conversations`, `get_conversation` | `GET /conversations`, `GET /conversations/{id}` | Selected owner or installed app with an exact grant |
| `create_contact`, `update_contact` | `POST /contacts`, `PUT /contacts/{id}` | Existing write authority and exact Core approval |

Use a dedicated public OAuth-enabled Intercom Developer Hub app. In the authenticated browser launcher the Matrix owner chooses a data region before leaving for Intercom. Bind the choice to the pending consent with an atomic single-use claim. Use HTTPS with one-use OAuth state and the existing browser cookie proof. Send the authorization code and server-side client secret to Intercom’s single documented token endpoint. Pin all bearer requests to the selected regional API and accept only a matching `app.region` from `/me`. Bind the encrypted grant to the selected Matrix owner and the verified Intercom workspace `app.id_code` plus region. The Intercom installation belongs to the workspace and uninstallation can revoke the grant workspace-wide. Allow only one Matrix owner to hold a workspace grant. A failed consent keeps existing grants. The installation token has no refresh exchange. Matrix refresh validates the current workspace and asks for fresh consent when the token is expired or revoked.

| Boundary | Authentication and recovery |
| --- | --- |
| Connect and authorize form | Existing Matrix owner session and expiring owner-bound state. The region form uses a keyed proof, a bounded form body, and a fixed enum. |
| Public callback | Exact `GET` path, state scoped to Intercom, and a secure same-site browser proof. Preserve owner-deletion admission. |
| Actions, inventory and disconnect | Existing selected owner and connection identity, registered action schema, approval and scope checks. Retain the grant for explicit retry after an ambiguous uninstall response. |

Startup uses a separate encryption key and exact platform callback. Enable owner consent and legacy retirement independently through the shared flag evaluator. The regional OAuth and API URLs are fixed, reject redirects, and use bounded time and response size. Never replay a completed or ambiguous write. The existing grant lifecycle fences actions and cleanup. New grants require independent authorization, and legacy opaque accounts remain available for explicit Pipedream revocation. A retired legacy grant cannot connect, refresh, reappear through sync or webhooks, or authorize actions.

## Live validation and rollout

Confirm the public Intercom app's OAuth enablement and approval, register the platform callback, and select Read and list users and companies, Write users and companies, Read conversations, and Read one admin permissions. Intercom’s conversation access also reflects the installing teammate’s inbox permissions. Set `INTERCOM_CONNECT_OAUTH_CLIENT_ID`, `INTERCOM_CONNECT_OAUTH_CLIENT_SECRET`, `INTERCOM_CONNECT_OAUTH_CALLBACK_URL`, and a separate `INTERCOM_CONNECT_CREDENTIAL_ENCRYPTION_KEY`. Review the consent and cleanup journey with the Matrix integrations team and workspace owners. Qualify US, EU, and AU with dedicated workspaces before retirement, including code exchange from each region, `/me`, one read page and a continuation, read detail, an approved contact write, refresh, and uninstallation. Intercom development workspaces are US-only, so use approved EU and AU workspace fixtures for those regions. Verify the supported desktop and mobile surfaces and publish the public guide updates in the `FinnaAI/matrix-os-site` repository when rollout is reviewed.

- [OAuth setup](https://developers.intercom.com/docs/build-an-integration/learn-more/authentication/setting-up-oauth)
- [Regional REST API hosts](https://developers.intercom.com/docs/build-an-integration/learn-more/rest-apis)
- [Workspace identity](https://developers.intercom.com/docs/references/2.14/rest-api/api.intercom.io/admins/identifyadmin)
- [App installation and uninstallation](https://developers.intercom.com/docs/build-an-integration/learn-more/authentication/installing-uninstalling-apps)
