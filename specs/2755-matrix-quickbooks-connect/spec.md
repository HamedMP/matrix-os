# Matrix-managed QuickBooks Online Connect Apps

A Matrix owner can authorize a QuickBooks Online company through a Matrix-owned Intuit OAuth app and use the existing Connect Apps actions. Connect Apps lists each verified company separately. Chat, installed-app reads, and Matrix Core retain their existing account selection and approval rules. Users reconnect from Settings when their previous grant belongs to the legacy connector.

| Action | Intuit request | Authority |
| --- | --- | --- |
| `get_company` | `GET /v3/company/{realmId}/companyinfo/{realmId}` | Owner or scoped installed app with the selected company |
| `list_invoices`, `list_customers`, `list_bills`, `list_payments`, `list_purchases`, `list_accounts` | `GET /v3/company/{realmId}/query` with fixed entity and bounded paging values | Same read authority |
| `get_invoice` | `GET /v3/company/{realmId}/invoice/{invoiceId}` | Same read authority |
| `create_customer`, `update_customer` | `POST /v3/company/{realmId}/customer`. Update passes the approved ID, `SyncToken` and sparse fields. | Selected owner with the existing write approval |

## Authorization and lifecycle

| Route | Authorization |
| --- | --- |
| `POST /api/integrations/connect` | Signed Matrix owner, installed capability, owner rollout flag |
| `GET /api/integrations/quickbooks/oauth/authorize` | Same owner and active one-use consent state |
| `GET /api/integrations/quickbooks/oauth/callback` | Public exact path, expiring state and browser proof. A successful response requires one numeric `realmId`. Intuit's documented confidential application flow does not advertise PKCE. |
| Existing call, scoped read, refresh and delete routes | Existing Matrix connection and scope checks. Company action arguments must equal the previously verified realm. Account-deletion cleanup uses the same revoker. |

The platform loads one dedicated Intuit client and a separate encryption key. The connector requests the accounting scope, exchanges the code only once, and verifies the returned access token with CompanyInfo at the exact realm and selected environment before saving it. The CompanyInfo resource ID is independent from the realm ID in its URL. Matrix encrypts the credential with its owner, connection and provider binding. The persisted subject includes the environment and realm so a sandbox grant cannot execute on the production API host or collide with a production grant.

The route rejects wrong-company arguments before refresh or accounting requests. The adapter reuses the existing action catalog and minor version 75. Requests have deadlines, bounded responses and fixed destinations. Rotating refreshes use the existing revision lease and store the newest token. An ambiguous write is never replayed. A failed revoke keeps the grant unavailable and retryable. Retirement blocks legacy actions, refresh, automatic import and new legacy connects while preserving explicit owner cleanup.

## Local and sandbox qualification

Exercise both read and write authority with the local Intuit HTTP fixture. Cover exact company resolution, a different CompanyInfo object ID, cross-owner and cross-realm requests, clock expiry, token rotation, approval replay, malformed callback binding, and failure recovery. The legacy and direct grants remain independently selectable before retirement. Existing Pipedream grants require a new Intuit consent instead of credential transfer.

Configure `QUICKBOOKS_CONNECT_OAUTH_CLIENT_ID`, `QUICKBOOKS_CONNECT_OAUTH_CLIENT_SECRET`, `QUICKBOOKS_CONNECT_OAUTH_CALLBACK_URL`, `QUICKBOOKS_CONNECT_CREDENTIAL_ENCRYPTION_KEY`, and `QUICKBOOKS_CONNECT_ENVIRONMENT` (`sandbox` or `production`). Register the exact Matrix callback on the corresponding Intuit app credentials. Use the `quickbooks-connect-matrix-oauth` owner flag for the review cohort and use `quickbooks-connect-pipedream-retired` after reconnection is verified. For the live-account rollout, complete the Intuit production application requirements first.

Review connection, inventory, customer approval, refresh and cleanup with the integration maintainers and owners of representative sandbox companies before rollout. Verify the affected Web, Electron and Native Mobile surfaces on a reviewed test runtime. Update the public Connect Apps guide in the site repository after live verification.

[Intuit OAuth](https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0) · [CompanyInfo](https://developer.intuit.com/docs/api/accounting/CompanyInfo) · [Customer](https://developer.intuit.com/docs/api/accounting/Customer)
