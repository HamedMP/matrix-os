# Matrix-owned Figma and PostHog connections

[ENG-91](https://linear.app/matrix-os/issue/ENG-91/validate-launch-integrations-end-to-end)

Matrix owns sign-in, credential storage, and tool execution for Figma and PostHog. Their settings, account diagnostics, and tools work without reaching Pipedream. Other apps keep their existing connection methods. Integration maintainers and users of the existing connections should review the reconnect experience and tool parity.

## User journey

- A user opens Connect Apps and sees one Figma entry and one PostHog entry. On an eligible personal computer, each opens provider consent and shows the direct account after return. A shared preview explains the personal connection restriction.
- Existing users can identify a legacy Figma or PostHog account and reconnect with the provider. Legacy credentials stay with the old provider until disconnected. New connects and reconnects use Matrix-owned credentials. After the rollout, legacy rows cannot authorize tool calls.
- PostHog retains its managed scope checks while adding the existing event-query and insight-creation operations. Figma preserves file and node reads and comment reads and writes through the REST API. Writes require the existing Matrix approval path and a provider grant.
- A user can refresh account status and disconnect. Missing or revoked credentials require explicit reconnection. Both apps use icons hosted by Matrix or the provider.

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
