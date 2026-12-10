# Spec 2727: upgrade from a free metal VM to a paid Hetzner VPS

**Status**: Draft for Hamed's review. **Ticket**: [ENG-606](https://linear.app/matrix-os/issue/ENG-606). **Builds on** spec 2691's free metal design (ENG-520) and the Free plan panel (PR #3811). Paid metal upgrades (spec 2726, PR #3809, ENG-605) are a separate feature.

## Goal

A free owner upgrades from Settings > Billing to **Starter ($20/month)**, **Builder ($100/month)** or **Max ($200/month)** on the existing Stripe prices. Each upgrade moves the owner's computer from a free metal VM to a Hetzner VPS. The owner keeps their handle and supported data, pays one initial invoice, and ends with one active computer.

## Clarifications

### Session 2026-11-30

- Q: When does a Free owner pay for an upgrade? → A: Starter, Builder, and Max charge the first invoice at Checkout without a trial. The move starts after Stripe confirms payment.
- Q: What happens to supported credentials stored outside the Matrix home folder? → A: The upgrade transfers them automatically in an encrypted, allowlisted bundle.
- Q: How long does Matrix retain the old free VM after verification? → A: Keep it suspended for 48 hours, then queue it for deletion.
- Q: What happens if a paid owner returns to Free and their data exceeds free VM capacity? → A: The policy is unspecified.
- Q: When does Matrix create the Hetzner VPS? → A: Start preparing an empty VPS when Stripe Checkout opens, subject to prebilling capacity. Copy owner data only after payment confirmation and delete the unused VPS if Checkout expires.

## Non-goals

- New Stripe products, prices, or plan names.
- Resizing a free metal VM or provisioning a paid metal VM.
- Live migration, or moving existing Hetzner owners to metal.
- Paid to paid plan changes (Builder to Max is spec 2726 journey 3).
- In-app purchase on Native Mobile.
  - On iOS, [spec 2796](../2796-ios-in-app-purchases/spec.md) adds Apple In-App Purchase; free-to-paid upgrade through it waits for this spec.

## Placement decision

| Plan | EU Hetzner VPS | US Hetzner VPS |
| --- | --- | --- |
| Starter | `cpx22` · 2 vCPU, 4 GB RAM, 80 GB disk | `cpx21` · 3 vCPU, 4 GB RAM, 80 GB disk |
| Builder | `cpx42` · 8 vCPU, 16 GB RAM, 320 GB disk | `cpx31` · 4 vCPU, 8 GB RAM, 160 GB disk |
| Max | `cpx52` · 12 vCPU, 24 GB RAM, 480 GB disk | `cpx41` · 8 vCPU, 16 GB RAM, 240 GB disk |

Resolve the destination from the existing paid Hetzner catalog in `packages/contracts/src/billing-catalog.ts` for the owner's selected region. This keeps paid upgrades on the existing paid VPS isolation, access-control, and backup path. Any future paid metal upgrade gets its own design and security review.

Before Checkout, show the destination region, vCPU, RAM, disk, expected interruption, and which credentials transfer automatically. Make Starter's 4 GB RAM explicit because the free VM can reach 8 GiB. Keep the quoted plan, machine shape, and region through fulfillment.

## Journey (all surfaces)

| Surface | Upgrade call to action | Progress and result |
| --- | --- | --- |
| Web Desktop, Web Canvas | Settings > Billing > Free plan panel: plan cards, then Stripe Checkout | Upgrade status card plus a shell toast |
| Electron Desktop | Same panel. Checkout opens through the existing external-URL handler | Same status card, polling the upgrade status endpoint |
| Web Mobile | Same panel (`allowsExternalPurchaseLinks()` is true on the web build) | Same status card |
| Native Mobile | **None.** The store purchase policy (`docs/dev/mobile-shell.md`, Guideline 3.1.3(f)) allows read-only plan status only | Read-only status such as "Moving your computer" or "Upgraded to Builder". No price or purchase links |

Steps:
1. **Pick** a plan and region. The platform places a capacity hold and shows the Hetzner configuration.
2. **Pay.** `POST /billing/checkout` with `mode: "upgrade"` opens Stripe Checkout on the existing subscription price. The checkout attempt ID is the idempotency key. Checkout charges the first invoice immediately for all three plans without a trial. As Checkout opens, Matrix starts preparing an empty VPS in the background when prebilling capacity permits.
3. **Move.** Once the first invoice is confirmed paid, the platform copies owner data to the staged Hetzner VPS, briefly makes the source read-only, and finishes the copy. The source stays active until the target passes verification and routing switches.
4. **Done.** Billing shows the new plan and the owner reconnects to the always-on VPS through their existing handle.

All surfaces render one shared `UpgradeStatus` contract (`packages/contracts`) through shared derivations.

## Capacity, Checkout, and staged provisioning

- **Hold**: an `upgrade_holds` row (30 min TTL, swept every minute) binds the attempt to the Hetzner server type and region. This is a platform admission hold. A ready staged VPS confirms provider capacity.
- **Payment and fulfillment**: allow upgrade Checkout for the authenticated owner with an active free source and a matching hold. Before starting the move, use signed Stripe events to verify the first invoice is settled and matches the owner, checkout attempt, subscription, and selected price. Scope the exception to the free-owner compensation guard to that upgrade attempt. An expired hold can be renewed only for the quoted shape and region. Two separate deadlines apply. **Switch deadline**: the target must reach `switched` within 2 h of confirmed payment; otherwise page support, restore the source to writable, refund the first invoice, and cancel the subscription using the existing compensation path. **Watch**: after `switched`, the move reaches `verified` after a 24 h watch with no automatic refund; see Rollback.
- **Staged provisioning**: after creating the Stripe Checkout Session, start the existing prebilling worker under its existing capacity limits. Reuse Hetzner's golden snapshot or clean-image path to prepare an empty VPS on a non-routable staged row. Give the upgrade its own provisioning path alongside the active free VM because the existing customer path looks up the active primary slot. Disable owner data sync and restore on the target until payment is confirmed. If prebilling capacity is exhausted, create the same quoted VPS after confirmed payment. If the session expires unpaid, release the hold and reuse `cleanupExpiredPrebillingCheckout` to delete the unused VPS.

## Data move

**Copied**:

| Data | How |
| --- | --- |
| Owner Postgres | Final `matrix-db-backup` dump to an upgrade-scoped R2 key; target runs `matrix-restore.sh` on that exact dump |
| Owner home (`/home/matrix/home`): files, app sources, projects, bots, terminal tab metadata | Sync-agent home mirror; the final flush ends at a barrier with one manifest generation, which the target hydrates exactly |
| Owner data the mirror hard-excludes (`home-mirror-ignore.ts`): `.hermes`, `.worktrees`, and every `.git` folder | Separate upgrade archive: a tar of these paths, streamed to an upgrade-scoped R2 key during warm sync and again after the final flush, then extracted on the target before verification. It skips symlinks and special files |
| Build outputs and dependency folders (`dist`, `build`, `.next`, `node_modules`, caches) | Not copied. The target rebuilds apps from source (`build-default-apps.mjs` for default apps, each app's recorded build for owner apps) and reinstalls dependencies |
| Kernel `system/matrix.db` | `VACUUM INTO` copy from a read-only connection (spec 2691), restored before the gateway opens it |
| Messaging bridges | `matrix-messaging-backup`, then `matrix-messaging-restore` |
| Supported credentials outside home: SSH keys, GitHub CLI, and coding-agent logins | Automatically transfer allowlisted credential files after payment in an encrypted bundle scoped to this upgrade. Restore them for the owner with restrictive file permissions |
| Developer tools | Reinstalled from recorded tool ids |
| Funded-AI balances | Moved in the switch transaction; no second starter grant |

**Not copied**: build outputs and caches (rebuilt), other hard-excluded secret folders such as `.ssh`, `.claude`, and `.codex` except allowlisted credential files in the bundle above, running processes, Zellij sessions and scrollback (tabs are recreated), owner-installed `apt` packages (stated before paying), memory snapshots, and platform-issued tokens (the target gets new ones; old ones are revoked at the switch).

**Sequence** (a resumable state machine on the `free_upgrades` row; every transition is a compare-and-set on `state` and `generation`):
`held -> paid -> target_building -> warm_synced -> read_only -> final_synced -> restored -> verified_target -> switched -> verified -> source_retired`

- **Warm sync**: take an on-demand Postgres dump and seed the home mirror from the source while the owner works. Free metal has no guaranteed hourly off-host backup. Restore those upgrade-scoped objects to the staged target before quiescing.
- **Read-only window** (`read_only` to `switched`, target < 5 min for a full 40 GiB free disk): the free VM goes `quiescing`; the gateway refuses new runs and writes; runs settle or are canceled at 10 min; terminals detach with a "moving" notice; then the final dump and flush. Reads, downloads and export keep working.
- **Verify before switching**: identical inventory on both machines (row counts per table, manifest hash per home root, archive manifest hash for hard-excluded paths, tool ids, bridge state), every app rebuilt successfully, and gateway health. The inventory skips only the paths listed as not copied.

## Cutover and routing

Routing is already DNS-free: session routing on `app.matrix-os.com` and `/vm/<handle>` resolve the active `user_machines` row.

- **One transaction** under the owner lock and funding advisory lock: source row to `upgrade_source` (out of the active index), staged target (spec 2691 D10) promoted into the `(clerk_user_id, runtime_slot)` slot with the same handle, paid entitlement activated, balances moved, generation bumped. Free-owner checks must ignore the retained source once it leaves the active slot.
- **After commit**: the proxy drops its upstream cache; WebSockets close with a `moved` code; clients reconnect through existing waking states onto the target.

## Rollback

| When | What happens |
| --- | --- |
| Before `switched` (including a missed 2 h switch deadline) | Queue the Hetzner target for deletion, lift read-only on the free VM, release the hold, and refund if paid. The owner keeps working on the free VM |
| After `switched`, before `verified` (24 h watch) | The paid VPS stays in use. A failed health check pages support; there is no automatic refund. Only an operator can reverse the switch: writes made on the target since the switch are exported first (fail closed if that export fails), the source returns to the active slot with its free entitlement, and the first invoice is refunded and the subscription canceled |
| Watch ends with no reverse switch | Move to `verified`; the paid plan stands |

## Releasing the free slot

The free **entitlement** and the source **VM's disk** are released at different times:

- **Entitlement, at the switch transaction (the only release point)**: the paid entitlement replaces the free entitlement, so the owner leaves the free plan admission count and another owner may claim that slot. The source leaves routing and is suspended. An operator reverse switch restores the free entitlement even if the free plan is full, because the source VM still exists.
- **Disk, after teardown**: keep the source suspended through the 24 h watch and for **48 hours** after `verified`. Then queue it with `enqueueMetalVmDeletion` (reason `upgraded`). Host placement keeps counting its disk and snapshot until teardown is confirmed.

## Sleep on paid

- Keep the source awake during data transfer and cutover. After cutover, keep the retained source out of automatic wake and routing.
- The paid Hetzner VPS stays awake and uses the existing paid channel behavior.

## Downgrade and cancel

- **Cancel**: use the existing paid Hetzner grace period and billing suspension.
- **Paid to free**: once paid access has ended and free capacity is available, build a free metal VM from its golden disk and restore the owner's R2 backup if the data fits. The case where the data exceeds the free VM's usable capacity is unspecified.

## Concurrency

- **One active upgrade per owner**: a partial unique index on `free_upgrades(clerk_user_id) WHERE state NOT IN ('source_retired','abandoned')`, inserted with `ON CONFLICT DO NOTHING`, then the existing row is selected.
- **Double clicks, two devices**: `claimCheckoutAttempt` returns the same open Checkout URL for the same selection; a different one gets `409 checkout_pending` or the existing mismatch replacement. Holds are keyed by attempt. Free provisioning already answers `checkout_pending`.
- **Webhooks**: the `billing_webhook_events` insert-once gate covers redelivery. Compare-and-set transitions ensure that confirming the same paid invoice again cannot start a second move.
- **Runner**: leased and resumable. Each step is idempotent by upgrade ID plus generation. Look up Hetzner servers by the upgrade label before retrying create.

## Security architecture

| Route | Caller | Auth |
| --- | --- | --- |
| `POST /billing/upgrade/hold`, `POST /billing/checkout` (`mode: "upgrade"`) | Signed-in owner (web surfaces) | Clerk session. Owner taken from the session, never from the body |
| `GET /billing/upgrade/status` | Owner, every surface including Native Mobile | Clerk session or the existing mobile token. Read-only |
| `POST /billing/webhooks/stripe` | Stripe | Signature check (existing) |
| `POST /internal/upgrades/:id/rollback` | Operator | Platform bearer plus an admin Clerk session |
| hostd source suspension and deletion | Platform | mTLS plus per-host bearer (existing) |
| Gateway `quiesce` and `upgrade-export` | Platform | `UPGRADE_TOKEN` plus `x-platform-verified` (existing VPS auth) |

- **Input validation**:
  - Hono `bodyLimit` on every mutating route, including DELETE.
  - Strict Zod schemas: `planSlug` enum, `regionSlug` enum, `mode` literal, upgrade id as a UUID path param. `returnPath` goes through `resolveReturnPath`.
  - The dotfile bundle uses an allowlist of paths resolved with `resolveWithinPrefix`, skips symlinks (`lstat`), has a size cap (256 MiB), and rejects device and special files.
- **Error policy**: generic codes only (`capacity_unavailable`, `checkout_pending`, `upgrade_in_progress`, `upgrade_failed`, `unavailable`); provider, hostd, Stripe and Postgres errors, hosts and paths are logged server-side. Native Mobile never receives a price, URL or purchase copy.
- **Secrets**: use a separate key for each upgrade's credential bundle. Restrict access to that upgrade's source, target, and worker as needed. Delete the bundle and key at `verified` or abort. Revoke old machine tokens at the switch and keep the suspended source read-only.

## Failure modes

| Failure | Handling |
| --- | --- |
| Hold fails | Show that the selected plan and region are unavailable. Checkout stays closed |
| Checkout expires unpaid | Release the hold and queue any staged VPS for deletion. The free VM stays active |
| Paid, but the hold expired or capacity is unavailable | Renew the hold for the quoted shape and region. If the 2 h switch deadline is missed, restore writable access on the free VM and refund |
| Hetzner create fails or times out | Reconcile by upgrade label, then retry the quoted region and shape (at most 3 attempts). Refund if the target cannot be delivered |
| Final dump or flush fails | Stay `read_only` for at most 15 min while retrying, then roll back to writable on the free VM |
| Inventory mismatch | No switch. Roll back and page |
| Platform crash mid-run | The lease expires and another worker resumes from the compare-and-set state |
| Switch transaction fails | Nothing moved. Retry. The source is still read-only and inside its deadline |
| Webhook delayed | "Confirming payment"; the status route checks the session via the existing settling-attempt logic |
| Account deletion mid-upgrade | The owner lock refuses new steps; the runner aborts and refunds; both machines follow deletion |

## Resource management

- Holds: 30 min TTL, swept every minute. One open upgrade per owner; at most 5 concurrent moves fleet-wide and 2 per metal host (configurable).
- Upgrade-scoped R2 objects are deleted at `verified`; a daily sweep removes orphans older than 7 days.
- Every external call has `AbortSignal.timeout` (10 s APIs, 30 s downloads, existing hostd timeouts). No upgrade state lives in memory.

## Integration wiring

- **Config**: `loadFreeUpgradeConfig(appEnv)` reads the capability gate `FREE_UPGRADE_ENABLED` and the concurrency limits with a Zod schema at startup and fails startup on invalid values. When the capability gate is off, upgrade routes return `unavailable` and the workers do not start.
- **Rollout switch**: a new `free-upgrade` PostHog flag (`PLATFORM_FEATURE_FLAGS.freeUpgrade`) is read per owner through `resolveRuntimeSwitch`, fail-closed. A new upgrade (hold, Checkout) starts only when the capability gate AND the flag are on; flag off or unreadable returns `unavailable`. The status route reports `canUpgrade` from the same check, and the Free plan panel shows the purchase button only when `canUpgrade` is true, so no surface reads the env gate or the flag on its own. Turning the flag off stops new upgrades only: the workers keep running, so paid or in-flight upgrades still finish or roll back.
- **Routes** (web replicas): `packages/platform/src/main.ts` mounts the hold, status, and rollback routes beside the billing routes. The Stripe webhook handler moves a confirmed attempt to `paid` in its existing transaction. Web replicas only write rows; they never run move steps.
- **Workers** (`PLATFORM_ROLE=worker` replica): `platform-startup.ts` starts the upgrade runner (polls every 15 s) and the hold sweeper (every minute) only when `shouldEnablePlatformBackgroundWorkers` is true. They start after migrations and after the Kysely db, customer VPS service, prebilling coordinator, metal hostd client, Stripe client, and R2 bundle store exist. Each dependency is passed in at construction, never through `globalThis`, and a missing one fails startup.
- **Shutdown**: both workers register with `createPlatformStartupWorkerCleanup`. Shutdown stops the timers, waits up to 30 s for the in-flight step, and leaves the lease to expire so another worker resumes.
- **Transfer credentials**: the worker creates a data key per upgrade and wraps it with `FREE_UPGRADE_BUNDLE_KEK`, which only the worker service reads from the secret manager. The source receives short-lived presigned upload URLs over hostd mTLS. The target receives download URLs and the data key over its `UPGRADE_TOKEN` channel. Neither machine gets bucket credentials.

## Documentation

A separate `FinnaAI/matrix-os-site` PR adds an upgrade guide under `content/docs/` (Billing section). It covers the plan shapes per region, the read-only window, what is copied, what is rebuilt or not copied, the credential transfer, the refund rules for the 2 h switch deadline and the 24 h watch, cancellation, and the read-only status on Native Mobile. It is a deliverable of this spec and merges before the call to action is enabled.

## Re-enabling the call to action

Enable the in-app upgrade on the Free plan panel from PR #3811 by turning on the `free-upgrade` flag (first for staff, then for a widening cohort) once `FREE_UPGRADE_ENABLED` is set, acceptance checks 1 to 8 pass on staging, and the documentation PR above has merged.

## Acceptance checks

1. On staging, upgrade a free owner with sample data to **Starter**, **Builder**, and **Max** in each supported region. Before payment, verify the quoted shape, that the free VM remains active, and that prebilling prepares an empty, non-routable Hetzner VPS without copying owner data. Confirm that Checkout creates one subscription without a trial and charges one initial invoice. After Stripe confirms payment, verify a Hetzner target of the quoted shape, the copied chats, files, app data, `.hermes` state, `.worktrees` and `.git` history, rebuilt apps, cron job, and bridge, the same handle and URLs, and one active `user_machines` row.
   Use disposable credentials to verify automatic transfer of allowlisted entries, exclusion of unsupported entries, restrictive file permissions, and cleanup of the bundle and key at `verified` or abort.
2. The read-only window targets under 5 min, and the paid VPS stays awake afterward.
3. Double-clicking, and upgrading from two browsers at once, produce one Checkout session and one upgrade.
4. Missing the 2 h switch deadline rolls back and refunds; a health failure during the 24 h watch pages support without a refund until an operator reverses the switch. Killing the runner at each state, then resuming, completes without duplicate machines or charges. Forcing a failure before the switch leaves the free VM writable and refunds the payment. Expiring an unpaid Checkout releases the hold and deletes the staged VPS. When prebilling is at capacity, confirmed payment starts provisioning the quoted VPS.
5. At the switch transaction the source leaves routing and the owner leaves the free plan admission count; an operator reverse switch restores the owner's free entitlement. Verify that the source stays suspended through the watch and for 48 hours after `verified`, is queued for deletion when that period ends, and releases its disk and snapshot capacity only after teardown.
6. Native Mobile shows upgrade progress with no purchase UI (jest test plus device capture). Web Desktop, Web Canvas, Electron Desktop and Web Mobile each have live captures of the full flow.
7. Paid to free rebuilds a 40 GiB free VM from the Hetzner owner's R2 backup when the restored data fits.
8. With the capability gate on and the `free-upgrade` flag off or unreadable, the hold route returns `unavailable`, `canUpgrade` is false, and no surface shows the purchase button. Turning the flag off mid-move lets that paid upgrade finish or roll back.

## Risks

1. **Data left behind on a move**: state outside `MATRIX_HOME`, the upgrade archive, and the allowlist (apt packages, custom services) is lost. Mitigation: pre-payment notice and an inventory of unknown top-level paths.
2. **Charge with no machine**: a failed move depends on the refund path every time; a miss becomes a chargeback. Test deadline alerts and refunds end to end.
3. **Read-only window overruns** (large home, slow R2, runs that never settle): bounded at 15 min, then rollback.
4. **Backup exposure during transfer**: scope transfer objects to the upgrade, limit each machine to its required objects, and delete transfer copies at `verified`.
