# 2796 plan: Apple In-App Purchase on Native Mobile (iOS)

Ticket [ENG-778](https://linear.app/matrix-os/issue/ENG-778) · Spec: [`spec.md`](./spec.md) · Flags: `app-store-purchases`, `app-store-credit-purchases` · Capability: `APP_STORE_PURCHASES_ENABLED`

The spec PR merges first, on its own. The code then ships as one GitHub native stack, `ios-iap`, of five layers cut from `main` (`gh stack init`, `gh stack add`, `gh stack submit`). Every layer links ENG-778 and the stack, stays within 50 files and 3,000 additions (lockfile excluded), and works on its own with the flag off. If E2 grows past the limit, split it into verification (intents, transactions, restore and claims, sandbox rules) and notifications (webhook, reconciler, credit refunds, the Stripe takeover and its compensation).

Each layer runs, in order: failing tests first, implementation, `bun run typecheck`, `bun run check:patterns`, `bun run test`, react-doctor (React layers), `bun run build:shell:production` (shell layers), the mobile gates in `docs/dev/mobile-shell.md` (mobile layers), live evidence for each affected surface, and Greptile 5/5.

Tests follow `docs/dev/testing-effectiveness.md`. Platform tests run the real routes against CI Postgres with JWS fixtures signed by a test certificate chain (local-testing environment). The only fakes are the App Store Server API at its HTTP boundary, the native `expo-iap` module in Jest, and the clock. Real purchases are checked in the sandbox on a physical iPhone and iPad.

## Ownership

Spec 2792 (WS-15, ENG-771) owns most billing files, and spec 2794 (WS-17, ENG-773) owns the mobile onboarding screens. This stack edits them by agreement with those owners, keeps the edits additive where possible, and rebases onto their open stacks (for example #4095, which changes the billing contracts).

| File | Owner | Edit here |
| --- | --- | --- |
| `packages/contracts/src/billing-public.ts`, `billing-catalog.ts` | WS-15 | Add `app_store` and the versioned fields |
| `packages/platform/src/billing.ts`, `billing-entitlement-resolver.ts`, `billing-status-route.ts`, `billing-routes.ts`, `database/billing-entitlements.ts` | WS-15 | New source, guards, route mounts |
| `packages/platform/src/free-tier/free-owner-compensation.ts`, `billing/free-owner-stripe-compensation.ts`, `billing/webhook-handler.ts` | WS-15 | The `app_store_conflict` compensation reason; Stripe events on an App Store slot or a sandbox test account provision nothing |
| `shell/src/components/settings/sections/Billing*`, `desktop/src/renderer/src/features/settings/sections/BillingSection.tsx` | WS-15 | Read-only App Store state |
| `apps/mobile/app/settings-detail/{billing,delete-account}.tsx` | WS-15 | 6.8, 7.1–7.4, 7.7 |
| `apps/mobile/components/JourneyGate.tsx`, mobile onboarding screens | WS-17 | Paid-plan buttons on 3.1, 3.4, 3.7, 3.8 and `plan_required` |
| `packages/platform/src/app-store/**`, `migrations/app-store.ts`, `contracts/src/app-store-catalog.ts`, `apps/mobile/lib/app-store/**`, `apps/mobile/components/purchase/**` | This stack (new) | All |

## Stack `ios-iap`

| L | Title | Main files | Failing tests first | Depends on |
| --- | --- | --- | --- | --- |
| E1 | `feat(platform): add the App Store billing source` | `contracts/src/app-store-catalog.ts`, `contracts/src/billing-public.ts`, `platform/src/database/migrations/app-store.ts`, `db.ts`, `billing.ts`, `database/billing-entitlements.ts`, `billing-entitlement-resolver.ts`, `billing-status-route.ts` | A released-client status request (no `entitlementSourceVersion`) still parses for an App Store subscriber; v2 returns `app_store`. A Stripe upsert cannot replace an active App Store entitlement, and a plain App Store upsert cannot replace an active Stripe one (only E2's takeover can). `billing_runtime_actions` accepts exactly one subscription reference | Spec merged |
| E2 | `feat(platform): verify App Store purchases and notifications` | `platform/src/app-store/{config,verifier,api-client,intents-route,transactions-route,restore-route,claim,notifications-route,fulfillment,takeover,sandbox,reconciler}.ts`, `free-tier/free-owner-compensation.ts`, `billing/free-owner-stripe-compensation.ts`, `billing/webhook-handler.ts`, `billing-routes.ts`, `main.ts`, `platform-startup.ts`, `feature-flags/server-flags.ts`, `package.json` (`@apple/app-store-server-library`) | A forged or wrong-bundle JWS is refused. A token for another owner returns `linked_to_another_account`. A tokenless purchase is `unclaimed` on the transactions route, is claimed on Restore (first claim wins), gets Set App Account Token, and its stored notifications apply. The same notification and the same transaction fulfill once. Out-of-order notifications keep the newest state. `billed_elsewhere` and `billed_by_app_store` both hold. Stripe-first: the Apple purchase takes over the running computer, and Stripe is canceled and fully refunded, with no suspension from Stripe's cancellation webhook. Apple-first: the Stripe checkout provisions nothing and is refunded. A failed refund retries, then reaches `refund_failed` and pages support. Sandbox events touch only allowlisted test accounts' sandbox rows; a Production purchase or Stripe event on a test account, and a Sandbox purchase elsewhere, are refused. `CONSUMPTION_REQUEST` is recorded with no reply. Grace, expiry, refund and refund-reversed move access. Credit grants and refunds pass `verify-funded-ai-ledger`. Flag off refuses intents but still processes renewals; the credit flag off refuses credit intents only and still grants paid credit | E1 |
| E3 | `feat(shell): show App Store billing read-only on the web` | shared Billing derivation in `packages/ui/src/billing/**`, the shell and Electron Billing sections, tests | An App Store subscriber sees "Billed by the App Store" and no Stripe portal or checkout on Web Desktop, Web Canvas, Electron Desktop and Web Mobile | E1 |
| E4 | `feat(mobile): StoreKit purchases with expo-iap` | `apps/mobile/package.json`, `app.config` plugin entry, `lib/store-policy.ts` (purchase mode), `lib/app-store/{products,purchase,listener,restore}.ts`, `lib/requests/app-store.ts` | Purchase mode is `none` on Android and when `canPurchaseInApp` is false. A transaction is finished only after the server confirms. An unfinished transaction is posted again at launch, and an `unclaimed` one stays unfinished until Restore. Restore sends current entitlements plus unfinished transactions. Pending (Ask to Buy) is reported as pending | E2 |
| E5 | `feat(mobile): paywalls, credit and App Store billing` | `components/purchase/**` (6.1–6.7, 6.9, 6.10), `app/settings-detail/{billing,delete-account}.tsx` (6.8, 7.1–7.7), `JourneyGate.tsx` and onboarding screens (3.1, 3.4, 3.7, 3.8), the model picker "Buy credit", `docs/dev/mobile-shell.md` § Store Purchase Policy | The paywall shows StoreKit prices with the 3.1.2 disclosure and Restore. Android renders no price or purchase element. Free owners see Restore purchases but no "See plans" and no credit purchase. Deletion with an active subscription shows the Apple notice and still completes | E4 |

## Release order

1. Merge E1–E2 and deploy the platform to Cloud Run with the flag off.
2. Set up App Store Connect (spec § App Store Connect setup) and point notifications at production and sandbox.
3. Merge E3; it ships in the next host bundle and platform deploy.
4. Merge E4–E5 and build a new binary with EAS (OTA cannot add StoreKit). Test in TestFlight with sandbox testers on iPhone and iPad.
5. Turn `app-store-purchases` on for the team's test accounts and the App Review accounts (all on the sandbox allowlist), and `app-store-credit-purchases` for the team's test accounts only. Submit the build with the three plans and a review note that credit is not on sale yet.
6. Widen `app-store-purchases` after approval.
7. To open credit later (spec Decisions 9): submit the packs with an app version, wait for approval, then turn credit on for the web and iOS together.

## Evidence

Each layer with UI attaches live captures for every affected surface (`scripts/pr-evidence upload`): Web Desktop, Web Canvas, Web Mobile (preview VPS), Electron Desktop (Mac), and Native Mobile (sandbox purchases on a physical iPhone and iPad, plus an Android capture showing no purchase UI).
