# Spec 2796: Apple In-App Purchase on Native Mobile (iOS)

**Status**: Draft for Hamed's review. **Ticket**: [ENG-778](https://linear.app/matrix-os/issue/ENG-778). **Plan**: [`plan.md`](./plan.md). **Design**: Figma Mobile app `DaaEbN79NQHN4HXa5Upgg5`, page `3732:2`, sections "iOS · 6 · Plans and purchase" (`4001:1762`) and "iOS · 7 · Billing and credit" (`4001:1763`), plus edited frames 3.1, 3.4, 3.7, 3.8 and dark 5.5. Node IDs are listed under Journeys and frames.

## Goal

Owners on iPhone and iPad can buy a Starter, Builder or Max computer and Matrix AI credit with Apple In-App Purchase (IAP), restore it, and manage it. The platform verifies every purchase and Apple notification on the server and keeps one source of truth for entitlements and credit. Web checkout through Stripe does not change.

**Why now**: App Review rejected iOS build 1.0 (21) on 2026-11-19 under guideline **3.1.1**. The app gives access to subscriptions bought on the web that cannot be bought in the app. Guideline **3.1.3(b)** (multiplatform services) allows that access only when the same items are also offered with IAP.

## Supersedes for iOS

This spec replaces these statements for Native Mobile on iOS. They still apply to Android.

| Statement | Where |
| --- | --- |
| Store Purchase Policy: native builds show no prices, purchase links or purchase copy | `docs/dev/mobile-shell.md` § Store Purchase Policy. Rewritten in plan layer E5 together with the mobile code, not in the spec PR |
| LC-9: Native Mobile Billing shows no price, purchase link or purchase copy | spec 2792 |
| MB-A3 "Native Mobile shows only the free plan" and parity exception 2 "Native has no purchase UI (App Store 3.1.3(f))" | spec 2794 |
| Non-goal "In-app purchase on Native Mobile" | spec 2727 |

## Non-goals

- Google Play Billing (see Surfaces).
- Buying extra computers (a second runtime slot) in the app: they stay web only in v1 (Decisions).
- Annual plans (spec 2792 Q10). They can be added to the same subscription group later.
- Moving an existing Stripe subscriber to the App Store, or the other way round. The App Store takeover under Double-billing guards only resolves a purchase race; it is not a migration path.
- Free-to-paid upgrade through IAP. It waits for ENG-606 (see Dependencies).
- Link-outs to web checkout on the US storefront: none in v1 (Decisions).
- Turning Streamlined Purchasing off (App Store Connect setup). Optional later, once the first build with purchases is approved: try turning it off again. Before creating any win-back offer or contingent pricing, either turn it off or test the unclaimed-purchase path (Purchases without a token) with a real out-of-app sandbox purchase.
- Sending consumption data for refund requests (`sendConsumptionInformation`). Apple accepts it only with `customerConsented: true` and requires valid opt-in consent from the customer first, so it needs an in-app consent flow before it can be added. Until then Apple decides refunds without our data.

## Product catalog

One subscription group, **Matrix computer**, so an Apple ID has at most one active plan. Apple applies upgrades at once (prorated) and downgrades at the next renewal. Family Sharing is off for every product, because shared purchases arrive without our `appAccountToken`.

| Product ID | Type | Matrix item | Group level |
| --- | --- | --- | --- |
| `com.matrixos.mobile.plan.max.monthly` | Auto-renewable, 1 month | `matrix_max` | 1 (highest) |
| `com.matrixos.mobile.plan.builder.monthly` | Auto-renewable, 1 month | `matrix_builder` | 2 |
| `com.matrixos.mobile.plan.starter.monthly` | Auto-renewable, 1 month | `matrix_starter` | 3 |
| `com.matrixos.mobile.credit.usd5` | Consumable | AI credit pack `usd_5` | — |
| `com.matrixos.mobile.credit.usd10` | Consumable | AI credit pack `usd_10` | — |
| `com.matrixos.mobile.credit.usd25` | Consumable | AI credit pack `usd_25` | — |

- The mapping lives in one contract, `packages/contracts/src/app-store-catalog.ts`. The server rejects any product ID that is not in it.
- Plan shapes, regions and AI allowances are the catalog entries in `billing-catalog.ts`, including the spec 2792 LC-3 changes. The App Store product decides the plan only. The region comes from the purchase intent.
- Prices shown in the app always come from StoreKit (localized), never from our server. The US price points are under Decisions.
- Credit never expires (3.1.1). It is granted to the owner's account, so it shows on every surface and needs no restore.
- No introductory offers and no free trial in v1, matching the web (Decisions).

## Journeys and frames

| Frame | Name | Node |
| --- | --- | --- |
| Section 6 | iOS · 6 · Plans and purchase | `4001:1762` |
| 6.1 | Choose your computer | `4002:1762` |
| 6.2 | App Store purchase sheet | `4004:1788` |
| 6.3 | Waiting for approval | `4007:1853` |
| 6.4 | Confirming your purchase | `4007:2066` |
| 6.5 | Purchase didn't go through; "We couldn't confirm your purchase" when StoreKit's error can't tell whether Apple charged | `4007:2094` |
| 6.6a | Nothing to restore | `4004:1908` |
| 6.6b | Subscription belongs to another account | `4007:2213` |
| 6.7a | Plans didn't load | `4007:2332` |
| 6.7b | Purchases are turned off | `4007:2455` |
| 6.8 | Already billed on the web (read-only Settings → Billing) | `4009:2545` |
| 6.9 | iPad (6.1) | `4013:2241` |
| 6.10a | Dark 6.1 | `4013:2432` |
| 6.10b | Dark 6.4 | `4013:2530` |
| Section 7 | iOS · 7 · Billing and credit | `4001:1763` |
| 7.1 | Billing for an App Store subscriber | `4009:2168` |
| 7.2 | Change plan | `4011:2111` |
| 7.3a | Apple couldn't renew | `4009:2285` |
| 7.3b | Plan has ended | `4009:2403` |
| 7.4 | Billing for a Free owner | `4009:2508` |
| 7.5 | Buy AI credit | `4011:2322` |
| 7.6 | Credit added | `4011:2474` |
| 7.7 | Delete account with an App Store subscription | `4011:2624` |
| 3.1, 3.8, dark 5.5 (edited) | Set up your free computer; its account menu (3.8) and dark version (5.5) gain "See paid plans" | `3813:1528`, `3813:2131`, `3818:2213` |
| 3.4 (edited) | Free computers are at capacity, gains "Choose a paid plan" | `3813:1686` |
| 3.7 (edited) | Free computers are invite-only for now, gains "Choose a paid plan" | `3813:2051` |

| # | Journey | Entry | Frames | Outcome |
| --- | --- | --- | --- | --- |
| J1 | New account picks a paid computer before free setup | 3.1 "Set up your free computer" (also 3.8 and dark 5.5), new "See paid plans" button | 6.1 → 6.2 → 6.4 → provisioning | Paid entitlement and provisioning start; the free computer is never created |
| J2 | No active plan (`plan_required`) | `PlanRequired` in `JourneyGate.tsx` | 6.1 → 6.2 → 6.4 | Same as J1. An owner whose App Store plan ended reads 7.3b's reason here instead of "No active plan"; if their paused computer still exists, 6.1 sells only the plans it can deliver, where it runs |
| J3 | Free computers at capacity (`busy`) | 3.4, new "Choose a paid plan" | 6.1 → 6.2 → 6.4 | Same as J1 |
| J4 | Free computers invite-only (`invite_required`) | 3.7, new "Choose a paid plan" | 6.1 → 6.2 → 6.4 | Same as J1 |
| J5 | Ask to Buy, or a purchase waiting for the bank | 6.2 | 6.3 "Purchase pending" (Figma: "Waiting for approval") | The app can be closed. The purchase is fulfilled when Apple approves it, through the listener or the notification |
| J6 | Purchase fails, can't be confirmed, or is cancelled | 6.2 | 6.5 | A failure that proves nothing was bought (before Apple's sheet, or a StoreKit error raised before any charge): "Purchase didn't go through", nothing is charged or granted. An error that can't tell whether Apple charged (network, unknown): "We couldn't confirm your purchase. If Apple charged you, your plan will start on its own. If not, you can try again.", with the same Try again and Back to plans; the intent stays held and Free stays off, and a late charge is applied without the owner (the root listener, the next launch, or Apple's notification by the purchase's token). Billing says the same in an alert after a plan change, and "your credit will be added on its own" after a credit pack. Cancel returns to 6.1 silently |
| J7 | Restore | "Restore purchases" on 6.1, 7.1 and 7.4 | 6.6a, 6.6b | Active subscription linked to this account: Billing refreshes. A purchase made outside the app that no account has claimed yet is claimed for this account (see Binding), then Billing refreshes. Linked to another Matrix account: 6.6b says to sign in with that account or contact support (the account may have been deleted). Nothing found: 6.6a "Nothing to restore" |
| J8 | Billing for an App Store subscriber | Settings → Billing | 7.1, 7.2 | Shows plan, computer, renewal date and "Billed by the App Store". The date reads "Renews", "Changes to Starter" while a smaller plan is scheduled, or "Ends" once renewal is off. "Change plan" opens 7.2 with the plans the running computer fits: an upgrade applies at once, a downgrade at the next renewal. "Manage subscription" opens Apple's subscription sheet, and what the owner did there shows by itself |
| J9 | Renewal problem or expiry | Billing, journey | 7.3a, 7.3b | 7.3a (grace period): "Update your payment in the App Store", access continues. 7.3b (after grace or expiry): the computer is paused and the owner can choose a plan again (J2), for that same computer. Files are kept as the web keeps them for a lapsed plan, and 7.3b promises nothing more (Decisions) |
| J10 | Buy AI credit (paid owners, while credit is on sale: Decisions 9) | Billing 7.1, the model picker "Buy credit" (page `1:2`, C3 `30:1139`), out-of-credit notice (2794 MB-C7) | 7.5 → 6.2 → 7.6 | Credit added to the ledger and shown on every surface. Deferred: the model picker and out-of-credit entry points ship in a follow-up; Billing 7.1 is the entry point until then |
| J11 | Free owner opens Billing | Settings → Billing | 7.4 | Restore purchases is offered (J7). "See plans" stays hidden until ENG-606 opens free-to-paid upgrade. No Buy credit. A restored active subscription on a free computer follows the iOS Settings resubscribe row under Double-billing guards |
| J12 | Already billed on the web | Settings → Billing for a Stripe subscriber, and any purchase entry point that gets `billed_elsewhere` | 6.8 | A read-only Billing page: the account is billed on the web (a plan, or a checkout still open) and is managed from a computer. No purchase button, no web link |
| J13 | Purchases unavailable | Any purchase entry point | 6.7a, 6.7b | 6.7a "Plans didn't load" (StoreKit or our server unreachable) with Try again. 6.7b "Purchases are turned off" (`canPurchaseInApp` false: flag or capability off). Existing access is unchanged |
| J14 | Delete account with an active App Store subscription | Settings → Delete account | 7.7 | Before confirming: "Apple keeps billing until you cancel" plus a "Manage subscription" button (5.1.1(v)). Deletion is never blocked by the subscription |
| J15 | Refund or revoke | Apple notification | — | Subscription: access ends now, like a lapsed plan. Credit: the unspent part of that pack is removed |

iPad uses the same flow (6.9). Dark mode: 6.10a (6.1) and 6.10b (6.4). Every frame follows `docs/dev/mobile-shell.md` and the existing onboarding components.

**Paywall disclosure (3.1.2)** on 6.1 and 7.2: plan name, "1 month", the renewal price as the most prominent price, auto-renew terms, Terms of Use (EULA) and Privacy links, and Restore purchases.

## Surfaces

| Surface | What it gets |
| --- | --- |
| Native Mobile (iOS, iPhone and iPad) | Full purchase UI: J1–J15 |
| Native Mobile (Android) | Consumption only: no prices, no purchase buttons or links. Delete account tells an owner whose plan Apple bills that Apple keeps billing until they cancel it in Settings on their iPhone or iPad (7.7, no Manage subscription button). Google Play allows apps that only use access bought elsewhere when they show no purchase calls to action. Selling on Android would need Play Billing outside the US, which is a separate later stack |
| Web Desktop, Web Canvas, Electron Desktop, Web Mobile | Stripe checkout unchanged. An App Store subscriber sees the plan read-only with "Billed by the App Store, manage it on your iPhone or iPad" and a link to Apple's subscription page. The Stripe portal and Stripe checkout are hidden for that owner while Apple bills the plan, grace and billing retry included, with the same states and copy as iOS (7.1, 7.3a, 7.3b). Once the plan has ended, the page says so and offers web checkout again. These clients ask for `entitlementSourceVersion=2`; without it the server still shows such a plan as `override` |

### Surface matrix

| Surface | UI | Behavior | State/recovery | Automated tests | Real evidence |
| --- | --- | --- | --- | --- | --- |
| Web Canvas | pass: read-only App Store plan | pass | pass | Vitest on the shared Billing derivation | preview VPS capture |
| Web Desktop | pass: read-only App Store plan | pass | pass | Vitest + Playwright | preview VPS capture |
| Electron Desktop | pass: read-only App Store plan | pass | pass | Vitest | Mac capture |
| Web Mobile | pass: read-only App Store plan | pass | pass | Playwright iPhone viewport | preview VPS capture |
| Native Mobile | pass: iOS purchase UI; Android sells nothing and shows 7.7's notice | pass | pass | Jest on real screens; platform route tests | sandbox purchases on a physical iPhone and iPad |

## Data model

New entitlement source **`app_store`**, beside `stripe`, `override` and `free` (`billing.ts`). `getRuntimeAccessDecision` stays source-agnostic. The existing grace rule applies: access lasts until the period end plus 3 days, so Apple's Billing Grace Period is set to **3 days** to match.

New tables (`packages/platform/src/database/migrations/app-store.ts`):

| Table | Key | Holds |
| --- | --- | --- |
| `app_store_accounts` | `clerk_user_id` PK, `app_account_token` UUID UNIQUE | The per-owner UUID sent as `appAccountToken`. Generated once on the server (Clerk IDs are not UUIDs) |
| `app_store_purchase_intents` | `intent_id` UUID PK | Owner, product, plan or pack, region, runtime slot (`primary`), status (`open`, `fulfilled`, `expired`, `replaced`, `released`, `refused`), `replaces_intent_id` (the intent it replaced), `expires_at` (24 h). A partial unique index allows one `open` plan intent per owner |
| `app_store_subscriptions` | `original_transaction_id` PK | Owner, product, plan, status, `expires_at`, `grace_expires_at`, `auto_renew`, `renewal_product_id` (the product the next renewal moves to, when it differs), `environment`, `last_signed_at`, `revision` |
| `app_store_transactions` | `transaction_id` PK | `original_transaction_id`, owner, product, type, purchase and revocation dates, `environment`, outcome |
| `app_store_notifications` | `notification_uuid` PK | Type, subtype, `original_transaction_id`, `environment`, `signed_date`, `received_at`, `processed_at`, outcome (`applied`, `unclaimed`, `refused`, `recorded`) |

Changes to existing tables:

- `billing_entitlements.source` accepts `app_store`. `upsertBillingEntitlement` refuses to replace an active entitlement from another paid source. The one exception is the App Store takeover of a Stripe slot (see Double-billing guards), which is its own named write, never a plain upsert.
- `billing_runtime_actions`: `stripe_subscription_id` becomes nullable and `app_store_original_transaction_id` is added, with a CHECK that exactly one is set.
- Stripe subscriptions that raced an App Store plan are queued in their own table, `app_store_stripe_conflicts`, keyed by the Stripe subscription (`app-store/stripe-conflicts.ts`, swept by `app-store/conflict-sweep.ts` every 5 minutes). The ENG-520 compensation rows (`billing_free_owner_compensations`) are keyed by checkout session and need a checkout attempt, which a takeover does not have, so they are not reused. The refund targets every charge of the billing period the conflict began in (the invoice that opened the period and each paid invoice after it) instead of the checkout session's first invoice. Each pass reads the refunds from Stripe, and a refund webhook finds its row by the subscription the refund names in its metadata, so a conflict can hold several refunds. Lifecycle, retries and alerts copy ENG-520's; the row is due at `next_attempt_at` and leased only while a sweep works on it, and the lease is renewed before a resize. Account deletion keeps the row, without its owner, so the refund still completes.
- Credit grants reuse `ai_funded_credit_ledger` with `kind = 'addon_grant'`, `entry_id = 'appstore:<transactionId>'`, `source_reference = <transactionId>`, no expiry.

**Status response versioning**: released app builds parse `MatrixBillingPublicEntitlementSchema` strictly, so `GET /billing/status` adds `entitlementSourceVersion=2`, the same pattern as `trialOfferVersion`. Without it, an `app_store` entitlement is projected as `override` with `portalAvailable: false`. With it, the response adds `source: 'app_store'`, an `appStore` block (product, `autoRenew`, `expiresAt`, `inGracePeriod`, and `machine`: the size of the computer as it runs, from its server type in the same runtime catalog the offer is sized from, null before it is built) and `canPurchaseInApp`.

Builds that ask for version 2 parse it strictly too, so the scheduled plan change has its own version: `entitlementSourceVersion=3` is version 2 plus `appStore.renewalPlanSlug`, the plan the next renewal moves to. It is null when the plan renews as it is, when renewal is off, when the subscription ended, and for a product Matrix does not sell. Version 2 answers stay exactly as they were. A platform that does not know version 3 answers 400, so the platform ships before the app that asks for it. The web and Electron still ask for version 2.

## Endpoints

All routes are under `/billing` in `billing-routes.ts`. Owner routes take the owner from the Clerk session only, never from the body.

| Route | Caller | Auth | Body limit |
| --- | --- | --- | --- |
| `GET /billing/status` (existing, versioned) | Owner, every surface | Clerk session | — |
| `POST /billing/app-store/intents` | Owner on Native Mobile (iOS) | Clerk session | 4 KB |
| `POST /billing/app-store/transactions` | Owner on Native Mobile (iOS) | Clerk session, then JWS verification | 32 KB |
| `POST /billing/app-store/restore` | Owner on Native Mobile (iOS) | Clerk session, then JWS verification | 384 KB |
| `POST /billing/app-store/intents/release` | Owner on Native Mobile (iOS) | Clerk session | 1 KB |
| `POST /billing/app-store/region` | Owner on Native Mobile (iOS) | Clerk session | 1 KB |
| `POST /billing/webhooks/app-store` | Apple | No auth header; the signed payload is the credential | 64 KB |
| `POST /billing/checkout`, `POST /billing/portal` (existing) | Owner, web surfaces | Clerk session (existing) | existing |

- The five `app-store` owner routes are the only `/billing` mutations open to the Native Mobile session. Spec 2792 limits that session to GET on every other billing route.
- **intents**: Zod discriminated union on `kind`: `{ kind: 'plan', planSlug, regionSlug, originalTransactionId?, intentId?, replacesIntentId?, notBoughtIntentIds? }` (UUIDs, at most 10 listed) or `{ kind: 'credit', pack }`, with enums from the catalogs. The server checks the flag (and for credit, the credit flag too), free-owner rules, double billing and region capacity (the checks web checkout uses), then returns `{ intentId, productId, appAccountToken }`. At most 10 per owner per hour. An owner with a live App Store plan gets `billed_by_app_store`, unless `originalTransactionId` names that plan: Change plan (J8) sends the subscription StoreKit holds on the device, which Apple changes in place, while another Apple ID would start a second subscription.
- **One outstanding plan purchase per owner**: a plan intent is reserved in one Postgres transaction, under the App Store owner lock and then the account-deletion and billing locks that Free admission and web checkout take (the same order as fulfillment, so no cycle). The flag, catalog and Apple reads stay outside. While an `open` plan intent is outstanding, another one is refused `purchase_in_progress` (nothing was charged). The device that holds it names it in `replacesIntentId` to start another: the old one is kept as `replaced`, since its purchase may still arrive, and for the same Apple ID that is a plan change in one subscription group, not a second subscription. The partial unique index backs the check.
- **A replaced purchase keeps its hold**: each intent records the one it replaced. When the outstanding intent ends without its purchase holding the place (given back, or charged and `refused`), the newest intent it replaced whose purchase can still arrive is reopened in the same transaction. The walk passes over intents already given back and stops at one that arrived or lapsed (24 h from its own creation), so Free and other devices stay refused until the first purchase arrives, is proven not bought, or lapses.
- **A lost answer never makes the device another one**: the device makes each plan intent's id (`intentId`, a UUID) and keeps it before it asks, so it can give the intent back even when the answer never arrives. The next request lists the intents StoreKit never charged in `notBoughtIntentIds` (a start whose answer was lost, or one proven not bought whose release got no answer) and names in `replacesIntentId` only the newest intent the platform may hold. The listed intents are given back first, under the owner lock, reopening what they replaced, and stay given back whatever the answer; only then is the outstanding intent compared with the one named. An id already on record answers again only for the owner's own `open` intent of the same plan and region; any other row, including another owner's, is never touched and the request is refused `purchase_in_progress`. A device that names nothing, or another intent, is another device.
- **intents/release**: `{ intentId: uuid }`. Gives back the caller's own `open` plan intent once StoreKit proved nothing was bought (`released`); answers `{ released, reopenedIntentId }`, naming the replaced intent that holds the place again, if any. 30 per owner per hour. Otherwise an intent holds for its 24 h, which is also Apple's Ask to Buy window.
- **transactions**: `{ signedTransaction: string (≤ 16 KB), intentId?: uuid }`. Verifies, binds, fulfills, and returns `{ status: 'active' | 'pending' | 'credited' | 'already_processed' | 'unclaimed' }`. `unclaimed` means the transaction has no `appAccountToken` and no owner yet; this route never claims it, because only Restore counts as the owner's consent.
- **restore**: `{ signedTransactions: string[] (≤ 20), claim?: boolean }`. Each must verify. A transaction with this owner's token, or already linked to this owner, is restored. One with no token and no owner is linked only when `claim` is true, the owner's answer to the app's question naming the account; without it, it counts as `unclaimed` and nothing is stored or sent to Apple. Returns `{ restored, linkedElsewhere, nothingFound, pending, notApplied, unclaimed }` counts only. `notApplied` counts charges Apple took that this account cannot take (a free computer, another paid source), so they never read as restored or as nothing found. Each item stands alone: one that cannot be applied now (Apple unreachable, a credit pack with no computer yet) counts as `pending`, the rest still restore, and every claim made gets its token at Apple.
- **region**: `{ regionSlug }`, for a plan that reached us without a region (no open intent). Taken once, only where the plan is sold (else `capacity_unavailable`), only from an owner the App Store bills, and only while the owner has no computer (else `unavailable`: a computer built before regions were stored, or taken over from Stripe, stays where it is); returns `{ regionSlug }`, the first choice standing. Not rate-limited: it writes once.
- **Building the computer**: the region comes from the intent (or the region route) and is set once. The entitlement's server type is that region's catalog size for the plan, and provisioning reads both in one statement, whichever path asks for the build. An App Store owner with no computer gets journey `install_choices_required` with `start_provision`, or `choose_region` while no region is known; after a purchase the app calls `POST /api/journey/retry-provision`, which answers `409 region_required` until a region is chosen. That refusal starts nothing, so it does not count against the 30 s retry throttle: the app retries as soon as the owner picks a region. Only a verified, live App Store entitlement builds, and only while the subscription row itself pays (`active` within its period, or `grace_period` before its grace ends): an entitlement can lag the row when Apple's API is down past the expiry, or when an account leaves the sandbox allowlist and its rows stop updating. Otherwise the journey offers plans and the retry answers `402 billing_required`. The unique (owner, slot) index keeps racing retries to one machine; the provisioning lock and the one computer the plan pays for also count a computer kept in another slot. The region route and a build serialize on the owner's account-deletion lock, which both take.
- **webhook**: `{ signedPayload: string }`. Returns 200 only after the effect commits, and 5xx on failure so Apple retries.

**Error policy**: generic codes only: `unavailable`, `capacity_unavailable`, `billed_elsewhere`, `billed_by_app_store`, `free_upgrade_unavailable`, `linked_to_another_account`, `invalid_purchase`, `rate_limited`, `purchase_in_progress`. Apple API errors, JWS details, Postgres errors and Zod issues are logged on the server and never returned. The app maps unknown codes to the generic 6.5 message.

## Verification and binding

- `@apple/app-store-server-library` `SignedDataVerifier` checks every JWS (transaction, renewal info, notification) against Apple's root certificates, the bundle ID `com.matrixos.mobile` and the App Apple ID. Online revocation checks stay on.
- Environments: verify as Production first. If the payload says Sandbox, verify with the Sandbox verifier. Xcode and local-testing environments are refused outside tests (Xcode StoreKit configuration purchases fail server verification by design). For simulator runs against a local platform only, `APP_STORE_ALLOW_XCODE_ENVIRONMENT=1` accepts them; it is off by default and ignored when `NODE_ENV=production`.
- **Binding**: a purchase made in the app carries the owner's token, which must equal the signed-in owner's `app_store_accounts.app_account_token`. A token that belongs to another owner returns `linked_to_another_account`; an unknown token returns `invalid_purchase`.
- **Purchases without a token**: Apple sends no `appAccountToken` for purchases made outside the app, for example an offer code redeemed in the App Store. Promoted purchases and win-back offers reach the app as a purchase intent and finish inside the app, so they carry the token. Streamlined Purchasing, still on in v1, can add purchases made in the App Store (App Store Connect setup). A tokenless purchase is claimed only when the signed-in owner taps Restore and then agrees to the app's question, which names the signed-in account (its email) and says the purchase can't be moved to another account in the app afterwards. Restore first applies only what is already this account's and reports the rest as `unclaimed`; only the yes sends Restore again with `claim: true`, with a session token for the account the question named (Client), and Cancel changes nothing:
  - In one Postgres transaction under the owner lock, a verified transaction whose `original_transaction_id` has no owner yet is linked to this owner (`ON CONFLICT DO NOTHING`, so the first claim wins) and fulfilled like a new purchase. A transaction already linked to another owner returns `linked_to_another_account`.
  - After commit, the server calls Set App Account Token (App Store Server API, 10 s timeout) with the owner's token. Apple then puts the token on the current and every later renewal, including upgrades and downgrades. If the call fails, the claim stands (our link is the source of truth) and the reconciler retries it.
  - Apple does not support the call for Family Sharing transactions, which are off for every product.
- **Owner resolution for notifications**: by `appAccountToken`, or by the claimed `original_transaction_id` link when the token is missing. If the two disagree, the notification is recorded, not applied, and support is alerted. A notification for an `original_transaction_id` with no owner is stored as `unclaimed` and has no effect. When someone claims it, the claim fetches the current state from Apple (as every notification does) and marks those rows applied.
- **Sandbox in production**: App Review and TestFlight buy in the sandbox, where purchases are free. Sandbox fulfilment touches test data only:
  - The production platform fulfills sandbox purchases only for owners on a sandbox allowlist held as a capability setting. The allowlist holds dedicated test accounts only (the App Review accounts and team test accounts), never a staff member's real account.
  - An allowlisted account is test-only: Stripe checkout returns `unavailable` for it, and Production App Store purchases are refused. Every plan and credit on it is test data.
  - A Sandbox purchase on any other account, a Production purchase on an allowlisted account, and a Stripe event for an allowlisted account are refused and logged. A refused Production purchase or Stripe payment also alerts support, because real money was taken (Stripe payments go through the conflict compensation below; Apple charges are refunded through Apple).
  - Sandbox renewals, expiries, refunds and the 24 h cleanup act only on sandbox rows (`environment = 'Sandbox'`) of allowlisted accounts: the entitlement, computer and `appstore:` credit entries that a sandbox purchase created. They never change a Production entitlement, an `override` or `free` entitlement, or credit granted any other way.
  - Sandbox purchases do build a computer (App Review buys in sandbox and must see the build). Each App Store computer is tagged with its subscription's environment when it is built (`app_store_machines`). The hourly App Store sweep removes a computer, through the normal delete path and with a support alert, only when it is tagged `Sandbox`, its owner is on the allowlist, its subscription expired or was refunded and that was recorded at least 24 h ago, and no entitlement from any source lets it run. An untagged computer (built before the tag, or from Stripe) is never removed.
  - Test-only accounts were chosen over separating test and real records inside the shared tables. Entitlements, the credit ledger and runtime access are read by many paths (`getRuntimeAccessDecision`, the ledger balance, `verify-funded-ai-ledger`), and every one of them would need an environment filter. With test-only accounts those readers stay unchanged, and the `environment` columns on the `app_store_*` rows still scope every sandbox effect.
- The app calls `finishTransaction` only after the server answers `active`, `credited` or `already_processed`, so StoreKit redelivers anything unconfirmed.
- The intents route reads `originalTransactionId` unsigned, so its `linked_to_another_account` answer tells whether a transaction ID is linked to another account (or to a deleted one). The limit of 10 intents per owner per hour bounds that lookup.

## Notifications (App Store Server Notifications V2)

Each verified notification is a trigger. Before opening the database transaction, the handler fetches the current state from the App Store Server API (`getAllSubscriptionStatuses` or `getTransactionInfo`, 10 s timeout) and writes that state, so delivery order does not matter.

| Type | Effect |
| --- | --- |
| `SUBSCRIBED` | Activate the entitlement if the transactions route has not already; start provisioning |
| `DID_RENEW` (including `BILLING_RECOVERY`) | Extend the period; clear grace |
| `DID_CHANGE_RENEWAL_PREF` | Upgrade: new plan now. Downgrade: recorded in `renewal_product_id`, sent as status v3's `renewalPlanSlug`, applied at renewal; the computer keeps its size (Decisions). A newer transaction the app posts (an upgrade, or the renewal itself) clears the recorded change until Apple names the next one |
| `DID_CHANGE_RENEWAL_STATUS` | Store `autoRenew`; Billing shows "Ends" with the date, also when a smaller plan was scheduled |
| `DID_FAIL_TO_RENEW` | `past_due`; access continues through grace |
| `GRACE_PERIOD_EXPIRED`, `EXPIRED` | Entitlement ends; in the same transaction a suspend is queued in `billing_runtime_actions`, linked to the `original_transaction_id`, so the computer pauses as 7.3b shows. When access returns, a queued suspend is canceled and a stopped computer is resumed. Files are kept as the web keeps them for a lapsed plan |
| `ONE_TIME_CHARGE` | Grant credit if the transactions route has not already |
| `REFUND`, `REVOKE` | Subscription: end the entitlement now. Credit: an `addon_reversal` removes the unspent part of that pack, by the same rule as the Stripe path (`reverseClaimCredit`) |
| `REFUND_REVERSED` | Restore what the refund removed |
| `CONSUMPTION_REQUEST` | Recorded only. No reply is sent, so Apple decides the refund without our data (see Non-goals) |
| Other types (`TEST`, `PRICE_INCREASE`, `RENEWAL_EXTENDED`, …) | Recorded only |

## Idempotency and atomicity

- `app_store_notifications` insert with `ON CONFLICT (notification_uuid) DO NOTHING`. A conflict on a processed row returns 200 at once.
- `transaction_id` is unique, so a purchase posted by the app and announced by a notification is fulfilled once. Each renewal has its own `transaction_id`. `original_transaction_id` identifies the subscription.
- Each fulfillment is **one Postgres transaction** under the owner's billing advisory lock: the notification or transaction row, the subscription upsert, the `billing_entitlements` upsert, the ledger entry, and the provisioning intent. No network call runs inside it.
- Subscription state is ordered by the period it covers (`expires_at`, then the purchase date), never by Apple's signing time, because Apple signs old transactions again when it redelivers, restores or looks them up. A transaction the app posts only moves the state forward: it never lowers the period and ends access only by its own refund. Apple's own state (notifications, the reconciler) can end access.
- A paid purchase that is refused (another paid source keeps the owner, or the owner runs a free computer) stays recorded as `refused` and pages support once per charge; it is never rolled back, because Apple has charged. Every later delivery (the app, Restore, a notification, the reconciler) checks it again instead of answering `already_processed`: if it still can't apply, the answer is the first one, so the app leaves the transaction unfinished and shows support; if it now can (the free computer is gone), it is granted and recorded as applied. A refund since marks it revoked.
- A charge the app sends with its intent and the server refuses (`billed_elsewhere`, `linked_to_another_account`, `invalid_purchase`) closes that intent as `refused` in the same transaction, through a savepoint that undoes the attempt's other writes, so the app and the server agree it holds nothing.
- Every write path uses `ON CONFLICT` upserts, never check-then-insert. Two accounts claiming one purchase that has no account at once both insert its transaction row; the second's conflict reads the first owner and answers `linked_to_another_account`.

## Double-billing guards

| Direction | Guard |
| --- | --- |
| Stripe subscriber opens an iOS paywall | `intents` returns `billed_elsewhere` for an owner with a Stripe subscription that is active, trialing or past due, or with an open Stripe checkout attempt. The app opens the read-only Billing page (6.8) |
| App Store subscriber opens web checkout or the portal | `checkout` and `portal` return `billed_by_app_store`. Web Billing shows the read-only App Store state. An App Store plan bills the owner while it is active, in a grace period or in billing retry, whether or not it grants access: every check on both sides uses this status rule, as the entitlement guard does |
| Stripe finished first and provisioned a computer, then an Apple purchase lands on the same slot | The App Store purchase is kept, because we cannot cancel or refund it. This applies while the Stripe subscription still bills the owner (active, trialing or past due), even when its payment failed and it grants no access. A sandbox purchase never takes over a Stripe plan: it is refused. In one Postgres transaction under the owner lock, the App Store purchase takes over the computer: the slot's entitlement switches to `app_store` with Apple's plan and period, the `billing_runtime_actions` link moves to the `original_transaction_id`, Stripe's pending suspension is canceled, a computer Stripe suspended is resumed, and an `app_store_stripe_conflicts` row is queued for the Stripe subscription. The computer keeps running and is not reprovisioned. An owner whose account deletion is scheduled is not taken over: the purchase is recorded as refused and support is paged. After commit, the compensation sweep cancels the Stripe subscription at once (no further charges) and refunds the charges of its current billing period in full. Stripe's later cancellation webhook ends nothing, because the slot's source is no longer `stripe`, and stores the refunded subscription with no period end, so its period grants nothing once the App Store plan ends. If Apple's plan is larger, the sweep resizes the computer up in place with the existing resize primitive (a short restart), retrying 5 times before it pages support. If it is smaller, the current computer is kept, because disks cannot shrink, and the case is recorded for support (Decisions) |
| Apple finished first, then a Stripe checkout that was already open completes | Stripe provisions nothing: its subscription is never recorded and the checkout attempt is retired. The Stripe webhook queues an `app_store_stripe_conflicts` row, and the sweep cancels the subscription and refunds it in full. A later Stripe payment on it is refunded too. The same applies to a Stripe subscription that reaches a sandbox test account, which also pages support, and to a recorded Stripe subscription for the App Store computer that bills again (its dunning invoice was paid) |
| The Stripe refund fails | The cancellation stands. The compensation sweep retries the refund up to `MAX_REFUND_ROUNDS` (3) rounds. The conflict stays open until Stripe confirms the refund succeeded; after the last round the row is `refund_failed` and support is paged. A disputed charge, a paid invoice with no payment to refund, and a request Stripe refuses outright (such as `resource_missing`) go straight to support. Access never depends on the refund |
| Free owner | `intents` keeps the `ownerOnFreePlan` refusal (`free_upgrade_unavailable`) until ENG-606 ships |
| Two devices of one account, possibly on two Apple IDs, start plan purchases | One outstanding plan intent per owner (Endpoints). The second device gets `purchase_in_progress` before Apple's sheet opens, so nothing is charged. The device that holds the intent replaces it by naming it |
| The owner starts Free while a plan purchase is outstanding (Ask to Buy, no answer yet) | Free eligibility and admission count an outstanding plan intent as `checkout_pending`, so the journey offers no Free and admission refuses it. On iOS, 6.3's Back to plans stays, 6.1 shows Free turned off with the reason, and another paid plan can still be bought on the same iPhone (Decision 10). Android shows "No active plan" with Check again, and the web shows its plans, until the intent ends (24 h at most) |
| Owner resubscribes from iOS Settings while on a free computer | Apple charges outside our app. If the transaction carries the owner's token (Apple does not document whether a resubscription keeps the earlier one), the entitlement is recorded and support is paged. Without a token it waits as `unclaimed` until the owner taps Restore, then the same happens. When ENG-606 ships, its upgrade move runs instead |

**Remaining risk**: the guard covers purchases started in the app.
- A subscription bought outside the app (an offer code, iOS Settings) can still be a second charge. So can one on the same iPhone after switching Apple ID while the first purchase is still pending: the device names its own intent, so the server lets it replace it. Once the first is active, the server refuses another plan before Apple's sheet opens (`billed_by_app_store`). Such a second charge is refused as `billed_elsewhere` (or held for a free owner), kept unfinished and paged to support, but only Apple can refund it.
- A Stripe checkout started on the web while an App Store intent is outstanding is not refused either; if both complete, the App Store charge is refused the same way.
- When the app closes before Apple's sheet answers, nothing on the device shows whether Apple will still charge: StoreKit holding nothing unfinished means only that it has charged nothing yet, and a purchase sent for approval just before the app closed can still be approved. So the intent stays held, like any other StoreKit may still answer, until its purchase is applied or its 24 h end, and a later approval arrives with its hold. The cost is risk 6: someone who closed the app on Apple's sheet without paying can't start Free for up to 24 h.

## Credit

- Credit packs are sold only to owners with an active paid entitlement from any source. This keeps the closed free-owner credit purchase closed (`MATRIX_FREE_AI_CREDIT_UNAVAILABLE`).
- Credit is built but not on sale at launch (Decisions 9). It has its own flag, `app-store-credit-purchases` (Feature flag and config), which stays off until the packs are approved and the web sells credit again.
- Grants write `addon_grant` entries in the same transaction as the `app_store_transactions` row. Refunds write `addon_reversal` entries for the unspent part only, by the same rule as the Stripe credit refund (`reverseClaimCredit` in `ai-credit-checkout-store.ts`).
- Any change to `packages/platform/src/ai-funded-*.ts` or the `ai_funded_*` tables must pass the **`verify-funded-ai-ledger`** check (TLA+ model) before merge.

## Feature flag and config

- Capability: `APP_STORE_PURCHASES_ENABLED` plus the secrets `APP_STORE_SERVER_API_KEY` (.p8), `APP_STORE_SERVER_KEY_ID`, `APP_STORE_ISSUER_ID` and `APP_STORE_SANDBOX_ALLOWLIST` in Secret Manager. Bundle ID and App Apple ID (6785629815) are config. A Zod schema validates them at startup; invalid config fails startup.
- Deploy (`platform-cloud-run.yml`, `scripts/ci/platform-app-store-env.sh`): off unless the GitHub environment variable `APP_STORE_PURCHASES_ENABLED` is exactly `true`; off, the deploy binds nothing new. On, it binds the switch and the four secrets at pinned versions on the tagged candidate. The production-role revision and the dedicated worker inherit them from the candidate, and the workflow verifies all three revisions. The key ID, issuer ID and allowlist are secrets, not GitHub variables, because the repository is public and the job's environment is printed in its logs. Only the switch and the version numbers are variables:

  | GitHub environment variable | Secret Manager secret | Platform setting |
  | --- | --- | --- |
  | `APP_STORE_PURCHASES_ENABLED` (`true` turns it on) | none | `APP_STORE_PURCHASES_ENABLED` |
  | `APP_STORE_SERVER_API_KEY_VERSION` | `app-store-server-api-key` (the .p8 file's contents) | `APP_STORE_SERVER_API_KEY` |
  | `APP_STORE_SERVER_KEY_ID_VERSION` | `app-store-server-key-id` | `APP_STORE_SERVER_KEY_ID` |
  | `APP_STORE_ISSUER_ID_VERSION` | `app-store-issuer-id` | `APP_STORE_ISSUER_ID` |
  | `APP_STORE_SANDBOX_ALLOWLIST_VERSION` | `app-store-sandbox-allowlist` (comma-separated Clerk user IDs) | `APP_STORE_SANDBOX_ALLOWLIST` |

  Before the image is built, the deploy stops with the name (never the value) of any secret whose version is missing, not enabled, unreadable by the runtime identity, or not a value startup accepts. `APP_STORE_ALLOW_XCODE_ENVIRONMENT` is never deployed. PR preview platforms do not bind these settings: Apple sends sandbox notifications to one URL, the production platform, so the live sandbox test runs there with the allowlist.
- Rollout: PostHog flag `app-store-purchases` (`PLATFORM_FEATURE_FLAGS.appStorePurchases`), read per owner through `resolveRuntimeSwitch`, fail closed. The effective state is capability AND flag. Status reports it as `canPurchaseInApp`; no client reads the flag itself.
- Credit: a second flag, `app-store-credit-purchases` (`PLATFORM_FEATURE_FLAGS.appStoreCreditPurchases`), read the same way. Credit packs are for sale only when the capability and both flags are on. Otherwise status v2 returns `creditPacks: []`, so Billing shows no credit section, and a credit intent is refused as `unavailable`. A failed lookup counts as off and never hides the plans or fails the status response.
- A flag turned off stops **new** intents only (the credit flag, new credit intents only). Verification, notifications, renewals, restore, refunds and refund reversals keep working, because the money has already been taken.
- `app-store-purchases` must be on for the App Review accounts when a build is submitted, or the build fails 3.1.1 again. `app-store-credit-purchases` stays off for them until the credit packs are submitted (Decisions 9).

## Client

- **`expo-iap`** (StoreKit 2 on iOS; MIT; Expo config plugin; supports Expo SDK 58 and React Native 0.88) for products, purchase, the transaction listener, restore (`getAvailablePurchases`), and Apple's manage-subscription sheet. The version must pass the 7-day `minimumReleaseAge`.
- Server-side verification uses `@apple/app-store-server-library`.
- **Not RevenueCat**: it would be a second source of truth beside Stripe and our Postgres entitlements, it charges 1% of tracked revenue above $2.5K a month, its current iOS SDK installs only through Swift Package Manager (an Expo preview feature), and provisioning has to run on our server anyway. `expo-in-app-purchases` is deprecated.
- Restore sends the current entitlements plus any unfinished transactions, so an unfinished tokenless credit pack can be claimed too. An `unclaimed` answer from the transactions route leaves the transaction unfinished until Restore claims it. Afterwards the app asks the transactions route once about each unfinished transaction it sent, three at a time and with no retries, so items Restore counted as pending do not spend the hourly limit.
- **The plan intent a purchase holds** is kept in the keychain per Matrix account (user ID) until its purchase ends, ahead of the intents it replaced while their purchases can still arrive (10 at most). Its id is made on the device and kept before the platform is asked; if the keychain refuses it, nothing is asked. The next plan purchase from the device names the newest the platform may hold in `replacesIntentId`. Changes to the kept list run one at a time, and a late release answer leaves intents kept since it was sent. A start the app is still waiting on is given back by nothing but its own purchase, so 6.1's or the launch's give-back never releases it; after a relaunch a leftover start is given back like any other.
  - It is given back (`intents/release`) on a cancel, a downgrade Apple applies at renewal, and StoreKit errors raised before any charge (an unavailable item, an unknown product, StoreKit not ready). The device then keeps from the intent the server names as reopened, and expects its purchase.
  - A start the platform refused is forgotten: it made no intent. A start that got no answer is given back at once, since StoreKit never saw it.
  - When the platform answers that it does not hold such a start, the start may still reach it late (the app stopped waiting, the platform had not finished). The device keeps its id for its 24 h as unseen: it does not turn Free off, the next purchase lists it in `notBoughtIntentIds`, and 6.1 and the next launch give it back again at most every 10 minutes, inside the 30 releases an hour.
  - If a release gets no answer, the intent is kept as not bought: the next purchase lists it in `notBoughtIntentIds`, 6.1 gives it back again in the background each time it opens (the plans do not wait), and so does the next launch.
  - Pending, no answer, an error that can't tell (network, unknown), a charge not yet applied, one waiting for Restore, and a sheet still open when the app closed keep it held for its day. A charge the server refused drops it, as the server closes it. An error that can't tell has its own outcome (`unclear`): 6.5 and Billing say "We couldn't confirm your purchase", never "You haven't been charged".
  - At launch every kept intent is expected, so a purchase Apple finishes later (Ask to Buy, a late answer, after a restart) is sent with its own intent. The launch gives back only what StoreKit never saw or never charged (not bought, unseen); the intent of a sheet still open when the app closed stays held even when StoreKit holds nothing unfinished (Remaining risk). Free and other devices stay refused meanwhile, and the same iPhone can still buy a plan, naming it. A kept intent older than 24 h is dropped.
- While the device holds an intent, 6.1 shows Free turned off with "Not available while your plan purchase is pending". `purchase_in_progress` says another plan purchase is in progress, maybe on another device, and that nothing was charged.
- Restore's question is a native alert ("Restore to this account?") naming the signed-in email, on every Restore entry point: 6.1, "Restore your purchase" and Billing. Only Restore answers yes; Cancel or dismissing it leaves the screen as it was. The yes sends `claim: true` only with a session token for the account the question named: the app checks the signed-in account before and after it fetches the token, and the user the token names. If the account changed or is unknown, or the token can't be fetched, nothing is linked and Restore shows "Couldn't restore purchases", so trying again asks with the account signed in then. With no signed-in account the question is not asked and Restore shows the same. A yes that links nothing is never silent; a no changes nothing. A charge Restore reports as not applied shows the support screen on 6.1 and an alert with Contact support on Billing.
- One purchase runs at a time: a second tap while Apple's sheet is open gets that purchase's outcome and asks neither the server nor Apple. When 7.2 or 7.5 is closed and opened again during a purchase and tapped again, only the sheet that asked last says what happened, closes and refreshes Billing. A downgrade returns the current plan's transaction, and the app shows the change as scheduled for the next renewal.
- The app reads the App Store answers loosely, so a field or a transaction status a newer server adds does not break a shipped build. A status the build does not know leaves the transaction unfinished. The server answers the strict shapes.
- `lib/store-policy.ts` `allowsExternalPurchaseLinks()` is replaced by a purchase mode: `app_store` on iOS when `canPurchaseInApp` is true, `external` on Web Mobile, `none` on Android or when purchases are unavailable.
- The journey gate reads billing status v2 on the screens it changes: on iOS the set-up (3.1), capacity (3.4), invite-only (3.7) and "No active plan" screens, and on every platform the set-up and region screens. It keeps the loading screen until status answers, so no button appears late. A failed status read offers no paid plan and leaves the free screens as they were.
- A live App Store plan is `source: app_store` with status `active` or `trialing`, or `past_due` while Apple's grace period lasts (`appStore.inGracePeriod`). Billing retry after grace gives no computer: the gate shows "Your App Store payment didn't go through" with Manage subscription, never the free set-up in its place. An ended plan counts as no plan. The free-plan fallback can grant access whatever the paid plan says, so `access` alone cannot tell.
- The gate builds a plan only once billing status shows it live for this account. StoreKit's answer alone never does: a downgrade Apple schedules may change another account's subscription, and Restore counts credit packs and purchases the server holds as restored.
- Nothing starts a free computer while a plan purchase runs or Apple has charged one the server has not confirmed. 6.1's controls are off while a purchase runs, 6.4 has no way back to 6.1, and on iOS the gate looks for an unfinished plan transaction before 3.1, 3.4, 3.7 and "No active plan". One the server refused for this account, or holds as `pending` (support has to act), shows support; one it has not confirmed shows 6.4; these come before a confirmed one. A confirmed one builds the computer only when billing status shows the plan live, because an old transaction of a refunded or ended plan also answers `already_processed`. The check runs once a launch and waits at most 10 seconds for StoreKit, then the gate goes on and the transaction listener confirms later. Once the check has answered, the gate shows the journey's own screens, including a refused build start.
- On iOS, when status says an `app_store` plan ended, the "No active plan" screen is titled "Your {plan} plan has ended" and gives 7.3b's reason (a failed payment when Apple left renewal on) from the same words as Billing. It says the computer is paused only when status names one, and "until you subscribe again" only when this build may sell a plan. Every other owner, a status that cannot be read, and Android keep "No active plan".
- While a computer that already exists wakes or recovers (journey `provisioning` with stage `finalizing`), for example after the owner subscribes again, the gate says "Starting your computer" on iOS and Android. Any other or missing stage is a build and keeps "Building your computer".
- 6.1 for an owner whose App Store plan ended while their computer still exists (status names its region or its size) follows 7.2's rule: only the plans sold where the computer runs whose computer is no bigger than it, the ended plan included only if it fits. It shows "Your computer runs in {region}" with the real size, no "Closest" and no Change, and the purchase names that region. When no plan fits, or the region or size is unknown, it sells nothing and shows "We can't match a plan to your computer" with Contact support. Once the computer is deleted, status names neither and 6.1 is the usual one.
- 6.1 offers Free only when opened from 3.1. Each plan runs in the region chosen so far if it is sold there, otherwise the closest region it is sold in. 6.3 and 6.4 ask billing status every 5 seconds for a minute and close once the plan is live; then they offer Contact support and Check again, and the transaction stays unfinished for the next launch. 6.3's copy is neutral (StoreKit 2 reports Ask to Buy, a bank check and no answer yet the same way). A refusal after Apple charged shows "We couldn't finish your purchase" with Contact support, never "You haven't been charged". When Restore reports pending purchases, an alert says they finish on their own.
- An App Store plan with no region (journey `choose_region`) gets 6.1's region step on its own screen. The regions are the plan's `allowedSelections`, with the region picked on 6.1 before a Restore picked if the plan is sold there, otherwise the closest. Continue posts `/billing/app-store/region`, then starts the build. This step also shows on Android, since choosing a region is not a purchase.
- `canMakePayments` is not in `expo-iap` 6.7, so 6.7b ("Purchases are turned off") shows when the server's `canPurchaseInApp` turns false between loading 6.1 and tapping Subscribe, or when StoreKit is unavailable; not for Screen Time restrictions.
- Settings › Billing on iOS reads billing status v2. Until it answers it shows the plan as loading, and when it fails it shows the plan as status v1 reads it, with no purchase. Android keeps the v1 Billing screen.
- 7.1 names the computer as it runs (`appStore.machine`), never the plan's size: no plan change resizes it (Decisions). 7.2 lists only the plans sold where the computer runs whose computer is no bigger than the running one, so a bigger computer is never sold and left undelivered; Change plan is hidden when nothing else fits or the computer or its region is unknown. An upgrade within that list says it takes effect now and that Apple refunds the unused part. A change made outside the app (Apple's subscription settings) to a plan whose computer is larger than the running one, by the same rule, logs a support alert (`app_store.upgrade_not_resized`) once per change, after the change commits, and the computer keeps its size until support acts. 7.1, 7.2 and the alert size computers from the same runtime catalog.
- While a smaller plan is scheduled (`appStore.renewalPlanSlug`, renewal on), 7.1 says "Changes to Starter" with the date in place of "Renews"; the plan, its price and the computer stay as they are until then. 7.2 marks that plan "Scheduled" and does not sell it again. Another plan can still be chosen, and the sheet says it replaces the move. Change plan is hidden when the scheduled plan is the only other one (Decision 11).
- **Catching up with Apple.** The platform learns of a cancel or a plan change only from Apple's notification, which can take most of a minute. So after Apple's subscription sheet closes (7.1, 7.3a here and on Settings, 7.7) and after a plan change in 7.2, the app reads status at once and again 2, 5, 10, 20, 35, 55, 80 and 120 seconds later, then stops. It checks only while one of those screens is open and for that owner; a page opened again within the two minutes goes on. It does not stop at the first new answer, because Apple can send more than one. If Apple's page opened outside the app, the two minutes start when the owner is back.
- Status is also read each time Billing, Settings or Delete account opens, however fresh the last answer, and once when the app returns to the foreground with one of them open. Each request of a read goes out only with a session token that names the account it is for. If another account signs in first, the read fails and the first account keeps the plan it last knew.
- 7.2 and 7.5 keep their sheet open after a refusal before Apple charged, and say what is true for that code (no "Pick another region" in 7.2, or in 6.1 for a paused computer). A charge the server refused offers Contact support. 7.5 says "Credit added" only once the server credited it.
- Change plan and Buy credit show only while the plan is live (7.1): not during Apple's grace period (7.3a), not while Apple retries after it (shown as paused, with Update payment method), and not after the plan ended (7.3b). 7.3a's banner also shows at the top of Settings. 7.3b says why the plan ended (a failed payment when Apple left renewal on), and its See plans opens 6.1 on the journey gate.
- Billing shows a plan Stripe bills as 6.8 and a plan Matrix granted (`override`) without saying who bills it; a plan slug outside the catalog gets a neutral name. Either one, once ended, shows Ended with 7.3b's See plans.
- 7.6 says the new balance only when the balance read after the purchase is higher than before it, so a ledger that has not caught up is never shown as the new balance.
- 7.7 shows for a live App Store plan, including Apple's grace period, and replaces "Billing stops right away", which is not true for Apple's billing. An ended plan shows nothing about Apple. With renewal off, 7.7 says when the plan ends instead of asking to cancel.
- On iOS and Android, Delete account says nothing about billing until status v2 answers: the consequences and Delete wait for it. If it fails, the page says that Apple keeps billing an App Store subscription until it is cancelled, with Manage subscription on iOS. Android has no Manage subscription button: the notice says to cancel in Settings on the iPhone or iPad. A scheduled or cancelled deletion of an App Store owner makes no claim about billing stopping or a subscription not restarting.

## Failure modes

| Failure | Handling |
| --- | --- |
| App closes after Apple charges, before the server confirms | The transaction stays unfinished. StoreKit redelivers it at launch and the notification arrives too. Both paths are idempotent |
| The server fails after Apple charges (a 5xx, a 502 from a proxy, an answer without a code) | Never shown as a failure: the app retries after 1, 2, 4 and 8 s and shows 6.4, then leaves the transaction unfinished for the next launch. Only a refusal that names its code is final |
| Webhook delivery fails or is lost | We return 5xx and Apple retries. An hourly reconciler checks subscriptions in grace, in billing retry, or past `expires_at` with `getAllSubscriptionStatuses`. Each attempt is stamped (`reconciled_at`), so rows Apple keeps failing on go to the back, and a plan Apple no longer knows counts as a failure. A daily job backfills Apple's failed deliveries from `getNotificationHistory` (`onlyFailures`) and pages support when there are more than it reads |
| Apple API slow or down | 10 s timeout. Notifications return 5xx and are retried. Purchases show 6.4 "Confirming purchase" and retry with backoff. Existing access never changes because Apple is unreachable |
| No open intent when a first purchase arrives (intent expired, or bought on another device) | Activate the entitlement; the app asks for a region (6.1's region step) before provisioning starts |
| A notification records a purchase before the app posts it | Without a named intent, the region is taken only when every plan intent of that owner and product that could have made the purchase (opened by Apple's purchase date, allowing 5 minutes of clock skew, in any state, not used by another purchase) names the same region; otherwise it stays unset. The app's later post with its intent still sets that intent's region when none is set and no computer exists, by the region route's rule |
| A redelivered charge that was refused | Checked again (Idempotency): granted if it now applies, otherwise the same answer, and support is not paged again |
| The app closes with Apple's sheet open | The intent stays outstanding, even when StoreKit holds nothing unfinished, until its purchase is applied or it lapses after 24 h. The next launch expects it, so a purchase Apple approves later is sent with it. Free and other devices stay refused meanwhile; the same iPhone can still buy a plan, naming it (risk 6) |
| A plan that replaced a pending one ends with nothing bought, or charged and refused | The pending one is reopened in the same transaction and holds the place again until it arrives or lapses; the app expects its purchase again |
| A release, or the answer to a purchase start (the first one included), is lost | The app kept the intent's id before asking. It gives the intent back at once, and again when 6.1 opens, at the next launch, and with its next purchase (`notBoughtIntentIds`), so the same device is never refused as another one and Free returns once the platform is reachable. An id the platform does not hold yet is kept for its day, without turning Free off, and given back again in case the start arrives late. A purchase it replaced, still waiting for Apple, holds the account again |
| Region full after Apple charged | The entitlement stays active and the app shows provisioning progress. Provisioning retries the chosen region and pages support after 30 minutes |
| Notifications arrive out of order | State is re-fetched; `last_signed_at` guards the write |
| Account deleted while subscribed | App Store rows are deleted with the account except a tombstone (`original_transaction_id` only, kept 1 year), so later notifications are recorded and ignored. Support points the owner to Apple's refund request page |
| Platform crash during fulfillment | The transaction rolls back; the retry (redelivery or Apple's retry) fulfills once |
| A purchase made outside the app is never claimed | Its notifications stay `unclaimed`. The daily job alerts support about any active subscription that is still unclaimed after 7 days, least recently checked first, so a paying customer is not left without a computer. Once Restore claims a subscription or credit pack, the job applies what those notifications announced |
| Set App Account Token fails after a claim | The claim stands. Notifications resolve the owner through the `original_transaction_id` link, and the reconciler retries the call |

## Resource management

- No purchase state is held in memory. Intents expire after 24 h and are swept hourly. Notification rows, including `unclaimed` ones, are kept 400 days, then deleted. A claim after that still works, because it fetches the current state from Apple.
- Rate limits: 10 intents per owner per hour, 30 intent releases per owner per hour, 20 transactions per owner per hour, 10 restores per owner per hour (all in Postgres, not in memory).
- Every Apple API call has `AbortSignal.timeout(10_000)`. The reconciler handles at most 500 subscriptions per run, least recently attempted first.
- **Data sent to Apple**: only `appAccountToken`, a random UUID with no personal data, at purchase and through Set App Account Token. No consumption data in v1 (see Non-goals).

## Integration wiring

- `packages/platform/src/main.ts` mounts the routes beside the billing routes. `createAppStoreVerifier(config)` and the App Store API client are created once at startup and passed in; nothing uses `globalThis`.
- The reconciler and the intent sweeper start in `platform-startup.ts` only when `shouldEnablePlatformBackgroundWorkers` is true, and register with the shutdown cleanup. Workers restart more often than a day, so when each job last ran is stored in Postgres (`app_store_job_runs`): every worker checks soon after it starts and every 5 minutes, and a lease keeps two workers off the same job.
- The platform deploys first (Cloud Run). The mobile layers need a new native binary; OTA cannot add StoreKit.

## App Store Connect setup and sandbox testing

1. Paid Apps agreement, tax and banking active.
2. Create the subscription group and the six products with review screenshots and descriptions. Billing Grace Period: 3 days. Family Sharing off.
3. Streamlined Purchasing (App Store Connect > Subscriptions) stays on in v1: App Store Connect refuses to turn it off until an approved build includes the StoreKit APIs it requires, which Apple's help links to `PurchaseIntent`. It lets customers buy win-back offers and contingent pricing in the App Store, not offer codes. Such purchases skip the intent checks (for example, already paying on the web) and arrive without an `appAccountToken`. v1 sets up neither, so it should have little effect.
4. App Store Server Notifications V2: production and sandbox URLs pointing to `/billing/webhooks/app-store`.
5. An In-App Purchase API key for the server.
6. Sandbox Apple IDs for the team, used only with Matrix test accounts on the sandbox allowlist. Test with the sandbox renewal rate: a monthly plan renews every few minutes and stops after 12 renewals.
7. App Review uses the sandbox. The review notes give two dedicated test accounts, both on the sandbox allowlist: the existing demo account with a ready computer, and a fresh account with no computer for the purchase flow. The demo account's computer runs on an `override` entitlement (allowlisted accounts cannot hold Stripe plans), and sandbox events never change it, so a sandbox expiry, refund or the 24 h cleanup cannot pause or remove that computer.
8. Submit the three plans together with the first build, with a review note that credit is not on sale yet. The credit packs are submitted later, with an app version (Decisions 9).

## Decisions

1. **Plans and prices**, decided by Hamed: iOS sells the same plans as the web, Starter, Builder and Max, at the web price plus 30%: $25.99, $129.99 and $259.99 a month on the US storefront.
2. **Credit packs** carry the same 30%: $6.49, $12.99 and $32.99 for the $5, $10 and $25 packs.
3. **No free trial**, matching the web (spec 2792 removed card trials).
4. **Extra computers** stay web only in v1: one subscription group sells one computer per Apple ID.
5. **No link to web checkout** on the US storefront in v1.
6. **Files after a plan ends** are kept as the web keeps them for a lapsed plan. 7.3b makes no further promise.
7. **6.3 keeps "Back to plans"** when StoreKit gives no answer for 10 seconds. A charge that arrives later is still confirmed by the transaction listener.
8. **No plan change resizes a computer automatically.** A downgrade keeps the larger computer, because disks cannot shrink. An upgrade bought in iOS Settings pages support once (`app_store.upgrade_not_resized`), and support resizes the computer by hand. In the app, Change plan (7.2) keeps offering only the plans that fit the running computer. A smaller App Store plan that takes over a larger Stripe computer keeps it too. This covers changes between plans only: the takeover of a smaller Stripe computer by a larger App Store plan still resizes it up (Double-billing guards).

9. **Credit is built but not on sale at launch.** Credit checkout is off on the web too (`MATRIX_FUNDED_AI_ADDON_CHECKOUT_ENABLED`), so nobody can buy credit anywhere today. The first App Store submission carries the three plans only, with a review note that credit is not on sale yet. `app-store-credit-purchases` stays off for the App Review accounts, and is on only for test accounts during the live test. To open credit later: submit the packs with an app version (Apple requires that for an app's first consumable), wait for approval, then turn credit on for the web and iOS together, because 3.1.3(b) needs iOS to offer what the web sells.

10. **Free waits for an outstanding plan purchase**, decided by Amin on 22 December 2026. While a plan purchase is outstanding (up to 24 h, which is also Apple's Ask to Buy window), Free is unavailable: 6.1 shows it turned off with the reason, and the server refuses it as `checkout_pending`. 6.3 keeps "Back to plans", and another paid plan can still be bought on the same iPhone, as a change of the purchase it holds (`replacesIntentId`). If that one ends with nothing bought, the pending purchase holds the account again.

11. **Change plan while a smaller plan is scheduled.** Apple holds one scheduled change at a time, so a new choice in 7.2 replaces it: a larger plan applies now, another smaller plan takes its place at the renewal. The scheduled plan itself can't be bought again. Keeping the current plan is done in Apple's sheet (Manage subscription), and 7.2 says so when the current plan is picked: our server starts no purchase of the plan an owner already has.

## Open questions

1. **Small Business Program** (Hamed): enroll to pay 15% instead of 30% while under $1M a year?
2. **Plan changes** (Hamed): confirm decision 8.
3. **Streamlined Purchasing**: expo-iap 6.7.2 consumes StoreKit's `PurchaseIntent` on iOS 16.4+ through OpenIAP and exposes it as `promotedProductIOS`, which the app does not listen for. Does the library's use alone meet Apple's requirement for turning Streamlined Purchasing off?

## Dependencies

- **ENG-606** (spec 2727, free-to-paid upgrade): free owners can buy a plan in the app only after it ships. Until then 7.4 hides "See plans".
- **Free-owner credit purchase**: still closed on the web; iOS follows the same rule.
- **Spec 2792 (WS-15)** owns most billing files this work touches. The plan lists them.

## PR plan

This spec merges first as a docs-only PR. The code ships as one GitHub native stack from `main`, detailed in [`plan.md`](./plan.md):

1. E1 `feat(platform)`: the App Store billing source (contracts, migration, entitlement guard, versioned status).
2. E2 `feat(platform)`: verification, intents, restore, the notifications webhook, the reconciler and credit grants.
3. E3 `feat(shell)`: read-only App Store billing on Web Desktop, Web Canvas, Electron Desktop and Web Mobile.
4. E4 `feat(mobile)`: StoreKit through `expo-iap` and the purchase mode.
5. E5 `feat(mobile)`: paywalls, credit, Billing, the deletion notice and the `docs/dev/mobile-shell.md` policy update.

## Acceptance checks

1. On a physical iPhone and iPad with a sandbox tester, J1–J4 each buy Starter, Builder and Max, and the computer provisions in the chosen region.
2. Killing the app between the App Store sheet and confirmation still fulfills the purchase exactly once (one entitlement, one computer, one ledger entry).
3. Replaying the same notification and the same transaction changes nothing.
4. A Stripe subscriber gets 6.8 on iOS, and an App Store subscriber cannot open web checkout or the portal. When Stripe completes first, the Apple purchase takes over the same running computer, and Stripe is canceled and refunded in full. When Apple completes first, the Stripe checkout provisions nothing and is canceled and refunded. A failed Stripe refund is retried, then pages support, and access is unchanged throughout.
5. Restore works on a second device signed in to the same account and reports `linked_to_another_account` on a different account. A purchase without a token (simulated offer-code redemption) is claimed on Restore, its earlier `unclaimed` notifications are applied, and the next renewal arrives with the owner's token.
6. Grace, expiry, refund and refund-reversed notifications move access as specified, using App Store Connect's sandbox test notifications. `CONSUMPTION_REQUEST` is recorded and gets no reply.
7. With the credit flag on for a test account, credit packs add credit visible on Web Desktop, and a refunded pack removes only the unspent part. `verify-funded-ai-ledger` passes.
8. With the flag off or unreadable, iOS shows no purchase entry points, and renewals still extend access. 6.7b covers StoreKit being unavailable or the flag turning off between loading 6.1 and tapping Subscribe. With only the credit flag off or unreadable, plans stay on sale, Billing shows no credit section, a credit intent is refused, and credit already paid for is still granted, restored and refunded.
9. Released app builds (no `entitlementSourceVersion`, or version 2) still parse the status of an App Store subscriber, also while a plan change is scheduled.
10. Android shows no price, purchase button or purchase link (Jest on the real screens).
11. Account deletion with an active subscription shows 7.7 and completes.
12. The first build, submitted with the three plans and credit off, passes App Review.
13. A sandbox purchase on an account outside the allowlist is refused. On the demo account, a sandbox expiry, refund and the 24 h cleanup leave its `override` computer and any credit not bought in the sandbox untouched.

14. Two devices of one account start plan purchases at once: one gets an intent and the other `purchase_in_progress`, with one `open` intent left (Postgres race test). Free admission racing an intent ends with exactly one of them.
15. During Ask to Buy, 6.1 shows Free turned off with its reason, and the journey offers no Free. A cancel gives the intent back and Free returns. After Ask to Buy, another plan cancelled leaves Free refused on the server and off on 6.1, another device refused `purchase_in_progress`, and the next purchase naming the first intent; an approval after a restart is sent with the first intent. All of it lifts 24 h after the first intent was created (Postgres and app tests).
16. A purchase start whose answer is lost, the first one included, never locks the account: the same device's retry is accepted, giving the lost intent back, and Free returns without a relaunch once the device gives it back, from the purchase itself or when 6.1 opens. A second device is still refused, and a purchase waiting for Apple under the lost one holds again when the retry is cancelled. A start still waiting for its answer stays `open` on the server when Apple's sheet opens, whatever 6.1's or the launch's give-back answers meanwhile, and a start that reaches the server after its give-back is given back with the next purchase (Postgres and app tests).
17. A charge refused for a free owner is answered the same way on every redelivery and pages support once; after the free computer is gone, the next redelivery grants the plan. Restore reports it as not applied, with Contact support.
18. Restore of a purchase with no account names the signed-in email first; Cancel links nothing and calls nothing at Apple, and only a yes links it, sent with a token for the account it named. If the signed-in account changed while the question was open or while the token was fetched, or is unknown, nothing is linked and 6.1 and Billing show "Couldn't restore purchases"; trying again asks with the account signed in then (app tests).
19. A notification that arrives first for an owner with intents in two regions leaves the region unset, and the app's post with its intent then sets the right one.
20. Closing the app with Apple's sheet open leaves the intent held after the relaunch though StoreKit holds nothing unfinished: Free stays off, a purchase Apple approves later is sent with it, the same iPhone can buy a plan naming it, and it lifts after 24 h (app tests).
21. After a Builder plan on a Hillsboro computer ends, the gate says the plan ended and the computer is paused, and 6.1 on a phone in Europe offers Starter and Builder in Hillsboro at their sizes there, never Max and never another region. After the computer is deleted, 6.1 offers every plan in the closest region again.
22. After Max is moved to Starter on a physical iPhone, Billing says "Changes to Starter" with the renewal date within two minutes, without a restart, and Change plan marks Starter as scheduled. After a cancel in Apple's sheet it says "Ends" the same way. Leaving Billing open afterwards sends no further requests (app tests count them).
23. An installed build that asks for version 2 still shows Billing while a change is scheduled, and the new build still shows Billing against a platform without version 3.

## Risks

1. **Review**: Apple may still object that extra computers are web-only (Decisions), or to thin-client rules (4.2.7(e)).
2. **Sandbox abuse and test leakage**: TestFlight purchases are free. Only dedicated test accounts on the allowlist get sandbox fulfilment. They cannot hold real plans or credit, and sandbox events act only on what sandbox purchases created.
3. **Plan changes and disks**: no plan change resizes a computer automatically (Decisions), so an owner who upgrades in iOS Settings waits for support to resize their computer. The policy still needs Hamed's confirmation.
4. **Two billing systems** raise support load; double-billing alerts go to support from day one.
5. **Second App Store charges outside the app**: a subscription bought outside the app, or on the same iPhone after switching Apple ID while the first purchase is still pending, can still charge an account twice. The server never applies it as a second plan and pages support, but only Apple can refund it (Double-billing guards).
6. **Free waits after the app closed mid-sheet**: the intent of a sheet still open when the app closed stays held for up to 24 h, because nothing on the device shows whether Apple will still charge it. Someone who closed the app on Apple's sheet without paying can't start Free, and another device can't buy a plan, until it lapses; the same iPhone can still buy one (Decision 10). Giving it back at launch instead would let a later approval arrive with no hold, after Free or another device had started (Double-billing guards).
