# Matrix-owned Xero Connect Apps

A Matrix owner can authorize a Xero account in Connect Apps and continue using all eight existing actions with that account. The connector keeps the existing `xero_accounting_api` service ID and exposes the same request parameters and response envelopes. The accounting and integration maintainers should review the live demo-company run before rollout.

| Action | Xero request |
| --- | --- |
| `list_organizations` | `GET /connections`. Return the original array after checking its tenant IDs. |
| `list_invoices`, `list_contacts`, `list_bank_transactions`, `list_payments` | `GET /api.xro/2.0/{resource}` with the existing `page` and `pageSize` values. Invoice lists retain `summaryOnly=true`. |
| `get_invoice` | `GET /api.xro/2.0/Invoices/{invoiceId}` |
| `create_contact` | `PUT /api.xro/2.0/Contacts` with one approved contact profile |
| `update_contact` | `POST /api.xro/2.0/Contacts/{contactId}` with the approved profile fields |

## Authorization

| Surface | Authority |
| --- | --- |
| Connection start and browser launcher | Authenticated Matrix owner with an enabled connector. The launcher binds to the account that started consent. |
| OAuth callback | Public HTTPS GET at `/api/integrations/xero/oauth/callback`. Require one-use state, the matching browser proof, the S256 verifier, and an eligible owner at persisting time. |
| Actions, refresh, disconnect | Exact owner and connection in the shared encrypted Connect Apps store. Verify Xero identity through its fixed OpenID UserInfo endpoint after code exchange and refresh. Bind the stored grant to that Xero subject. |
| Tenant-scoped actions | Fetch current `/connections` with that grant without a tenant header. Validate the response and require the requested tenant in the list before dispatch with `xero-tenant-id`. Preserve installed-app read restrictions and existing Core one-use write approvals. |

The dedicated Xero web app requests `openid`, `email`, `offline_access`, `accounting.invoices.read`, `accounting.payments.read`, `accounting.banktransactions.read`, and `accounting.contacts`. It requests only read access for transactions and can mutate only the two registered contact actions. Matrix verifies credential revisions immediately before dispatch and does not replay a dispatched write. Network requests target the fixed Xero origins with a 10-second deadline, redirect rejection, and capped JSON. The shared store serializes rotating refresh per connection, so a failed refresh or disconnect cannot transfer authority to another row. Confirmed upstream revocation removes the grant. An ambiguous disconnect leaves a blocked grant for an explicit retry. Provider details and credentials stay out of responses.

## Local and live qualification

Run consent, all action formats, live tenant-list changes, owner isolation, exact Core approval, and legacy retirement against the local integration fixtures. Release qualification uses a dedicated confidential Xero web app and a Xero Demo Company. Register the exact callback, configure `XERO_CONNECT_OAUTH_CLIENT_ID`, `XERO_CONNECT_OAUTH_CLIENT_SECRET`, `XERO_CONNECT_OAUTH_CALLBACK_URL`, and a separate `XERO_CONNECT_CREDENTIAL_ENCRYPTION_KEY`, and enable `xero-connect-matrix-oauth` for a test owner. Exercise the consent, company listing, read calls, one approved update to a demo contact, refresh, and disconnect. Confirm that configured Xero app capacity supports the rollout cohort. Confirm approval for the Matrix app use case and its vendor icon, and record user consent before sharing Xero API data with third-party processors. Xero excludes API data from model training and fine-tuning. Verify the affected Web, Electron, and mobile journeys on a reviewed runtime.

Existing Pipedream accounts need a new Matrix authorization. Enable `xero-connect-pipedream-retired` for the intended owners after successful reauthorization. The legacy row remains visible and explicitly revocable during cleanup, while legacy calls, refresh, sync and new imports are blocked. Update the public Connect Apps guide in a separate `FinnaAI/matrix-os-site` PR when the rollout is qualified.

- [Xero OAuth and app tiers](https://developer.xero.com/documentation/guides/oauth2/overview)
- [Xero identity and endpoint metadata](https://identity.xero.com/.well-known/openid-configuration)
- [Xero granular scopes](https://developer.xero.com/documentation/guides/oauth2/scopes/)
- [Xero connection and revocation behavior](https://developer.xero.com/documentation/best-practices/managing-connections/connections/)
- [Xero Developer Platform Terms](https://developer.xero.com/xero-developer-platform-terms-conditions)
- [Xero Demo Company setup](https://developer.xero.com/documentation/getting-started-guide/)
