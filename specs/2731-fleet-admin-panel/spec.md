# 2731: Fleet Admin Panel

- Ticket: [ENG-623](https://linear.app/matrix-os/issue/ENG-623) (assignee: Hamed)
- Related: [spec 2691 runtime substrates / free tier](../2691-runtime-substrates-free-tier/), ENG-520, [spec 2689 collaborative app sharing](../2689-collaborative-app-sharing/spec.md)
- Status: draft for review. Spec only; no product code.

## 1. Goal

Staff need one place to see every Matrix computer and act on it: metal host
capacity, which metal VMs are running or sleeping and how they perform, the
Hetzner VPS fleet, and for each computer the owner's Clerk account, Stripe
billing, PostHog activity and funded AI usage. Staff must be able to wake,
sleep, start, stop, resize and destroy computers, add a month, and refund a
charge, with every action audited.

Hamed asked for the panel to be "in my Matrix" and shareable to the org with
the right permissions. The panel is a Matrix app (UI only). The platform owns
every data join, every secret and every action.

Today this needs SQL, the Stripe dashboard, the Clerk dashboard, PostHog and
SSH. The existing endpoints do not cover it:

- `GET /vps/fleet` takes the shared platform secret and probes every running
  VPS on each request (`packages/platform/src/customer-vps-routes.ts:446-479`).
  It has no metal view, no owner join and no per-staff identity.
- `GET /internal/free-tier/capacity` returns only counts, behind the operator
  secret (`packages/platform/src/free-tier/invites.ts:149-200`).
- `GET /admin/dashboard` is the legacy Docker container view
  (`packages/platform/src/legacy-container-routes.ts:345`). It does not apply
  to VPS or metal runtimes.

## 2. Recommended architecture (summary)

1. **Platform admin API.** A new `/api/admin/fleet/*` route group in
   `packages/platform`, served on the app domain. It authenticates the human
   staff member (Clerk browser or device session), then checks fresh membership
   in the internal Clerk org (`MATRIX_INTERNAL_CLERK_ORG_ID`) and a
   platform-stored fleet role. Every external secret stays on the platform.
2. **First-party Matrix app.** `home/apps/fleet-admin` is a Vite default app.
   The app bridge gives this one app identity a narrow, exact-path capability
   that calls the admin API with the viewer's own session. The launcher shows
   the app only to staff.
3. **Sharing is role granting.** A staff `owner` grants `viewer`, `operator`
   or `billing` to an internal-org member from inside the panel. That member
   opens the same app on their own Matrix and sees only what their role allows.
   A 2689 share is not used, because 2689 has no roles and gives guests full use
   (2689 FR-007).
4. **Metrics.** hostd adds `GET /v1/metrics`. A platform worker samples each
   metal host every 60 s (and each VM every 5 min) into bounded tables kept for
   14 days (hosts) and 7 days (VMs). Hetzner VPS metrics are read on demand from
   the Hetzner metrics API and cached.
5. **Actions.** Every action follows prepare, confirm, execute. Each action has
   an idempotency key. Its state lives in `fleet_admin_actions` and an
   append-only `fleet_admin_action_events` log. A database-only change commits
   in the same transaction as its audit event. A call to Stripe, Clerk, hostd or
   Hetzner is bracketed by audited `executing` and final states, and a
   reconciler finishes any action that was interrupted.

## 3. Users and roles

The actor must be a current member of `MATRIX_INTERNAL_CLERK_ORG_ID`, using
the positive-evidence membership projection with a 60 s maximum age
(`packages/platform/src/private-preview-access.ts:13-38`,
`packages/platform/src/organizations/projection.ts:45`). The actor must also
hold an active row in `fleet_admin_grants`. Either check failing means 403.
Membership ending revokes access within 60 s without editing grants.

| Role | Sees | Can do |
|---|---|---|
| `viewer` | Overview, hosts, VM list and detail, metrics, plan, AI usage totals, masked email (`h***@example.com`) | Nothing |
| `operator` | Viewer, plus full email, the Clerk panel and the PostHog panel | Wake, sleep, start, stop, resize, add or remove a free-tier invite |
| `billing` | Operator, plus the Stripe panel and charges | Operator actions, add a month, refund |
| `owner` | Everything, including the audit log of all actors | Billing actions, destroy, ban or unban, grant or revoke roles |

The roles are hierarchical: each one includes the roles above it.
Permissions are derived in one pure function, `fleetPermissions(role)`, used
by both the routes and the session response. They are never stored.

**Why a platform table instead of Clerk custom roles.** Clerk gives each
membership one role. Internal-org `org:admin` already carries `org:mcp_admin`
(`packages/platform/src/organizations/roles.ts:12-20`). Reusing Clerk roles
would either make every org admin a refund-capable fleet owner or remove their
admin role. A grant table keeps the two separate and audits every change. See
open question Q1.

**Bootstrap.** `POST /internal/fleet-admin/grants` uses the existing operator
bearer pattern (`packages/platform/src/free-tier/invites.ts:149-160`) to create
the first `owner` grant. It can create only `owner` grants, only while no
active owner exists, and it is audited with actor `operator`.

## 4. Screens

All screens are in the `fleet-admin` app. Every screen has loading, empty and
error states that follow `specs/ux-guide.md`. Lists are paginated, and there is
no unbounded scroll.

1. **Overview**
   - Metal: one card per host showing status (`active`, `draining`, `down`),
     memory capacity against admission ceiling against used, thin-pool data and
     metadata %, CPU % and load, running and suspended VM counts, and a 24 h
     sparkline. The data comes from `metal_hosts` and the latest
     `fleet_host_samples`.
   - Free tier: admitted owners against `maxRuntimes`, running count and
     pending invites. This reuses `readFreeTierCapacity`
     (`packages/platform/src/free-tier/invites.ts:105-127`).
   - Hetzner: VPS counts by fleet state, `server_type` and `location`.
   - Fleet state totals: running, sleeping, billing-suspended, transitioning,
     provisioning, failed and stopped, split by substrate.
   - Alerts strip: hosts that are `down` or stale (no sample for 3 minutes),
     VMs with `wake_failures > 3`, VMs stuck in a transition for more than
     15 minutes, and failed provisions in the last 24 h.
2. **VM list.** Filters: substrate (`metal` or `vps`), fleet state, host, plan,
   and provisioning class (`customer` by default). Search accepts a handle
   prefix, an exact machine id, an exact Clerk id, or an email (one Clerk
   lookup). Columns: handle, owner email (masked by role), plan, substrate and
   host or server type, fleet state, `last_activity_at`, `awake_since`,
   `next_wake_at`, memory (metal), and AI spend this month.
3. **VM detail.** A core record from the platform database, plus independent
   panels that load in parallel:
   - Live: current hostd VM state, or Hetzner server status.
   - Metrics: 24 h series.
   - Clerk: name, email, created, last sign-in, banned or locked.
   - Stripe: customer, subscription rows, last 10 charges with refundable
     amount.
   - PostHog: last seen, 7-day event and session counts, last 20 events, and a
     deep link.
   - Usage: funded AI month spend and reservations, and today's free daily
     spend.
   - Actions history: this machine's audit events.

   A panel that fails shows "unavailable" without blocking the others.
4. **Hosts.** Host detail with its VM list and 14-day series.
5. **Audit.** All actions with filters for actor, action, target and status.
   Owners see every actor; other roles see their own actions.
6. **Team.** Owners only: current grants, plus grant and revoke.
7. **Action dialog.** Shared by every action. A typed reason code and a free
   text reason (1 to 500 characters) are required. The dialog shows the server
   summary from prepare (for example, "Refund $19.00 of charge
   `ch_…3f2` (paid 2026-11-02) to owner h***@x.com"). Destroy and ban also
   require typing the handle. Money, destroy, ban and grant actions show the
   step-up prompt when it is required (§8.4).

**Fleet state** is derived once, in the SQL helper `fleetStateSql` and its pure
twin `deriveFleetState`, which share tests:

| Fleet state | Rule |
|---|---|
| `running` | `status = 'running'` |
| `sleeping` | `substrate = 'metal'`, `status = 'suspended'`, and the owner's stored entitlement is `source = 'free'` with no active override (the same predicate as the sleeper, `packages/platform/src/substrates/metal-sleeper.ts:120-140`) |
| `billing_suspended` | Any other `status = 'suspended'`; billing suspends set `suspended` on both substrates (`packages/platform/src/substrates/metal-billing-runtime.ts:6-40`, `packages/platform/src/database/user-machine-lifecycle.ts:77-92`) |
| `transitioning` | `suspending`, `resuming`, `resizing` or `recovering` |
| `provisioning`, `failed`, `stopped` | Status as stored |

Rows with `deleted_at` set are excluded unless the filter is `deleted`.

## 5. API contract

Base path: `/api/admin/fleet`. JSON only. `Cache-Control: no-store`. Shared Zod
4 schemas live in `packages/contracts/src/fleet-admin.ts` and are used by the
platform routes, the app and the Electron gateway policy. Every response is
validated before it is returned.

### 5.1 Read routes

| Route | Permission | Notes |
|---|---|---|
| `GET /session` | Authenticated | Returns `{ actorId, role, permissions[], features: { panel, money } }`. Returns 403 `not_staff` (no detail) for non-staff. The app uses this response for launcher gating. |
| `GET /overview` | `fleet:read` | Aggregates from the database only, so it costs a fixed number of indexed queries. |
| `GET /hosts` / `GET /hosts/:hostId?range=1h\|24h\|14d` | `fleet:read` | Samples from the database. Ranges above 24 h are downsampled to at most 500 points in SQL. |
| `GET /vms?substrate&state&hostId&plan&class&q&cursor&limit` | `fleet:read` | Keyset cursor on `(provisioned_at DESC, machine_id)`. `limit` is 1 to 100, default 50. `q` is at most 254 characters. |
| `GET /vms/:machineId` | `fleet:read` | Core record only. |
| `GET /vms/:machineId/panels/:panel` | `live`, `metrics`, `usage`: `fleet:read`. `clerk`, `posthog`: `fleet:pii`. `stripe`: `fleet:billing` | One external call per panel, with a 10 s timeout. |
| `GET /actions?actor&action&machineId&status&cursor&limit` | `fleet:read` (own actions); `fleet:audit_all` (owner) | Keyset pagination, `limit` at most 100. |
| `GET /actions/:actionId` | As above | |
| `GET /grants` | `fleet:grants` | |

### 5.2 Action routes

| Route | Permission | Notes |
|---|---|---|
| `POST /actions/prepare` | Per action (table below) | Body: `{ action }`. Returns `{ actionId, summary, expiresAt, requiresStepUp, confirmText? }`. |
| `POST /actions/:actionId/execute` | Same actor as prepare | Body: `{ idempotencyKey: uuid, confirmText? }`. Returns 202 `{ actionId, status }`. |

`action` is a Zod discriminated union keyed by `type`, with one strict schema per type:

| `type` | Payload | Permission | Implementation |
|---|---|---|---|
| `vm.wake` | `{ machineId }` | operator | Substrate wake path (`substrate-wake.ts`), for a `sleeping` metal VM. |
| `vm.sleep` | `{ machineId }` | operator | Fenced hostd suspend, using the same compare-and-set as the sleeper on `(status, generation)` (`packages/platform/src/substrates/metal-sleeper.ts:31`). Free metal VMs only. |
| `vm.stop` | `{ machineId }` | operator | VPS: graceful Hetzner shutdown. Metal: `powerOff`. Refused while provisioning or deleted. |
| `vm.start` | `{ machineId }` | operator | VPS power-on, or metal `ensureRunning`. Refused with 409 `billing_suspended` when the fleet state is `billing_suspended`; the fix there is billing, not lifecycle. |
| `vm.resize` | `{ machineId, serverType }` | operator | Delegates to the existing `service.resize` (`packages/platform/src/customer-vps-routes.ts:328-346`) and keeps its disk rules. |
| `vm.destroy` | `{ machineId }` | owner, step-up, typed handle | Delegates to `service.delete`, which soft-deletes and enqueues the metal teardown (`packages/platform/src/customer-vps.ts:531-545`). |
| `billing.add_month` | `{ clerkUserId, mode: 'stripe_credit' \| 'comp_override' }` | billing, step-up | See §7.2. |
| `billing.refund` | `{ clerkUserId, chargeId, amountMinor, stripeReason }` | billing, step-up | See §7.2. |
| `user.ban` / `user.unban` | `{ clerkUserId }` | owner, step-up, typed handle | Clerk `POST /v1/users/{id}/ban` or `/unban`. |
| `free.invite_add` / `free.invite_remove` | `{ clerkUserId }` | operator | Reuses `addFreeTierInvite` and `removeFreeTierInvite` (`packages/platform/src/free-tier/invites.ts:50-80`). |
| `staff.grant` / `staff.revoke` | `{ clerkUserId, role }` | owner, step-up | The target must be a current internal-org member. The last active owner cannot be revoked. |

Every action also carries `reasonCode` (an enum: `customer_request`,
`support_incident`, `billing_error`, `abuse`, `capacity`, `maintenance`,
`other`) and `reason` (1 to 500 characters, with control characters stripped).

### 5.3 Operator route

| Route | Auth | Notes |
|---|---|---|
| `POST /internal/fleet-admin/grants` | Platform operator bearer | Bootstrap of the first owner only. |

### 5.4 Errors

The client receives only a stable `{ error: code }`. The codes are
`unauthorized`, `not_staff`, `forbidden`, `invalid_request`, `not_found`,
`conflict`, `billing_suspended`, `step_up_required`, `expired`, `limit`,
`rate_limited`, `unavailable` and `internal`. Provider names, Stripe, Clerk,
hostd or Hetzner messages, SQL errors and paths are never returned, and Zod
issues are never echoed. Errors are typed (`FleetAdminError`) and mapped in one
place. Misconfiguration, such as a missing Stripe client or PostHog key,
returns 503 `unavailable` and never 404 (CLAUDE.md, "Misconfiguration is not
not-found").

## 6. Data model (platform Postgres, Kysely)

New migration step `fleet-admin` at `packages/platform/src/database/migrations/fleet-admin.ts`,
appended last in `PLATFORM_MIGRATION_STEPS`
(`packages/platform/src/database/migrate.ts:33-54`). It is idempotent
(`IF NOT EXISTS`).

```sql
fleet_admin_grants (
  clerk_user_id TEXT PRIMARY KEY CHECK (clerk_user_id ~ '^user_[A-Za-z0-9]{1,128}$'),
  role TEXT NOT NULL CHECK (role IN ('viewer','operator','billing','owner')),
  granted_by TEXT NOT NULL, granted_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ, revoked_by TEXT)

fleet_admin_actions (                      -- action state machine
  action_id TEXT PRIMARY KEY,              -- server-generated
  actor_clerk_user_id TEXT NOT NULL, actor_role TEXT NOT NULL,
  idempotency_key UUID,                    -- set at execute
  type TEXT NOT NULL, target_kind TEXT NOT NULL CHECK (target_kind IN ('machine','user','grant')),
  target_id TEXT NOT NULL, target_owner_clerk_user_id TEXT,  -- NULL after redaction
  reason_code TEXT NOT NULL, reason TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  params JSONB NOT NULL CHECK (octet_length(params::text) <= 4096),
  params_hash TEXT NOT NULL,               -- binds prepare to execute
  summary JSONB NOT NULL,                  -- what the actor confirmed
  amount_minor BIGINT, currency TEXT,      -- money actions only
  status TEXT NOT NULL CHECK (status IN ('prepared','executing','succeeded','failed','refused','expired')),
  result_code TEXT, external_ref TEXT,     -- e.g. re_..., cbtxn_..., Clerk/hostd ids
  expires_at TIMESTAMPTZ NOT NULL, lease_until TIMESTAMPTZ, attempts INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL, completed_at TIMESTAMPTZ)
  UNIQUE (actor_clerk_user_id, idempotency_key)
  INDEX (target_id, created_at DESC), (actor_clerk_user_id, created_at DESC),
        (status, lease_until) WHERE status = 'executing',
        (created_at) WHERE type IN ('billing.refund','billing.add_month')

fleet_admin_action_events (                -- append-only audit
  event_id BIGSERIAL PRIMARY KEY, action_id TEXT NOT NULL REFERENCES fleet_admin_actions,
  actor_clerk_user_id TEXT NOT NULL, type TEXT NOT NULL, target_id TEXT NOT NULL,
  target_owner_clerk_user_id TEXT,
  status TEXT NOT NULL, result_code TEXT, external_ref TEXT, at TIMESTAMPTZ NOT NULL)
  -- BEFORE UPDATE/DELETE trigger raises, except an UPDATE that only sets
  -- target_owner_clerk_user_id to NULL (account-deletion redaction).

fleet_admin_detail_views (                 -- PII access log, 90-day retention
  actor_clerk_user_id TEXT, machine_id TEXT, panel TEXT, at TIMESTAMPTZ) INDEX (at)

fleet_host_samples (
  metal_host_id TEXT REFERENCES metal_hosts(id), sampled_at TIMESTAMPTZ,
  cpu_percent REAL, load1 REAL, mem_total_mib INT, mem_available_mib INT,
  pool_free_bytes BIGINT, thin_data_percent REAL, thin_meta_percent REAL,
  running_vms INT, suspended_vms INT, PRIMARY KEY (metal_host_id, sampled_at))
  INDEX (sampled_at)

fleet_vm_samples (
  machine_id TEXT, metal_host_id TEXT, sampled_at TIMESTAMPTZ, state TEXT,
  actual_mib INT, available_mib INT, psi_some10 REAL, cpu_percent REAL,
  PRIMARY KEY (machine_id, sampled_at)) INDEX (sampled_at)
```

**Why these choices**

- `fleet_admin_actions` is the state machine. Every transition is a
  compare-and-set (`UPDATE … WHERE status = :from … RETURNING`). The matching
  event row is inserted in the same transaction, so the log and the state
  cannot diverge.
- The audit log is the events table. The trigger makes it append-only at the
  database level.
- **Account deletion** (`packages/platform/src/account-deletion/cleanup-data.ts:195-205`)
  gains one step: set `target_owner_clerk_user_id = NULL` on both tables for
  the deleted owner. Rows are kept, because they record staff actions and
  money movements. Grants for a deleted staff user are revoked.
- **No metrics table for Hetzner.** Hetzner keeps per-server metrics; we read
  them on demand.

## 7. Integrations

All of these run on the platform. Each has one adapter module under
`packages/platform/src/fleet-admin/adapters/`, injected at startup, with a
bounded timeout, `redirect: 'error'`, a response-size cap, and a Zod-parsed
response.

### 7.1 Metal: hostd

hostd today exposes:

- `GET /v1/vms`: per-VM `state`, `bootMiB`, `maxMiB`, `diskGiB` and
  `snapshot` (`packages/hostd/src/api.ts:101-118`, `packages/hostd/src/api.ts:179`).
- `GET /v1/capacity`: `memoryAvailableMiB`, `poolFreeBytes`, `thinPool`, and
  running and suspended counts (`packages/hostd/src/api.ts:265-282`).

It does not expose CPU or per-VM memory use. The memory controller already
samples every running VM every 5 s: guest PSI, available memory and CH actual
size (`packages/hostd/src/memory-controller.ts:8-18`,
`packages/hostd/src/memory-controller.ts:100`). It keeps nothing.

**Add `GET /v1/metrics`** (same bearer, read-only, 2 s probe bound like
capacity):

- `host`: `cpuPercent` (delta of `/proc/stat` between controller ticks),
  `load1`, `memTotalMiB`, `memAvailableMiB`, `poolFreeBytes` and `thinPool`.
- `vms[]` (at most 512): `id`, `machineId`, `state`, `actualMiB`,
  `availableMiB`, `psiSome10`, `cpuPercent` and `sampledAt`.

The controller keeps each VM's last sample in a `Map` bounded by the VM store,
and drops the entry on destroy or suspend. VM CPU comes from the Cloud
Hypervisor process's `/proc/<pid>/stat`, or from the VM's cgroup `cpu.stat`.
PR 2 confirms which one hostd's process model exposes. The platform client
gains `metrics(signal)`, next to `capacity` in
`packages/platform/src/substrates/hostd-client.ts:240-242`, with a 10 s timeout
and a 64 KiB response limit (`packages/platform/src/substrates/hostd-client.ts:38-48`).

**Decision: sampled table, not live fan-out.** The overview and lists read only
from Postgres. Live hostd is called only for one VM's `live` panel, with
`getVm` and a 10 s timeout.

The sampler `fleet-metrics-sampler` runs on the platform worker role
(`packages/platform/src/platform-worker-mode.ts:4-30`), next to the metal
sleeper (`packages/platform/src/substrates/metal-runtime.ts:217`):

- It runs every 60 s while holding `pg_try_advisory_lock`, so only one
  instance samples.
- It calls each `active` or `draining` host from `listActive`
  (`packages/platform/src/substrates/metal-hosts-repository.ts:158`), with a
  concurrency of 4 and a 30 s pass budget.
- It writes host rows every tick and VM rows every 5th tick.
- A host that fails is recorded as missing. The UI marks a host stale after
  3 minutes without a sample.

Retention: a sweeper deletes `fleet_host_samples` older than 14 days and
`fleet_vm_samples` older than 7 days, in batches of 5,000 rows every
10 minutes. At about 1,000 VMs that is about 2 M VM rows at steady state, and
each query uses the `(id, sampled_at)` primary key.

### 7.2 Stripe (billing role)

Reuse the platform Stripe SDK client, which has a 10 s timeout
(`packages/platform/src/stripe-billing.ts:14`,
`packages/platform/src/stripe-billing.ts:50-57`). The owner's customer is
`billing_customers.stripe_customer_id`
(`packages/platform/src/database/migrations/billing.ts:6-13`). Subscriptions
come from `billing_subscriptions` (same file, lines 15-54).

- **Stripe panel:** `charges.list({ customer, limit: 10 })`, showing amount,
  amount refunded, status, created and invoice id.
- **Refund**
  - Prepare retrieves the charge and refuses unless all of these hold:
    `charge.customer` equals the owner's mapped customer, the charge
    succeeded, it is not disputed, and `amountMinor` is at most
    `amount - amount_refunded`.
  - Caps: at most `FLEET_REFUND_MAX_MINOR` per action (default 50,000, or
    $500). The actor's succeeded plus executing refunds in a rolling 24 h must
    stay at or under `FLEET_REFUND_DAILY_MAX_MINOR` (default 100,000). Execute
    re-checks the cap inside a transaction that holds an advisory lock on the
    actor.
  - Call: `refunds.create({ charge, amount, reason, metadata: { matrix_admin_action_id } }, { idempotencyKey: 'matrix-fleet-refund:' + actionId })`.
    This follows the existing compensation pattern
    (`packages/platform/src/billing/free-owner-stripe-compensation.ts:33-50`).
  - `charge_already_refunded` maps to `conflict`.
- **Add a month (`stripe_credit`)**, for an owner with an active, trialing or
  past-due subscription: create a customer balance transaction of
  `-(price_unit_amount_minor × price_quantity)` in `price_currency`, using that
  subscription's stored price (`packages/platform/src/database/migrations/billing.ts:22-27`).
  Idempotency key: `matrix-fleet-credit:<actionId>`. Stripe applies the credit
  to the next invoice, so the subscription status and the trial logic do not
  change. Limit: one credit per subscription per 30 days, unless the actor is
  an owner.
- **Add a month (`comp_override`)**, for an owner with no live subscription:
  `upsertBillingOverride` (`packages/platform/src/database/billing-entitlements.ts:95-117`)
  grants the owner's last paid plan, with
  `expires_at = max(now, current override expiry) + 30 days` and
  `created_by = actor`. This is a database-only action, so the override,
  action transition and audit event commit in one transaction. It is refused
  for a free metal owner (open question Q2).
- **Rejected options.** Pushing `trial_end` would mark the subscription
  `trialing` and collide with trial retention and first-payment logic. Billing
  cycle anchors cannot move forward on update. A 100 % coupon is harder to
  bound and reverse than a ledger credit.

### 7.3 Clerk (operator role and above)

Use the existing user lookup pattern: `GET https://api.clerk.com/v1/users/{id}`
with the secret key, `AbortSignal.timeout`, `redirect: 'error'`, and
schema-parsed output (`packages/platform/src/provisioning-identity.ts:62-98`).

- Email search: `GET /v1/users?email_address=…&limit=5`.
- Ban and unban: `POST /v1/users/{id}/ban` and `/unban`.
- The Clerk secret is already on the platform; nothing new ships.

### 7.4 PostHog (operator role and above)

Use the server-side query API:
`POST {POSTHOG_API_HOST}/api/projects/127225/query/` with one fixed HogQL
query. The only parameter is the Clerk id, as `distinct_id`, the same identity
server flags use (`packages/platform/src/feature-flags/server-flags.ts:34-41`).

- Returns: last seen, 7-day event count, 7-day session count, and the last 20
  `(event, timestamp)` pairs.
- Timeout 10 s.
- Key: a new secret `POSTHOG_FLEET_QUERY_KEY`, a personal key restricted to
  `query:read` on project 127225 (open question Q8). This is separate from the
  `dashboard:write` key used by `scripts/observability/setup-posthog-alerts.mjs`.
- No customer data is sent to PostHog; we send only the Clerk id we already
  send.

### 7.5 Hetzner (VPS)

The client has server CRUD, power, resize and label listing, with
`HETZNER_TIMEOUT_MS` on every call
(`packages/platform/src/customer-vps-hetzner.ts:248-264`,
`packages/platform/src/customer-vps-hetzner.ts:326-400`). It has no metrics
call.

- Add `getServerMetrics(serverId, { type: 'cpu,network', start, end })`,
  using Hetzner `GET /servers/{id}/metrics`. It is called only from the VM
  `metrics` panel.
- Start and stop use `powerOnServer` and `shutdownServer`.

### 7.6 Funded AI usage (database only)

- `ai_funded_runtime_balances.month_spent_microusd`
  (`packages/platform/src/database/migrations/ai-funded.ts:112-125`).
- Today's free spend: the reservation sum that `readDailyFundedSpend` uses
  (`packages/platform/src/free-tier/funded-policy.ts:219`).

## 8. Security architecture

### 8.1 How the app reaches the API (what exists, what is missing)

A Matrix app runs in a sandboxed `srcdoc` iframe with origin `null`. It reaches
anything only through the parent shell's bridge. `gatewayFetch` posts
`os:bridge-fetch` to the parent (`shell/src/lib/os-bridge.ts:299-330`,
`shell/src/lib/os-bridge.ts:596-598`). The parent checks
`isAllowedBridgeFetchUrl(appName, url, method)` and then fetches with the
viewer's credentials (`shell/src/components/AppViewer.tsx:85-103`,
`shell/src/components/app-viewer-bridge-policy.ts:13-47`).

Two precedents already give one app identity an exact-path capability:

- `resource-manager` can read `/api/system/activity`
  (`shell/src/components/app-viewer-bridge-policy.ts:44-45`).
- App Gallery identities can reach `/api/integrations`, which is resolved
  against the platform origin, not the VPS
  (`shell/src/components/app-viewer-bridge-request.ts:4-9`,
  `packages/contracts/src/app-gallery-bridge-policy.ts:4-26`).

On the platform side, the app-domain session middleware decides which paths
the platform serves itself and which it proxies to the owner's VPS. For
example, `/api/auth/computers` and the integration paths are served by the
platform (`packages/platform/src/session-routing-middleware.ts:494-527`,
`packages/platform/src/session-routing-middleware.ts:923-927`).
`/api/auth/computers` resolves a principal-only identity from either a Clerk
browser session or a device sync JWT (`packages/platform/src/computer-routes.ts:140-160`,
`packages/platform/src/session-routing-identity.ts:270-300`,
`packages/platform/src/session-routing-identity.ts:398-417`).

`proxyFetch` is not usable here: it allows GET requests only, to a fixed
external host list (`packages/gateway/src/server/bridge-routes.ts:182-226`).
The `integrations` and `service` bridges run Pipedream actions and are also
unsuitable.

**Missing pieces, all added by this spec:**

1. **Session middleware passthrough.** On the app domain, `/api/admin/fleet/*`
   goes to `next()` before VPS proxying, as `/api/auth/computers` does. The
   route group resolves identity itself with `clerkPrincipalOnly: true` and
   `allowUnroutedClerkIdentity: true`, so staff without a computer can still
   be identified.
2. **Web bridge capability.** A `fleet-admin` identity rule in
   `app-viewer-bridge-policy.ts`:
   - Exact path patterns from the contracts package, with GET for the read
     routes and POST for prepare and execute.
   - `resolveBridgeFetchUrl` sends these paths to the platform origin.
   - The JSON body limit is 4 KiB.
   - Only the first-party identity `fleet-admin` at `apps/fleet-admin`
     qualifies. Copies at other paths get nothing, like the gallery rule.
3. **Electron bridge capability.** The native app gateway accepts only empty
   JSON bodies and fixed paths today (`desktop/src/shared/native-app-gateway.ts:40-62`).
   Add `isNativeFleetAdminIdentity` and an `/api/admin/fleet` request schema
   that allows bodies up to 4 KiB, validated against the contracts schemas.
   Requests go to the platform with the desktop's device credential
   (`clerk-device` provenance).
4. **Launcher audience.** `matrix.json` gains `"audience": "matrix-staff"`.
   The launcher hides an app with this audience unless `GET /session`
   returned 200. The result is cached for 5 minutes and a 403 is cached too.
   Hiding is cosmetic only; the platform enforces access.

### 8.2 Auth matrix

| Caller | Credential | Reads | `operator` actions | Step-up actions |
|---|---|---|---|---|
| Web Desktop or Web Canvas (fleet-admin app) | Clerk browser session (cookie), human-verified | Yes (by role) | Yes | Yes, with a fresh Clerk reverification (§8.4) |
| Electron Desktop (fleet-admin app) | Device sync JWT, `clerk-device` | Yes (by role) | Yes | No in v1: returns `step_up_required`, and the UI offers "Continue in browser" (recorded platform limitation) |
| Any other app or bridge path | n/a | Blocked by the bridge policy, and by role at the platform | No | No |
| Machine bearer, runtime token or `PLATFORM_SECRET` | Not accepted on `/api/admin/fleet/*` | No | No | No |
| Operator script | `PLATFORM_SECRET` bearer | `/internal/fleet-admin/grants` bootstrap only | No | No |
| Non-staff signed-in user | Clerk session | 403 `not_staff` | No | No |

### 8.3 Other rules

**CSRF and origin.** A cookie-authenticated POST must carry
`Origin` equal to the app origin, `Content-Type: application/json`, and
`X-Matrix-Admin: 1`. The bridge sets the header. Device-JWT requests carry no
cookie.

**Input validation.** Every path param, query and body is parsed with Zod at
the route boundary:

- `machineId`: `^[A-Za-z0-9_-]{1,128}$`
- `hostId`: the existing host id schema
  (`packages/platform/src/substrates/metal-hosts-repository.ts:50`)
- `clerkUserId`: `^user_[A-Za-z0-9]{1,128}$`
- `chargeId`: `^ch_[A-Za-z0-9]{1,255}$`
- Cursors are base64url JSON that is parsed and bounded.

Mutations use `bodyLimit({ maxSize: 4096 })`.

**Prepare and execute binding.** Execute requires the same actor, a status of
`prepared`, an unexpired action (5 minutes), and a role that still allows the
action. Prepare stores the server's view (`summary`, `params_hash`), and
execute acts only on that stored view. A body cannot change the target or
amount after confirmation.

**Rate limits.** Per actor: 120 reads per minute and 20 action prepares per
10 minutes. The token buckets live in an LRU `Map` capped at 1,000 actors
with a 15-minute TTL.

**Credentials.** These stay in platform env or Secret Manager and are never
returned, logged, sent to a runtime, or placed in the app:

- Stripe secret
- Clerk secret
- `METAL_HOSTD_API_TOKEN` (`packages/platform/src/substrates/metal-config.ts:35-42`)
- Hetzner token
- `POSTHOG_FLEET_QUERY_KEY`

**PII minimization.**

- Masked email for viewers.
- Every `clerk`, `stripe` or `posthog` panel read is logged to
  `fleet_admin_detail_views`.
- No raw Stripe objects are returned, only projected fields.
- The PostHog event list carries names and times, not properties.

### 8.4 Step-up

Money, destroy, ban and grant actions require a Clerk session whose factor
verification age (the `fva` claim) is at most 10 minutes. Otherwise the route
returns `step_up_required`, and the shell opens Clerk reverification, then
retries execute with the same `actionId` and `idempotencyKey`.

Why this matters: the panel runs on the app origin, and the staff member's own
VPS serves that origin's shell. A compromised staff computer could otherwise
use the staff cookie for money actions.

PR 1 spikes `fva` availability on our Clerk token verification
(`packages/platform/src/clerk-auth.ts:7-16` exposes no `fva` today). See Q3.

## 9. Integration wiring

**Contracts.** `packages/contracts/src/fleet-admin.ts` holds the route
schemas, the action union, the panel schemas, `fleetPermissions`,
`deriveFleetState` and the bridge path policy. The platform, the shell, the
Electron desktop and the app all import it.

**Startup** (`packages/platform/src/platform-startup.ts`, next to
`createServerFeatureFlags` at line 448):

1. Create `createFleetAdminStore(db)`.
2. Create the adapters:
   - `createFleetStripeAdapter(stripe)` is undefined when Stripe is
     unconfigured.
   - `createFleetClerkAdapter(env)`
   - `createFleetPostHogAdapter(env)` is undefined without its key.
   - `createFleetHetznerAdapter(hetznerClient)`
   - `createFleetHostdAdapter(hostdClientFactory, metalHostsRepo)`
3. Create `createFleetAdminAuth({ resolveIdentity, organizations: collaboration.organizations, internalOrganizationId, store, flags })`.
4. Create `createFleetAdminRoutes({...})` and mount it at `/api/admin/fleet`.
5. Call `registerFleetAdminOperatorRoutes(app, { db, platformSecret })` next
   to `registerFreeTierOperatorRoutes` (`packages/platform/src/main.ts:704`).

**Workers** (worker role only):

- `startFleetMetricsSampler`
- `startFleetSampleSweeper`
- `startFleetActionReconciler`

Each returns a `stop()`, which is added to the shutdown path. The sweeper also
deletes `fleet_admin_detail_views` older than 90 days and expires `prepared`
actions.

**Dependencies.** Each adapter is resolved at registration. A missing adapter
makes its panel or action return 503 `unavailable`. It is never looked up at
call time and never `undefined` in a handler.

**hostd.** `GET /v1/metrics` plus the controller's bounded last-sample map,
and the client method `metrics()`.

**Shell and Electron.** The bridge policy and launcher audience from §8.1.
The app itself is `home/apps/fleet-admin`: Vite, `listingTrust: first_party`,
and a shipped icon in `home/system/icons/`, per the default-app rules in
CLAUDE.md.

## 10. Failure modes

| Failure | Behavior |
|---|---|
| hostd unreachable or slow | The sampler records a miss and continues. Overview marks the host stale after 3 minutes. Live panel returns `unavailable`. Lifecycle actions fail with `unavailable` and leave state unchanged, because the CAS was not taken or was rolled back by the substrate path. |
| Stripe, Clerk, PostHog or Hetzner timeout | Each call has a 10 s bound. Only that panel shows unavailable. Prepare that cannot verify a charge returns `unavailable`. |
| Crash after Stripe succeeded but before `succeeded` was written | The reconciler takes `executing` rows whose `lease_until` has passed, under a lease (`FOR UPDATE SKIP LOCKED`). It re-issues the same idempotent Stripe call (keys hold for 24 h), or lists refunds by `metadata.matrix_admin_action_id` after 24 h, then writes the final state and event. It never issues a second refund. |
| Crash mid-lifecycle action | The reconciler reads the machine's current status and generation. A target state that was reached is recorded as `succeeded`. A state that cannot be decided is recorded as `failed` with `outcome_unknown` for a human to review. |
| Concurrent actions on one machine | Execute takes a per-machine advisory lock for the database claim. The existing CAS on `(status, generation)` refuses stale moves with `conflict`. |
| Double click or retry | Execute is idempotent on `(actor, idempotencyKey)` and returns the existing action. |
| Role revoked or membership lost between prepare and execute | Execute re-authorizes and returns 403. The action becomes `refused`, with an event. |
| Flag off mid-session | `/session` reports `features.panel = false`. Every route returns 403 `not_staff`, which deliberately does not reveal the feature. Executing actions still reconcile. |
| Sampler on two worker instances | The advisory lock means only one samples. |
| Shutdown | Workers stop their timers and abort in-flight hostd calls through a shared `AbortController`. Routes drain with the app. No subscriber registries exist; polling only. |

## 11. Resource management

- Reads cost a fixed number of indexed queries. No route fans out to every
  VM. The largest per-request external fan-out is one call per panel request.
- In-memory state:
  - Per-actor rate buckets: at most 1,000.
  - Panel cache: LRU with at most 500 entries and a 60 s TTL, keyed by
    `(panel, machineId)`. Stripe and Clerk panels are cached per role-visible
    projection only.
  - hostd last-sample map: bounded by its VM store, at most 512.
  - Launcher session probe: one entry.
- Table growth:
  - Samples are bounded by retention (§7.1).
  - Detail-view log is kept 90 days.
  - Actions and events are unbounded but small: one row per human action.
  - `params` is capped at 4 KiB.
- Response caps: lists at most 100 rows, series at most 500 points, panels at
  most 64 KiB.
- The app polls the overview every 30 s and the VM detail live panel every
  10 s, only while visible. It uses no WebSocket.

## 12. Rollout

- PostHog flags in `PLATFORM_FEATURE_FLAGS`
  (`packages/platform/src/feature-flags/server-flags.ts:21-30`), evaluated per
  actor Clerk id, with `whenUnknown: false` and `whenUnconfigured: false`:
  - `fleet-admin-panel` gates all `/api/admin/fleet/*`.
  - `fleet-admin-money-actions` additionally gates `billing.*`.
  - Env holds only secrets and caps (`FLEET_REFUND_*`, `POSTHOG_FLEET_QUERY_KEY`).
- Order of rollout:
  1. Ship read-only with the panel flag on for Hamed only.
  2. Add operator actions.
  3. Turn on money actions for Hamed, then for billing staff.
- This needs a platform deploy, because the routes are platform-served, and a
  host bundle, because the app and the shell bridge ship in the bundle. hostd
  `/v1/metrics` ships with the next metal host update. The sampler tolerates
  404 from older hostd by recording capacity-only samples.

## 13. Acceptance checks

1. A non-staff signed-in user calling any `/api/admin/fleet/*` route gets 403
   `not_staff`. The app is not in their launcher.
2. A staff viewer sees the overview with every active metal host. Host
   capacity numbers match `GET /v1/capacity` within one sample interval.
   Running and sleeping counts match a direct `user_machines` count.
3. The VM list filtered to `sleeping` returns only free metal VMs in
   `suspended`. A billing-suspended paid VM appears under `billing_suspended`.
4. VM detail shows the Clerk, Stripe, PostHog and usage panels for an operator
   or billing role. With Stripe forced to time out, only the Stripe panel
   shows unavailable.
5. An operator wakes a sleeping metal VM. It reaches `running` and the audit
   log shows `prepared`, then `executing`, then `succeeded`, with actor, reason
   and target.
6. Billing refunds part of a charge owned by the user, and Stripe shows one
   refund carrying `matrix_admin_action_id`.
   - Repeating execute with the same key creates no second refund.
   - A charge from another customer is refused at prepare.
   - An amount over the cap returns `limit`.
7. Billing adds a month to an active subscriber. Stripe shows one negative
   balance transaction equal to the period price, and the subscription status
   is unchanged.
8. An owner grants `viewer` to an internal-org member. The member opens the
   app on their own Matrix, sees masked emails, has no Stripe panel and no
   action buttons, and gets 403 from the action routes.
9. Removing the member from the internal org revokes their access within 60 s
   with no grant change.
10. A fault injection that kills the platform between the Stripe call and the
    final write results in exactly one Stripe refund and a `succeeded` action
    after the reconciler runs.
11. The same journeys pass on Web Desktop, Web Canvas and Electron Desktop.
    On Electron, step-up actions show "Continue in browser".

## 14. Surface matrix

| Surface | UI | Behavior | State/recovery | Automated tests | Real evidence |
| --- | --- | --- | --- | --- | --- |
| Web Canvas | pass | pass | pass | pass | pass |
| Web Desktop | pass | pass | pass | pass | pass |
| Electron Desktop | pass | pass (step-up actions hand off to browser) | pass | pass | pass |
| Web Mobile | N/A | N/A | N/A | N/A | N/A |
| Native Mobile | N/A | N/A | N/A | N/A | N/A |

**Mobile N/A rationale:** this is an internal staff operations tool whose
destructive and money actions need a wide confirmation surface, and it has no
customer-facing capability. The `matrix-staff` audience hides it from mobile
launchers in v1. The API stays surface-agnostic, so a later mobile client needs
no platform change. Reviewer approval is requested in the PR.

## 15. Suggested PR stack (GitHub native stack, shared ticket ENG-623)

| # | Layer | Ships | Tests | Est. lines |
|---|---|---|---|---|
| 1 | `feat(platform): fleet admin foundation` | Contracts module, `fleet-admin` migration with the append-only trigger, grants store, staff auth (identity, internal-org membership, grant, flag), `GET /session`, session-middleware passthrough, operator bootstrap route, account-deletion redaction, `fva` spike notes | Auth matrix per caller kind, membership staleness, trigger refuses update/delete, redaction allowed, bootstrap only while no owner, flag off returns 403 | ~1,800 |
| 2 | `feat(hostd): expose host and VM metrics` + sampler | hostd `GET /v1/metrics` with the bounded last-sample map, client `metrics()`, `fleet-metrics-sampler` with advisory lock, retention sweeper | hostd route auth, validation and bounds; sampler single-runner and miss recording against a fake hostd; sweeper batch delete | ~1,400 |
| 3 | `feat(platform): fleet admin read API` | `fleetStateSql` and `deriveFleetState`, overview, hosts, VM list with keyset and filters, VM detail, panel adapters (Clerk, Stripe read, PostHog, Hetzner metrics, hostd live) with timeouts and LRU, detail-view log | Fleet state parity between SQL and TS; pagination bounds; role-based field masking; per-panel timeout isolation; generic errors | ~2,500 |
| 4 | `feat(platform): fleet admin actions` | Prepare and execute, the action union, lifecycle actions through existing substrate and VPS services, refund, add month, ban, invites, grants, caps, rate limits, reconciler | CAS and idempotency; refund ownership and caps; Stripe idempotency replay after crash; lifecycle conflict; step-up gating; audit event per transition | ~2,800 |
| 5 | `feat(apps): fleet admin app and bridge capability` | `home/apps/fleet-admin` (overview, list, detail, hosts, audit, team, action dialog), web bridge policy, Electron gateway policy, launcher `audience`, icon | Bridge policy exact-path tests (web and Electron) including denial for copies at other paths; app store and derivation tests; react-doctor; live evidence on three surfaces | ~2,600 |
| 6 | `docs: fleet admin runbook and rollout` | `docs/dev/fleet-admin.md` (roles, bootstrap, flags, caps, reconciler), CLAUDE.md pointer | Docs checks | ~300 |

Layers 2 and 3 depend only on 1. Layer 5 can be built against a mocked API but
merges after 4.

## 16. Risks

- **The shell origin is staff-VPS-served.** Step-up (§8.4) and caps bound the
  damage. Reads remain exposed to a compromised staff computer, which is why
  viewers see masked emails and every PII read is logged.
- **Clerk `fva` may not be available** with our token verification. The
  fallback is a platform re-auth page on the platform-owned auth shell that
  sets a 10-minute step-up claim.
- **PostHog distinct id.** PR 3 confirms that it equals the Clerk id for
  shell events.

## 17. Open questions (Hamed)

1. **Q1. Where do fleet roles live?** Recommended: a platform
   `fleet_admin_grants` table gated by internal-org membership. The
   alternative is Clerk custom roles, which conflict with `org:admin`.
2. **Q2. What does "add a month" mean?** Recommended: a Stripe balance credit
   of one period's price for live subscribers, and a 30-day comp override of
   their last paid plan for lapsed paid owners. It is not offered to free
   metal owners: a paid override would stop their sleeping and needs the 2726
   or 2727 upgrade path.
3. **Q3. Is step-up required for money, destroy, ban and grant actions?**
   Recommended: yes, with Clerk reverification at most 10 minutes old. In v1,
   Electron hands these actions off to the browser.
4. **Q4. How is the app distributed?** Recommended: a first-party
   `home/apps/fleet-admin` that ships to every Matrix and is hidden unless the
   viewer is staff. Alternative: an app Hamed owns and shares through 2689.
   That alternative is rejected for v1 because 2689 has no roles, its guests
   get full use, and the panel would be down whenever Hamed's computer is.
5. **Q5. What are the refund caps?** Recommended: $500 per action and $1,000
   per actor per 24 h, set in env.
6. **Q6. Is destroy soft only?** Recommended: yes. It uses the existing soft
   delete and teardown, with no hard purge from the panel.
7. **Q7. Are ban and unban in v1?** Recommended: yes, owner only, with
   step-up.
8. **Q8. Which PostHog key?** Recommended: a new personal key restricted to
   `query:read` on project 127225, stored in Secret Manager as
   `POSTHOG_FLEET_QUERY_KEY`.
