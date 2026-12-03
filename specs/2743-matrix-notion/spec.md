# Matrix-owned Notion connections

Owners can link the Notion workspace and pages they select in Notion, choose the exact account when multiple connections exist, and continue using all seven Connect Apps actions without a Pipedream client once reconnected. Preserve the existing request and response shape, pagination, and Matrix Core write approvals. An old connection stays available for explicit disconnect and temporarily remains callable until the owner's retirement flag is enabled.

The separate Notion MCP preset remains available. Its tool-level interface does not supply the raw block listings, page objects, and database query results the Connect Apps contracts use. The REST actions keep the existing Notion API version `2022-06-28`. Notion documents the legacy database endpoint and the multi-data-source limitation. Choosing a particular data source requires a future change to that action's input contract. [Legacy query reference](https://developers.notion.com/reference/post-database-query) · [Notion MCP overview](https://developers.notion.com/guides/mcp/overview)

Integration maintainers and owners of representative workspaces should review the page picker, consent, and reconnect behavior before rollout.

| Boundary | Access and validation |
| --- | --- |
| Connect, inventory, refresh, disconnect | Matrix owner session and exact connected account. Accept the existing mobile return target. Persist provider workspace and consenting user IDs as the account subject. |
| Notion authorize and callback | Owner session for the launcher. Allow the exact GET callback, require a single-use hashed state and browser proof, and exchange the code server-side with the registered confidential client. |
| Action execution | Registry action and request validation, owner binding, and existing Core approval for writes. Provider enforces app capabilities and selection of shared pages. Installed apps retain scoped reads. |
| Legacy cleanup | Existing webhook proof and owner revocation. Retired accounts cannot be imported, refreshed, or used for actions. |

Platform installs the provider from `NOTION_OAUTH_CLIENT_ID`, `NOTION_OAUTH_CLIENT_SECRET`, `NOTION_OAUTH_CALLBACK_URL`, and `NOTION_CREDENTIAL_ENCRYPTION_KEY`. The two independent PostHog flags `notion-matrix-oauth` and `notion-pipedream-retired` default off. Gateway reuses the owner-scoped encrypted Workspace grant store, expiry sweep, refresh lease, and revocation path. The shared consent accepts eight pending attempts per owner and expires them after ten minutes. OAuth exchanges and API requests go only to fixed Notion HTTPS endpoints with a 10-second deadline and capped replies. Never replay a provider write after failure. The refresh operation verifies the same Notion subject before committing the replacement tokens. Failures return a generic message, and pending or failed legacy account cleanup remains available to retry.

Local qualification covers provider request wiring, raw payloads, wrong-owner selection, refresh token rotation, approval, and staged cleanup against synthetic provider responses. Before review, qualify real consent and scoped read/write behavior through a dedicated Notion OAuth integration and a reviewed test runtime. Capture the applicable Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile journeys. Add the public Connect Apps guide update to the site repository in a companion PR. [Notion OAuth guide](https://developers.notion.com/guides/authorization/overview)
