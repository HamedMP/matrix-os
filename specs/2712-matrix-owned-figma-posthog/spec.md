# Matrix-owned Figma and PostHog connections

[ENG-91](https://linear.app/matrix-os/issue/ENG-91/validate-launch-integrations-end-to-end)

Matrix owns sign-in, credential storage, and tool execution for Figma and PostHog. Their settings, account diagnostics, and tools work without reaching Pipedream. Other apps keep their existing connection methods. Integration maintainers and users of the existing connections should review the reconnect experience and tool parity.

## User journey

- A user opens Connect Apps and sees one Figma entry and one PostHog entry. On an eligible personal computer, each opens provider consent and shows the direct account after return. A shared preview explains the personal connection restriction.
- Existing users can identify a legacy Figma or PostHog account and reconnect with the provider. Legacy credentials stay with the old provider until disconnected. New connects and reconnects use Matrix-owned credentials. After the rollout, legacy rows cannot authorize tool calls.
- PostHog retains managed scope checks for event queries and saved insights. Connect Apps and Matrix Core use the same bounded actions and pin analytics requests to the selected project. Core writes require approval for the connection revision and exact arguments. Figma preserves file and node reads and comment reads and writes through the REST API. Writes require the existing Matrix approval path and a provider grant.
- Reauthorizing a Matrix Figma connection must use the same Figma account. If the owner selects a different account in consent, the existing connection keeps its identity and prior access state. The owner disconnects before switching accounts. An existing grant remains usable if consent is abandoned or the token exchange fails. Consent exchanges and grant refreshes use the same revision and credential fences.
- Existing native Figma grants created before Matrix recorded the provider account ID remain usable while valid. Owners disconnect those records before starting new consent, since the original identity cannot be verified under the existing scopes.
- A user can refresh account status and disconnect. Missing or revoked credentials require explicit reconnection. Both apps use icons hosted by Matrix or the provider.

## Saved PostHog calls using MCP

Reconnect to the intended PostHog account and region. Save the new connection ID with general calls or save the account snapshot with scoped reads. Remove the old REST `region` parameter after confirming the OAuth account's region. Project-specific calls require the saved project ID. The gateway accepts the six existing action names on an explicitly rebound request. `update_insight` reaches `update_insight_metadata` with the same name and description. Core callers select the new OAuth service in Core discovery and obtain a fresh approval for an update.

The native `list_insights` supports `limit` and `offset`. `list_projects` lists authorized projects in the current PostHog organization and takes no REST pagination parameters. PostHog's native insight descriptions are limited to 400 characters. Caller parameters and provider results follow the [PostHog MCP contract](https://posthog.com/docs/model-context-protocol/tools).

## Regional REST OAuth

The PostHog Connect button opens an owner-authenticated browser page with installed cloud regions and the MCP connection option when REST is available. The page returns to the owner after sign-in. PostHog's existing Connect Apps ID also accepts an explicit `region` of `us` or `eu` for API callers starting REST consent. The configured regional client creates a separate grant. The owner selects the regional account and saves its new connection ID or scoped account snapshot. When a caller omits the region, an exact regional connection fixes the target. Previously issued personal keys and MCP grants cannot authorize a regional REST action. Core discovers the regional connection separately and requires fresh, exact write approvals.

The direct calls preserve the two paginated lists, insight read, synchronous trends query, insight create and metadata update. Requests use the selected regional API origin, and project paths use the exact saved ID. Provider access controls and consent scopes apply, with Matrix checking reported project and organization restrictions. The original 4,096-character validation exceeded PostHog's 400-character database limit. Matrix rejects overlong descriptions without altering their contents. [PostHog REST and OAuth](https://posthog.com/docs/api/oauth) · [Insight model](https://github.com/PostHog/posthog/blob/master/products/product_analytics/backend/models/insight.py)

| Endpoint | Authority and failure policy |
| --- | --- |
| Connect and OAuth callback | Owner starts PKCE on a configured region. Encrypted state binds owner, regional connection, client and verifier. A revision claim consumes state before exchange. |
| REST call and scoped read | Existing owner and organization checks. Exact regional row, bounded action schema, scope and project checks precede dispatch. Core writes require a one-use approval for that row revision and argument digest. |
| Refresh and disconnect | Token refresh is fenced against concurrent refresh or disconnection. Disconnect disables the row before provider revocation and retries from the disabled row if revocation fails. |

Startup adds regional REST grants to the existing owner credential store, OAuth callback and account-deletion path. Install a confidential PostHog OAuth client in each desired region with the existing Matrix OAuth callback. Configure `POSTHOG_REST_US_CLIENT_ID` and `POSTHOG_REST_US_CLIENT_SECRET` for US, or `POSTHOG_REST_EU_CLIENT_ID` and `POSTHOG_REST_EU_CLIENT_SECRET` for EU. Requests use fixed HTTPS origins, reject redirects, and cap response bytes and time. The regional project list follows PostHog's access rules for the token's chosen project or organization scopes. Qualify both configured regions with dedicated live test accounts before rollout. Integration maintainers and owners of saved regional calls should review the reconnect flow.

## Verification

| Scenario | Expected result |
| --- | --- |
| Fresh authorize, list, and use a tool | Owner sees the active account and the same actions from Settings and the agent integration layer. No Pipedream credentials or requests are needed for either app. |
| Reconnect a legacy account | User sees the replacement and can disconnect the previous credential. Tools cannot silently fall back to the old account after cutover. |
| Expired token, concurrent refresh, invalid callback, or removal | Refresh is fenced, OAuth state is owner-bound and single-use, and a late callback cannot revive a disconnected account. Errors use safe copy. |
| User explicitly approves an action | Project or file is within the provider-granted account and requested scopes. Denied actions produce no provider write. |
| Shared preview, another owner, or unavailable configuration | Personal connection boundaries hold. Catalog and other eligible connections remain usable. |

Exercise Web Canvas, Web Desktop, Electron Desktop, Web Mobile, and Native Mobile, plus the existing agent integration entry points. Use first-party test accounts for live qualification. Figma public REST OAuth requires provider review. Its remote MCP client approval is separate from the REST app. Update the public Connect Apps guide in the site repository.

## Wiring and security

| Endpoint | Authority and validation |
| --- | --- |
| Integration catalog | Public service metadata only. Entries depend on available connector configuration. |
| Integration inventory, connect, sync, status, and disconnect | Existing owner-authenticated platform routes. Bound request bodies and validated identifiers. Shared previews cannot open personal connections. |
| Scoped read and agent integration call | Existing owner and organization checks. Registry validates action and parameters. Writes also require Matrix and provider approval. |
| Provider OAuth callback | Exact registered HTTPS callback. Exchange a validated code only after claiming expiring, owner-bound state. |

The platform starts Matrix-owned routes independently of legacy Pipedream setup. Managed apps use the encrypted credential store and existing owner-bound dispatch. Provider traffic uses fixed HTTPS endpoints, bounded reads, timeouts, and safe errors. No database transaction spans a provider request. Compare-and-swap claims fence token exchanges, refresh, and disconnect. A failed or expired claim cannot publish an active account. Teardown reuses the owner account-deletion path.


## OAuth deployment

Register the exact platform `MCP_OAUTH_CALLBACK_URL` for the Matrix Figma REST app. Request `file_content:read`, `file_comments:read`, and `file_comments:write`. Cloud Run takes the client ID from `FIGMA_OAUTH_CLIENT_ID` and the credential from the configured version of `figma-oauth-client-secret`. The tagged platform preview uses the separate `FIGMA_PREVIEW_OAUTH_CLIENT_ID` and `figma-oauth-client-secret-preview` bindings. Configure the preview app for the tagged API callback before using a test account. Leave the Figma cutover deployment pending until those bindings and the applicable provider approval are verified.

For Matrix Core, Figma file tools use the stored provider grant under the existing revision-bound tool policies. Posting a comment requires an owner approval for that exact request. No custom MCP projection or remote MCP registration is required for the Figma REST tools. Figma file permission and throttling errors surface through safe Matrix responses. Throttling carries only a validated retry delay.

## Upgrade safety

Before traffic moves, the tagged platform candidate must report its own revision and the authenticated integration check must pass. The check reads only whether affected connections exist. Non-revoked legacy installations need the corresponding Matrix broker, callback, Connect Apps and Core routes. Previously connected Figma accounts require the configured Figma client. The check must fail closed if installation state is unreadable. It never calls a provider or changes a connection. When it fails, the operator-authenticated reply lists every blocking condition as a fixed code from a closed list, such as `figma_client_not_configured`. The reply never includes rows, counts, ids or error text, and the platform logs the same codes. The deploy log prints only listed codes, and for the Figma code it names the setting to add.

The launch-readiness route delegates the database check to the integration module. Keep future bootstrap checks there and extract the preset registry from platform startup before adding further provider wiring.

For regional PostHog accounts, bind each installed region to its own client and pinned secret version. A missing US or EU configuration must block promotion only if that region already has an activated grant. Preview uses dedicated clients. An agent may read through an explicit, unique account label. A saved legacy call still requires its connection ID. Fresh hosted PostHog consent changes the Connect Apps selection ID so saved calls require deliberate reselection. Routine token refresh keeps that ID.
