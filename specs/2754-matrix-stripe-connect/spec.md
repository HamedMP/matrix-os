# Matrix-owned Stripe Connect Apps

Stripe account owners can install the Matrix Stripe App and keep the existing Connect Apps actions and account picker. The OAuth flow binds a Matrix owner to the Stripe account and mode confirmed by the token endpoint. Reconnect in the same Stripe account and mode updates that binding. Choosing another account creates another connection. Existing Pipedream grants stay separately identifiable during rollout.

| Matrix entry point | Authority |
| --- | --- |
| `POST /api/integrations/connect` | Authenticated Matrix owner and the Stripe OAuth rollout flag |
| `GET /api/integrations/stripe/oauth/authorize` | Same authenticated owner and a short-lived hashed state from Connect Apps |
| `GET /api/integrations/stripe/oauth/callback` | Single-use persisted state and the browser proof cookie, then an exact code exchange using the Matrix app installation key |
| Chat, scoped and installed-app reads, Core reads | Existing service/action and exact connection checks, then the bound Stripe account bearer |
| Customer create/update | Existing write authority and Core exact one-use approval when called from Core, with a connection revision check just before dispatch |
| Refresh, disconnect and account deletion | Existing exact owner, service and connection checks or admitted account-deletion worker |

Configure `STRIPE_CONNECT_OAUTH_CLIENT_ID`, `STRIPE_CONNECT_OAUTH_CALLBACK_URL`, `STRIPE_CONNECT_OAUTH_DEVELOPER_KEY`, and `STRIPE_CONNECT_CREDENTIAL_ENCRYPTION_KEY` in the platform runtime. Use Stripe Apps Marketplace OAuth with a dedicated app developer restricted key with Connect OAuth Write permission. Bind its public install client, callback and key to one configured environment and require the OAuth token response to match its live/test mode. Do not mix the billing Stripe key with installation credentials. Store the access and rotating refresh tokens using the existing encrypted integration store. Stripe grants the manifest permissions at install, and Matrix sends neither the developer key nor a caller-selected `Stripe-Account` to resource endpoints.

The Stripe App manifest requires `customer_read`, `customer_write`, `charge_read`, `payout_read`, `balance_read`, `invoice_read`, `subscription_read` and `payment_intent_read`. List balance transactions without expanding sources. The public action catalog has no payouts, refunds or payment writes. The direct transport preserves raw JSON, pagination, filters, and customer metadata form fields. Resource requests leave the API version to the merchant account setting, as in the legacy REST path. Hard-code the REST origin and route set, reject redirects, cap responses and enforce a 10-second deadline. Hold the existing exclusive refresh lease through rotating token persistence. A successful Stripe write with an unreadable response returns a completed receipt. Ambiguous requests are never replayed automatically.

Local disconnect erases the app tokens with the existing grant lease. The Stripe account administrator can uninstall the Matrix app under Installed apps in Stripe Dashboard to revoke the provider installation. Stripe's Connect-platform deauthorization API applies to a different connection type. Maintain an explicit legacy Pipedream disconnect while the retirement flag blocks new legacy connects, legacy use, and webhook and sync imports.

Validate in a dedicated Stripe External Test sandbox against the Stripe App manifest, matching test install client and restricted developer key. Confirm the full action catalog, mode, refresh, reinstallation, account selection and Stripe-side uninstall. Qualify browser consent and reconnect across Settings surfaces with `stripe-connect-matrix-oauth` before setting `stripe-connect-pipedream-retired` for the cohort. Ask an affected Stripe account administrator to review the consent permissions and reconnect flow. Document the rollout in a separate `FinnaAI/matrix-os-site` public docs PR.

- [Stripe Apps OAuth](https://docs.stripe.com/stripe-apps/api-authentication/oauth)
- [Stripe Apps permissions](https://docs.stripe.com/stripe-apps/reference/permissions)
- [Stripe restricted API keys](https://docs.stripe.com/keys/restricted-api-keys)
- [Uninstall a Stripe App](https://support.stripe.com/questions/how-can-i-uninstall-an-app)
- [Stripe API versioning](https://docs.stripe.com/api/versioning)
