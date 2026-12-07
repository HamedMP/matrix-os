# 2731: Fleet Admin Panel

- Ticket: [ENG-623](https://linear.app/matrix-os/issue/ENG-623) (assignee: Hamed)
- Related: [spec 2691 runtime substrates / free tier](../2691-runtime-substrates-free-tier/), ENG-520, [spec 2689 collaborative app sharing](../2689-collaborative-app-sharing/spec.md)
- Status: draft for review. Spec only; no product code. Hamed answered the
  open questions on 2026-11-30 (§17).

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
2. **Hamed's own app, shared with 2689** (decided by Hamed, 2026-11-30).
   - The source lives in its own private repo, proposed
     `FinnaAI/matrix-fleet-admin` (decided by Hamed, 2026-11-30). It never
     ships in a host bundle.
   - It is installed onto Hamed's Matrix computer, and Hamed shares it with the
     internal org using collaborative app sharing.
   - The app declares a new 2689 platform capability, `fleet_admin.v1`. An
     owner-role staff member approves each exact build digest on the platform.
   - The viewer's shell, not the app, makes each admin call. It sends the call
     to the platform with the viewer's own session and a binding to the
     viewer's launch. The app owner's authority is never used.
3. **A share opens the UI; roles gate data and actions.**
   - A 2689 share gives the viewer the app's UI and nothing more.
   - Every admin request is authorized on the viewer's identity: current
     internal-org membership (not a guest) plus a fleet grant.
   - Shares that carry `fleet_admin.v1` are listed only to viewers who hold a
     grant.
   - Every action is confirmed in a shell-rendered sheet that the app cannot
     draw over or skip.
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
admin role. A grant table keeps the two separate and audits every change.
Decided (Q1, Hamed, 2026-11-30).

**Guests are excluded.** 2689 lets internal-org guests open shared apps. The
fleet check requires membership role `org:admin` or `org:member`, and
`staff.grant` refuses guests. A guest who opens the shared panel sees
"No fleet access" and gets 403 on every route.

**A share is not a grant.** Sharing the app with the org lets members open the
UI. Only a grant lets them read or act. Revoking a grant takes effect on the
next request. Stopping the share closes the UI for everyone, but grants stay in
place for when the app is shared again.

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
6. **Team.** Owners only: current grants, plus grant and revoke. It also lists
   app builds as read-only, with a link to the platform-served approval page
   (§8.1). Approval never happens inside the app.
7. **Action form (inside the app).** Collects the action's inputs, a typed
   reason code and a free text reason (1 to 500 characters), then calls
   prepare.
8. **Confirmation sheet (rendered by the viewer's shell, not the app).** When
   the app asks to execute, the shell shows a modal above the app iframe. The
   sheet is built only from the platform's prepare `summary` (for example,
   "Refund $19.00 of charge `ch_…3f2` (paid 2026-11-02) to owner
   h***@x.com"), the actor and the reason.
   - Destroy and ban also require typing the handle in the sheet.
   - Money, destroy, ban and grant actions start Clerk step-up from the sheet
     when it is required (§8.4).
   - The shell sends execute only after a click in the sheet. The app never
     sees the idempotency key or step-up state, and cannot draw over the sheet.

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
platform routes, the app, the shared-app bridge in the shell and the Electron embed allowlist. Every response is
validated before it is returned.

### 5.1 Read routes

| Route | Permission | Notes |
|---|---|---|
| `GET /session` | Authenticated, app context | Returns `{ actorId, role, permissions[], features: { panel, money } }`. Returns 403 `not_staff` (no detail) for non-staff. The app uses this response to show only what the role allows. |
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
| `POST /actions/:actionId/execute` | Same actor as prepare | Body: `{ idempotencyKey: uuid, confirmText? }`. Returns 202 `{ actionId, status }`. Only the shell's confirmation sheet sends this request; the app's bridge cannot reach this path (§8.1). |
| `GET /app-builds` | `fleet:grants` | Lists approved and pending builds. A pending build is one whose share has been projected but not yet approved. |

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
| `staff.grant` / `staff.revoke` | `{ clerkUserId, role }` | owner, step-up | The target must be a current internal-org member and not a guest. The last active owner cannot be revoked. |
| `app.approve_build` / `app.revoke_build` | `{ ownerClerkUserId, appId, buildId }` | owner, step-up | Allows or stops one exact build digest of an app declaring `fleet_admin.v1` (§8.1). The app's owner must hold an active `owner` grant. Accepted only from the platform-served approval page (app context `platform_page`), never from the app. |

Every action also carries `reasonCode` (an enum: `customer_request`,
`support_incident`, `billing_error`, `abuse`, `capacity`, `maintenance`,
`other`) and `reason` (1 to 500 characters, with control characters stripped).

### 5.3 Operator route

| Route | Auth | Notes |
|---|---|---|
| `POST /internal/fleet-admin/grants` | Platform operator bearer | Bootstrap of the first owner only. |
| `POST /internal/fleet-admin/app-builds` | Platform operator bearer | Bootstrap approval of the first build only, while no build is approved. Without this, the panel would be needed to approve its own first build. |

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
  type TEXT NOT NULL, target_kind TEXT NOT NULL CHECK (target_kind IN ('machine','user','grant','app_build')),
  app_context JSONB NOT NULL,              -- {kind:'shared',scopeId,buildId,launchId} | {kind:'owner',appId,buildId} | {kind:'platform_page'}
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
  redacted_at TIMESTAMPTZ
  -- BEFORE UPDATE/DELETE trigger raises, except the account-deletion
  -- redaction UPDATE (see below), which may only set redacted_at and
  -- overwrite identifying columns with redacted values.

fleet_admin_app_builds (                   -- builds allowed to carry fleet_admin.v1
  owner_clerk_user_id TEXT NOT NULL, app_id TEXT NOT NULL,
  build_id TEXT NOT NULL CHECK (build_id ~ '^[a-f0-9]{64}$'),
  approved_by TEXT NOT NULL, approved_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ, revoked_by TEXT,
  PRIMARY KEY (owner_clerk_user_id, app_id, build_id))
  UNIQUE INDEX (owner_clerk_user_id, app_id) WHERE revoked_at IS NULL  -- one live build per app
  -- approving a new build revokes the previous one in the same transaction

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
  gains one redaction step, run in the deletion transaction. Customer
  identifiers can appear in six places, and every one is cleared.
  - **Unfinished actions first.** The step runs under the existing exclusive
    owner fence (`withAccountDeletionOwnerLock`,
    `packages/platform/src/account-deletion/admission.ts:74`), then locks the
    owner's `prepared` and `executing` action rows (`FOR UPDATE`). `prepared` rows become `expired`; they made no
    external call. If any row is still `executing`, the step throws
    `fleet_admin_action_pending` and the deletion transaction rolls back, like
    the existing `runtime_cleanup_pending` check. The deletion job retries
    later, after the reconciler has finished or failed the action, so a refund
    keeps its charge id and a credit its customer until recovery is done.
  - Prepare, and the execute transition from `prepared` to `executing`, run
    under the same fence. They refuse with `conflict` when its admission says
    `newWorkAllowed = false`, so no new action can start once deletion is
    scheduled.
  - On `fleet_admin_actions` and `fleet_admin_action_events` rows whose
    `target_owner_clerk_user_id` or user-kind `target_id` is the deleted owner:
    - `target_owner_clerk_user_id` becomes `NULL`;
    - `target_id` becomes `redacted:` plus an HMAC of the old id;
    - `params` and `summary` become `{"redacted":true}`;
    - `external_ref` is kept, because a Stripe refund or credit id is not a
      Clerk identity and is needed for reconciliation;
    - `amount_minor`, `currency`, `type`, `status`, the actor and the times
      are kept;
    - `redacted_at` is set.
  - The trigger allows exactly this UPDATE shape and refuses any other: the
    old row is not yet redacted, the new row has `redacted_at` set, and the
    only changed columns are those listed above.
  - `fleet_admin_detail_views` rows for the owner's machines are deleted.
  - `fleet_admin_app_builds` and `fleet_admin_grants` rows owned by a deleted
    staff user are revoked.
  - Keeping redacted rows keeps the money and staff-action trail without the
    customer's identity.
  - Action payloads hold a customer id only in `target_id`,
    `target_owner_clerk_user_id`, `params` and `summary`. A schema test pins
    that list, so a new field cannot add an unredacted copy.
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
and a 1 MiB response limit, passed as the per-call `responseLimit`
(`packages/platform/src/substrates/hostd-client.ts:159`, `:181`), as the VM
inventory call already does with 4 MiB
(`packages/platform/src/substrates/hostd-client.ts:51`, `:206`). The default
64 KiB cannot hold 512 VM samples. At most 512 VMs of about 300 bytes each is
about 150 KiB. A test builds the largest allowed response (512 VMs with
maximum-length ids) and asserts the client accepts it.

**Decision: sampled table, not live fan-out.** The overview and lists read only
from Postgres. Live hostd is called only for one VM's `live` panel, with
`getVm` and a 10 s timeout.

The sampler `fleet-metrics-sampler` runs on the platform worker role
(`packages/platform/src/platform-worker-mode.ts:4-30`), next to the metal
sleeper (`packages/platform/src/substrates/metal-runtime.ts:217`):

- It runs every 60 s while holding `pg_try_advisory_lock`, so only one
  instance samples.
- It calls each `active` or `draining` host, with a concurrency of 4 and a
  30 s pass budget. Hosts come from a new repository method,
  `listSampleable()`, which reads `status IN ('active','draining')`.
  `listActive` stays placement-only (`status = 'active'`,
  `packages/platform/src/substrates/metal-hosts-repository.ts:158-164`), so
  draining hosts keep reporting while their VMs run, without becoming
  placement targets.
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
  - The override alone does not wake a VPS that billing already suspended,
    and `vm.start` refuses `billing_suspended`. So when the owner's paid
    runtime is `billing_suspended`, the same transaction also queues a
    `resume` through `enqueueBillingRuntimeAction`
    (`packages/platform/src/billing-runtime-action-store.ts:65`), with a new
    reason `comp_override` and the owner's last subscription id. The existing
    billing runtime dispatcher then resumes the machine with its own lease,
    retries and deletion checks, so a crash after commit still resumes it.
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

### 8.1 How the shared app reaches the API (what exists, what is missing)

Decided by Hamed (2026-11-30): the panel is an app Hamed owns, shared with
2689. The design rule is that **a share opens the UI and nothing else.** Every
admin call is made by the viewer's own shell, with the viewer's own
credentials, and the platform authorizes it on the viewer's identity. Hamed's
session, machine token and app-owner status never authorize a fleet request.

#### What exists today

**Owner-local apps** run in a sandboxed `srcdoc` iframe (origin `null`). They
reach anything only through the parent shell:

- `gatewayFetch` posts `os:bridge-fetch` to the parent
  (`shell/src/lib/os-bridge.ts:299-330`, `shell/src/lib/os-bridge.ts:597`).
- The parent checks `isAllowedBridgeFetchUrl(appName, url, method)` and then
  fetches with the viewer's credentials
  (`shell/src/components/AppViewer.tsx:85-103`,
  `shell/src/components/app-viewer-bridge-policy.ts:13-47`).
- Exact-path capabilities exist only for slugs: `resource-manager`
  (`shell/src/components/app-viewer-bridge-policy.ts:44-45`) and the App
  Gallery identities (`packages/contracts/src/app-gallery-bridge-policy.ts:4-26`).

**2689 shared apps** take a different path:

- The recipient's shell renders `SharedAppViewer`
  (`shell/src/components/AppViewer.tsx:169`, `:180-222`).
- The platform launches it: `POST /api/collaboration/shared-apps/:scopeId/launch`
  checks share and membership and creates a launch session
  `{ actorId, scopeId, buildId, shareRevision, launchId }` with a 4-minute
  TTL, at most 8 per actor
  (`packages/platform/src/collaboration/routes.ts:239-284`,
  `packages/platform/src/collaboration/app-launch-sessions.ts:8-11`).
- `resolve(launchId, actorId, scopeId)` already verifies a launch belongs to
  the caller (`packages/platform/src/collaboration/app-launch-sessions.ts:222`).
- The platform serves the owner's built assets same-origin, under
  `/api/collaboration/shared-apps/:scopeId/runtime/:launchId/`, into an iframe
  sandboxed without `allow-same-origin`
  (`packages/ui/src/collaboration/SharedAppViewer.tsx:218-220`).
- The platform injects a bridge shim (`collaborativeAppBridgeBootstrap`,
  `packages/platform/src/collaboration/app-bridge-bootstrap.ts:20`,
  `packages/platform/src/collaboration/routes.ts:796`). That shim exposes only
  `matrix:shared-app:{query, mutate, retry, read-data, ready, view-only}`,
  which reach the owner's app database
  (`packages/ui/src/collaboration/SharedAppViewer.tsx:12-41`, `:236-246`).
- A shared app has no way to call any platform API. `gatewayFetch` and
  `proxyFetch` do not exist in the shared shim, and `proxyFetch` is GET-only
  to a fixed host list anyway
  (`packages/gateway/src/server/bridge-routes.ts:182-226`).
- Electron Desktop loads the same web shared-app page in a `WebContentsView`.
  Its network allowlist permits only the collaboration paths, and Electron
  attaches the device bearer at the network boundary
  (`desktop/src/main/embeds/web-contents-view.ts:25-57`).
- The capability declaration is a frozen `version: 1` object with no platform
  capabilities (`packages/contracts/src/collaboration-capabilities.ts:18-37`).
  The owner's gateway computes readiness from it
  (`packages/gateway/src/collaboration/collaborative-app-readiness.ts:187-195`),
  and the platform directory stores only `app_build_id` and `app_readiness_id`
  (`packages/platform/src/collaboration/database.ts:194-198`).
- 2689 has no per-share audience or role. Every current member, guests
  included, gets full use (2689 FR-004, FR-007).

**Platform routing.** The app-domain session middleware serves
`/api/auth/computers` and the integration paths on the platform rather than
proxying them to the VPS
(`packages/platform/src/session-routing-middleware.ts:494-527`,
`:923-927`). Those routes resolve a principal-only identity from a Clerk
browser session or a device sync JWT
(`packages/platform/src/computer-routes.ts:140-160`,
`packages/platform/src/session-routing-identity.ts:270-300`, `:398-417`).

#### What is missing (added by PR 5 unless noted)

1. **A platform-capability declaration (2689 contract).**
   - Add an optional `platformCapabilities: ["fleet_admin.v1"]` (an enum, at
     most 4 entries) to the collaborative app declaration in `matrix.json`.
     Builds without it keep today's behavior.
   - The owner's readiness check validates the field and binds it to the build
     digest.
   - The directory outbox projects it to a new platform column,
     `collaboration_directory.app_platform_capabilities TEXT[]`.
   - The share dialog states it in plain words: "This app can show and act on
     Matrix fleet data for teammates who have fleet access. Each person's own
     access decides what they see."
2. **Exact-build approval (this spec, PR 1).**
   - A `fleet_admin.v1` request is honored only when the share's current
     `app_build_id` is the live row in `fleet_admin_app_builds` for that owner
     and app, and the owner holds an active `owner` grant.
   - Any rebuild changes the digest, and access stops until an owner approves
     the new build (`app.approve_build`).
   - So no other member's app, and no unreviewed edit of this app, can drive
     the admin API through a staff viewer's session.
3. **Per-share audience (2689 directory).**
   - A share that carries `fleet_admin.v1` must target
     `MATRIX_INTERNAL_CLERK_ORG_ID`. The platform refuses it for any other org.
   - `GET /api/collaboration/shared-apps`
     (`packages/platform/src/collaboration/routes.ts:159-175`) lists such a
     share only to viewers with an active fleet grant and a non-guest
     membership.
   - This is a listing filter. The authorization is still item 5.
4. **A viewer-identity bridge call: `matrix:shared-app:platform-request`.**
   - The shared shim gains `MatrixOS.platform.request(capability, method, path, body?)`.
     The parent `SharedAppViewer` accepts a new message,
     `{ type: 'matrix:shared-app:platform-request', requestId, capability, method, path, body? }`.
   - The viewer checks four things:
     - the capability is declared for the target;
     - `method` and `path` match the capability's exact-path table in
       `packages/contracts/src/fleet-admin.ts` (the read routes, plus
       `POST /actions/prepare`);
     - the body is at most 4 KiB and matches the contract schema;
     - the viewer has at most 8 requests in flight.
   - It then fetches the platform path with the **viewer's own** credentials
     (`credentials: 'same-origin'`, cookie on web, device bearer on Electron).
     It adds `X-Matrix-App-Context: shared;<scopeId>;<launchId>` and
     `X-Matrix-Admin: 1`. The timeout is 10 s and redirects are errors.
   - `execute` is not in the app's path table. Only the shell's confirmation
     sheet (§4, item 8) sends it, after a user click in the shell.
   - Responses are returned already parsed with the contract schema. Errors
     come back as stable codes only.
5. **Platform app-context check (this spec, PR 1).** Every `/api/admin/fleet/*`
   route requires `X-Matrix-App-Context` and verifies it after authenticating
   the viewer:
   - **Shared context.**
     - `launchSessions.resolve(launchId, viewerId, scopeId)` must return an
       unexpired launch.
     - The share must still be active and admitted for the viewer, the same
       check as launch: `admitCollaborativeApp`,
       `packages/platform/src/collaboration/routes.ts:709`.
     - The launch's `buildId` must equal the live approved build for that
       share's owner and app.
     - The share's org must be the internal org.
     - An expired launch returns `expired`. The viewer relaunches through the
       existing idempotent launch path and retries once.
   - **Owner context** (Hamed opening his own copy):
     `owner;<appId>;<buildId>`. The actor must equal the build's owner and the
     build must be approved.
     - The owner's shell takes `buildId` from the owner gateway's readiness for
       that app.
     - `os-bridge.ts` gains the same `MatrixOS.platform.request`, routed by
       `AppViewer` through the same exact-path table and confirmation sheet.
   - **Then the fleet checks:** non-guest internal-org membership, a fleet
     grant, and the flag (§3). Role always comes from the viewer.
   - **What this does and doesn't protect.** The context header is not a
     secret: script running on the app origin could forge it. It confines
     which app UI may use a staff session for admin calls. It does not defend
     against a compromised shell. §8.4 step-up, the shell-rendered
     confirmation, the caps and PII logging are what bound a compromised
     origin.
6. **Session middleware passthrough (PR 1).** On the app domain,
   `/api/admin/fleet/*` goes to `next()` before VPS proxying, like
   `/api/auth/computers`. The route group resolves identity itself with
   `clerkPrincipalOnly: true` and `allowUnroutedClerkIdentity: true`, so staff
   without a computer can still be identified.
7. **Electron allowlist.**
   - `web-contents-view.ts` adds the exact `/api/admin/fleet` read paths and
     `POST /actions/prepare` for shared-app frames.
   - `POST /actions/:actionId/execute` is allowed only from the main frame
     (the shell's confirmation sheet), never from the app frame. The
     embed-request authorizer already distinguishes main-frame requests.
   - Electron attaches the device bearer, as it does for collaboration paths.

#### Where the source lives: install an app from a git repo (decided by Hamed, 2026-11-30)

The fleet-admin source lives in a private repo in the FinnaAI GitHub org,
proposed name **`FinnaAI/matrix-fleet-admin`**. Creating the repo is an
outward action that **Hamed approves** before PR 6. This is the first use of a
general path: install a React app into Matrix from a git repo. v1 builds only
what fleet-admin needs; §18 lists the generic importer as deferred.

**What exists to reuse**

- The gateway already creates a project by cloning a GitHub repo into
  `~/projects/<slug>`. It uses the owner's Matrix-managed GitHub SSH key with a
  locked-down git environment (`GIT_ALLOW_PROTOCOL=ssh`, no prompts, no global
  config), and refuses until GitHub SSH is verified
  (`packages/gateway/src/project-manager.ts:600-650`,
  `packages/gateway/src/workspace-routes.ts:439`).
- App manifests (`matrix.json`) are validated by `AppManifestSchema`, which
  already accepts the 2689 `collaboration` declaration
  (`packages/gateway/src/app-runtime/manifest-schema.ts:34-86`).
- Vite builds run through `BuildOrchestrator`
  (`packages/gateway/src/app-runtime/build-orchestrator.ts:45`).
  `installVerifiedApp` with its trust gate exists, but no HTTP route mounts it
  (`packages/gateway/src/app-runtime/install-flow.ts:1-18`,
  `packages/gateway/src/app-runtime/install-flow.ts:266`).

**Minimal repo contract (v1)**

- `matrix.json` at the repo root, passing `AppManifestSchema`, with:
  - `runtime: "vite"`;
  - `build.output: "dist"` and a `build.command`;
  - a `slug`;
  - the 2689 `collaboration` declaration, including
    `platformCapabilities: ["fleet_admin.v1"]`;
  - an icon file in the repo, referenced by a relative path.
- A Vite and React single-page app whose built `dist/index.html` uses relative
  asset paths and talks to Matrix only through `window.MatrixOS`.
  - No server runtime.
  - No network calls except bridge calls; the shared-app sandbox and CSP
    enforce this already.
- A `pnpm-lock.yaml`, installed with `--frozen-lockfile` and lifecycle scripts
  off, inside the build sandbox.
- No Next.js, no `runtime: "node"`, no monorepo layout in v1.

**Install and update flow (owner-only)**

1. **Clone once.** On his computer, Hamed creates a project from
   `FinnaAI/matrix-fleet-admin` with the existing project-from-GitHub flow.
   This uses his own GitHub access on that computer through the Matrix SSH
   key; the platform never holds a GitHub token for it.
2. **Install.** `matrix app install --project matrix-fleet-admin [--commit <sha>]`
   calls a new owner-only gateway route,
   `POST /api/apps/install-from-project`, with body `{ projectSlug, commit? }`
   validated by Zod and `bodyLimit` 4 KiB. The route:
   - resolves the project with `resolveWithinHome` and requires the commit to
     be one already in the local repo (no fetch inside the route);
   - exports that commit with `git archive <sha>`, so the install takes
     tracked files at a fixed commit, never the working tree, into a staging
     directory under `~/system/app-install-staging/` (TTL sweep, symlinks
     refused);
   - validates `matrix.json`, builds with `BuildOrchestrator`, and moves the
     result into `~/apps/<slug>/` with an atomic rename;
   - writes `~/apps/<slug>/.matrix-source.json` with
     `{ repo, commit, installedAt }`.
   - Only one install runs per slug, under the existing build lock.
3. **Readiness and share.** The 2689 readiness check binds the new `buildId`.
   The directory projection also carries `app_source_repo` and
   `app_source_commit` from `.matrix-source.json`. These are informational and
   come from the owner's computer; they are never authority.
4. **Approve, outside the app.** Every admin route refuses an unapproved
   build, including the panel's own Team screen. Approval therefore happens on
   a **platform-served page**, `https://app.matrix-os.com/fleet-admin/builds`,
   rendered by the platform the same way as its server-rendered auth pages
   (`packages/platform/src/auth-pages.ts`). The page is not part of any app,
   not served by any customer VPS, and does not depend on the old or new
   build.
   - It requires a Clerk browser session, non-guest internal-org membership,
     an `owner` grant, the panel flag and step-up.
   - It lists pending builds with repo, commit and `buildId`, and approves or
     revokes through the same `app.approve_build` and `app.revoke_build`
     action machinery (prepare, then execute, then audit), with the app
     context `{ kind: 'platform_page' }`.
   - Only this page may use that context, enforced by an exact route match.
   - Until approval, admin requests from the app return `forbidden` and the
     app shows "Waiting for build approval" with a link to the page.
   - Electron Desktop opens the link in the browser.
   - The operator bootstrap is for the very first build only; normal updates
     never need it.
5. **Update.** Hamed (or his agent) runs `git pull` in the project with his
   own access, then repeats steps 2 to 4. Manual approval of every build is
   decided (O2, Hamed, 2026-11-30).

**How the app gets the API contract without sharing code**

Recommended: **a generated, versioned JSON Schema file plus contract tests on
both sides.** Rejected alternatives: a published npm package needs a release
pipeline and an approval for each publish; hand-copied types drift.

- This repo generates `packages/contracts/generated/fleet-admin.v1.schema.json`
  from the Zod schemas with `z.toJSONSchema`. It covers every request,
  response, action payload, error code and the exact-path table for
  `fleet_admin.v1`.
- A contract test here fails when the committed file differs from the
  generated output, so every schema change is visible in review.
- A breaking change requires a new capability version (`fleet_admin.v2`), and
  both versions are served during migration.
- The app repo vendors that file, pinned to a matrix-os commit and its
  sha256, and generates its TypeScript types and runtime validators from it.
- App CI fails when the vendored file's sha256 differs from the pinned
  upstream file. matrix-os is public, so CI can read the file without
  credentials.
- The platform validates every request regardless, so drift fails closed with
  `invalid_request`.

**Availability.** Viewers load assets from Hamed's runtime, so the panel is
down when his computer is offline (2689 FR-012). Hamed confirmed his computer
is always on (O3, 2026-11-30); no sleep change is needed.

### 8.2 Auth matrix

Every `/api/admin/fleet/*` request needs three things: viewer authentication, a
valid app context (§8.1, item 5), and a non-guest internal-org membership plus
fleet grant.

| Caller | Credential | Reads | `operator` actions | Step-up actions |
|---|---|---|---|---|
| Staff viewer, shared app on Web Desktop or Web Canvas | Viewer's Clerk browser session (cookie), human-verified, plus shared app context | Yes (by role) | Yes, through the shell confirmation sheet | Yes, with a fresh Clerk reverification (§8.4) |
| Staff viewer, shared app on Electron Desktop | Viewer's device sync JWT (`clerk-device`), plus shared app context | Yes (by role) | Yes, through the shell confirmation sheet | No in v1: returns `step_up_required`, and the sheet offers "Continue in browser" (recorded platform limitation) |
| Hamed opening his own copy (owner context) | Hamed's own session plus owner app context | Yes (by Hamed's grant) | Yes | Yes (web) |
| Internal-org guest, or member without a grant | Their own session | 403 `not_staff`, and the share is not listed | No | No |
| Unapproved build, other member's app, or any other app | Any | 403 `forbidden` (app context refused) | No | No |
| Any call where the app owner's identity stands in for the viewer (owner's gateway, machine bearer, runtime token, `PLATFORM_SECRET`) | Not accepted on `/api/admin/fleet/*` | No | No | No |
| Owner on the platform build-approval page (`/fleet-admin/builds`) | Clerk browser session plus `platform_page` context (exact route match) | Pending and approved builds | No | `app.approve_build` and `app.revoke_build` only |
| Operator script | `PLATFORM_SECRET` bearer | Bootstrap routes only (§5.3) | No | No |

### 8.3 Other rules

**CSRF and origin.** A cookie-authenticated POST must carry
`Origin` equal to the app origin, `Content-Type: application/json`,
`X-Matrix-Admin: 1` and `X-Matrix-App-Context`. Only the viewer's shell sets
these headers; the sandboxed app frame (origin `null`) cannot make
credentialed same-origin requests itself. Device-JWT requests carry no cookie.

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
- The owner's runtime never sees fleet data. Admin responses go straight from
  the platform to the viewer's shell and into the app frame. They never pass
  through Hamed's gateway or the 2689 direct-session relay. The approved app
  keeps no owner-side tables, and a test in `FinnaAI/matrix-fleet-admin` fails if any
  `MatrixOS.db` or `writeData` write appears. Build approval plus PR review
  keeps fleet data out of Hamed's app database.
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
(`packages/platform/src/clerk-auth.ts:7-16` exposes no `fva` today). Step-up
is decided (Q3, Hamed, 2026-11-30). On the shared-app path, step-up is
started from the shell's confirmation sheet, never by the app.

## 9. Integration wiring

**Contracts.** `packages/contracts/src/fleet-admin.ts` holds the route
schemas, the action union, the panel schemas, `fleetPermissions`,
`deriveFleetState` and the exact-path table for the `fleet_admin.v1` capability. The platform, the shell, the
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

**2689 pieces** (§8.1, "What is missing"):

- Declaration field in `packages/contracts/src/collaboration-capabilities.ts`.
- Readiness validation in
  `packages/gateway/src/collaboration/collaborative-app-readiness.ts`.
- The directory outbox and the platform column
  `app_platform_capabilities`.
- The audience filter in `listCurrentMembershipAppsForActorPage`.
- `MatrixOS.platform.request` in `collaborativeAppBridgeBootstrap` and
  `os-bridge.ts`.
- `platform-request` handling plus the confirmation sheet in
  `SharedAppViewer` and `AppViewer`.
- The Electron embed allowlist.

**App-context verifier.** `createFleetAppContextVerifier({ launchSessions, admit, store, internalOrganizationId })`
is built at startup from the existing collaboration composition
(`packages/platform/src/collaboration/wiring.ts:90-102`). It is passed into
`createFleetAdminAuth`. When collaboration is not composed, admin routes return
503 `unavailable`.

**The app.** It lives in `FinnaAI/matrix-fleet-admin` (§8.1). In this repo:

- an owner-only gateway route, `POST /api/apps/install-from-project`, wired
  into `server.ts` with the existing `BuildOrchestrator` and build lock;
- a `matrix app install --project` CLI command;
- the staging-directory sweeper, started with the gateway and stopped on
  shutdown;
- the generated `fleet-admin.v1.schema.json` with its contract test.

Template sync never installs the app on customer homes.

## 10. Failure modes

| Failure | Behavior |
|---|---|
| hostd unreachable or slow | The sampler records a miss and continues. Overview marks the host stale after 3 minutes. Live panel returns `unavailable`. Lifecycle actions fail with `unavailable` and leave state unchanged, because the CAS was not taken or was rolled back by the substrate path. |
| Stripe, Clerk, PostHog or Hetzner timeout | Each call has a 10 s bound. Only that panel shows unavailable. Prepare that cannot verify a charge returns `unavailable`. |
| Crash after Stripe succeeded but before `succeeded` was written | Both money calls carry a durable marker, `metadata.matrix_admin_action_id`: refunds through `refunds.create`, and credits through `customers.createBalanceTransaction`. The reconciler runs every 60 s and takes `executing` rows whose `lease_until` has passed (`FOR UPDATE SKIP LOCKED`). (1) It first looks the action up by its marker. For a refund, it lists the charge's refunds (`refunds.list({ charge })`). For a credit, it reads the customer's balance transactions created at or after the action's `created_at` (`customers.listBalanceTransactions`, at most 5 pages of 100). A match means `succeeded`, with `external_ref` set. (2) With no match, if the action is younger than 23 h, it re-issues the same call with the same idempotency key. Stripe returns the original result if the first call landed. (3) With no match and an action 23 h or older, it never retries. The action becomes `failed` with `outcome_unknown`, an alert fires, and a billing human resolves it in Stripe. Neither path can create a second refund or credit. |
| Crash mid-lifecycle action | The reconciler reads the machine's current status and generation. A target state that was reached is recorded as `succeeded`. A state that cannot be decided is recorded as `failed` with `outcome_unknown` for a human to review. |
| Account deletion while an action is executing | Deletion's redaction step finds the `executing` row under the owner lock, throws `fleet_admin_action_pending` and retries later. The reconciler still has the charge id and customer it needs. New prepares and executes for that owner return `conflict` once a deletion job is scheduled. |
| Concurrent actions on one machine | Execute takes a per-machine advisory lock for the database claim. The existing CAS on `(status, generation)` refuses stale moves with `conflict`. |
| Double click or retry | Execute is idempotent on `(actor, idempotencyKey)` and returns the existing action. |
| Role revoked or membership lost between prepare and execute | Execute re-authorizes and returns 403. The action becomes `refused`, with an event. |
| Flag off mid-session | `/session` reports `features.panel = false`. Every route returns 403 `not_staff`, which deliberately does not reveal the feature. Executing actions still reconcile. |
| Sampler on two worker instances | The advisory lock means only one samples. |
| Hamed's computer offline or asleep | The shared viewer shows the existing "Owner computer offline" state (2689 FR-012). Admin data is not cached in the app. Fleet actions already executing still finish and reconcile on the platform. |
| New build not yet approved | Launch still works, but every admin request from the app returns `forbidden`. The app shows "Waiting for build approval" and links to the platform-served approval page (§8.1, install flow step 4), which works without any approved build. |
| Launch session expired (4 min TTL) | Admin requests return `expired`. The viewer relaunches through the idempotent launch path and retries once. A confirmation sheet left open past expiry fails `expired` at execute, and the action can be prepared again. |
| Share stopped, or viewer left the org | Launch admission fails, and so does every following admin request. Grants stay, but are unusable without a share and membership. |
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
  - Shared-app platform requests: at most 8 in flight per viewer frame.
  - Launch sessions keep their existing caps: 512 total, 8 per actor, 4 min
    TTL.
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
- This needs a platform deploy (admin routes and the 2689 platform-side
  pieces) and a host bundle (the shell bridge, `SharedAppViewer` and the
  gateway readiness change). The app itself does not ship in the bundle; it is
  installed onto Hamed's computer from `FinnaAI/matrix-fleet-admin` (§8.1),
  shared to the internal org, and its build is approved through the operator
  bootstrap the first time. hostd
  `/v1/metrics` ships with the next metal host update. The sampler tolerates
  404 from older hostd by recording capacity-only samples.

## 13. Acceptance checks

1. A non-staff signed-in user, an internal-org guest, or a member without a
   grant who calls any `/api/admin/fleet/*` route gets 403 `not_staff`. The
   shared panel is not in their launcher.
2. A staff viewer sees the overview with every active metal host. Host
   capacity numbers match `GET /v1/capacity` within one sample interval.
   Running and sleeping counts match a direct `user_machines` count.
3. The VM list filtered to `sleeping` returns only free metal VMs in
   `suspended`. A billing-suspended paid VM appears under `billing_suspended`.
4. **Panels by role.**
   - An operator sees the Clerk, PostHog and usage panels, and a Stripe
     panel request returns 403 `forbidden`.
   - A billing user also sees the Stripe panel.
   - With Stripe forced to time out, only the Stripe panel shows
     unavailable.
5. An operator wakes a sleeping metal VM. The confirmation is the
   shell-rendered sheet. The VM reaches `running`, and the audit log shows
   `prepared`, then `executing`, then `succeeded`, with actor, reason, target
   and shared app context.
6. Billing refunds part of a charge owned by the user, and Stripe shows one
   refund carrying `matrix_admin_action_id`.
   - Repeating execute with the same key creates no second refund.
   - A charge from another customer is refused at prepare.
   - An amount over $500, or over $1,000 in a rolling 24 h for that actor,
     returns `limit`.
7. Billing adds a month to an active subscriber. Stripe shows one negative
   balance transaction equal to the period price, and the subscription status
   is unchanged. For a lapsed paid owner, a 30-day override appears instead.
   For a free metal owner, the action is refused.
8. Hamed shares the app with the internal org, and an owner grants `viewer` to
   a member.
   - The member opens the shared app from **Shared with me** on their own
     Matrix.
   - Every admin request carries the member's identity, as the audit and
     access logs show. Hamed's identity never appears.
   - The member sees masked emails, no Stripe panel and no action buttons, and
     gets 403 from prepare.
9. Removing the member from the internal org revokes their access within 60 s
   with no grant change. Stopping the share ends launch and admin access for
   everyone.
10. **Build approval.**
    - Rebuilding the app (new digest) makes every admin request return
      `forbidden` until an owner approves the new build.
    - A different member's app that declares `fleet_admin.v1` is refused, and
      the platform does not list it to non-grant holders.
11. **The app cannot execute an action.**
    - The app's `platform.request` to `/actions/:id/execute` is refused by the
      viewer's shell (web) and by the Electron embed allowlist.
    - Execute is sent only from the shell confirmation sheet.
12. **Launch binding.**
    - An admin request with an expired launch returns `expired`, and the
      viewer relaunches and retries.
    - A launch id belonging to another actor returns `forbidden`.
13. **Install from repo.**
    - `matrix app install --project matrix-fleet-admin --commit <sha>` installs
      exactly that commit's tracked files.
    - Uncommitted working-tree edits do not appear in the build.
    - A failing build leaves the previously installed build serving.
    - The Builds sheet shows the repo and commit for the new `buildId`.
14. A fault injection that kills the platform between the Stripe call and the
    final write results in exactly one Stripe refund and a `succeeded` action
    after the reconciler runs.
15. The same journeys pass on Web Desktop, Web Canvas and Electron Desktop.
    Web Mobile and Native Mobile show "Open on desktop".
    On Electron, step-up actions show "Continue in browser".

## 14. Surface matrix

| Surface | UI | Behavior | State/recovery | Automated tests | Real evidence |
| --- | --- | --- | --- | --- | --- |
| Web Canvas | pass | pass | pass | pass | pass |
| Web Desktop | pass | pass | pass | pass | pass |
| Electron Desktop | pass | pass (step-up actions hand off to browser) | pass | pass | pass |
| Web Mobile | N/A | N/A | N/A | N/A | N/A |
| Native Mobile | N/A | N/A | N/A | N/A | N/A |

**Mobile N/A rationale.** This is an internal staff operations tool whose
destructive and money actions need a wide confirmation surface, and it has no
customer-facing capability. Hamed approved desktop-only for v1 (2026-11-30).
2689 does open shared apps on Web Mobile, so the platform-request bridge
refuses a `fleet_admin.v1` call there, and the app shows "Open on desktop".
Native Mobile shows the same "Open on desktop" state for the share. The API
stays surface-agnostic, so a later mobile client needs no platform change.

## 15. Suggested PR stack (GitHub native stack, shared ticket ENG-623)

| # | Layer | Ships | Tests | Est. lines |
|---|---|---|---|---|
| 1 | `feat(platform): fleet admin foundation` | Contracts (`fleet-admin.ts` with route schemas, action union, exact-path table, `fleetPermissions`), `fleet-admin` migration (grants, actions, append-only events trigger, app builds, detail views, samples), staff auth (viewer identity, non-guest internal-org membership, grant, flag), app-context verifier (shared launch and owner), `GET /session`, session-middleware passthrough, both operator bootstrap routes, account-deletion redaction, `fva` spike | Auth matrix per caller kind; guest refused; membership staleness; app-context: expired or foreign launch, unapproved build, owner-context actor mismatch; trigger refuses update/delete; deletion retries while an owner action is `executing` and blocks new actions; bootstrap only while empty; flag off returns 403 | ~2,300 |
| 2 | `feat(hostd): expose host and VM metrics` + sampler | hostd `GET /v1/metrics` with the bounded last-sample map, client `metrics()`, `fleet-metrics-sampler` with advisory lock, retention sweeper | hostd route auth, validation and bounds; sampler single-runner and miss recording against a fake hostd; sweeper batch delete | ~1,400 |
| 3 | `feat(platform): fleet admin read API` | `fleetStateSql` and `deriveFleetState`, overview, hosts, VM list with keyset and filters, VM detail, panel adapters (Clerk, Stripe read, PostHog, Hetzner metrics, hostd live) with timeouts and LRU, detail-view log, `GET /app-builds` | Fleet state parity between SQL and TS; pagination bounds; role-based masking; per-panel timeout isolation; generic errors | ~2,500 |
| 4 | `feat(platform): fleet admin actions` | Prepare and execute, the action union (including `app.approve_build` and `app.revoke_build`), the platform-served build approval page at `/fleet-admin/builds` (session-middleware passthrough, step-up, `platform_page` context), lifecycle actions through existing substrate and VPS services, refund, add month, ban, invites, grants, caps, rate limits, reconciler | CAS and idempotency; refund ownership and caps; Stripe idempotency replay after crash; `comp_override` on a `billing_suspended` owner queues a billing `resume` in the same transaction; lifecycle conflict; step-up gating; audit event per transition; approving a build revokes the previous one atomically; the approval page works while the app's build is unapproved, and the app context cannot approve builds | ~2,900 |
| 5 | `feat(collaboration): platform capabilities for shared apps` (the 2689 pieces) | Declaration `platformCapabilities` and readiness validation (gateway); directory projection and `app_platform_capabilities` column; internal-org-only share rule and grant-holder listing filter; `MatrixOS.platform.request` in the shared shim and `os-bridge.ts`; `platform-request` handling and the shell confirmation sheet in `SharedAppViewer` and `AppViewer`; Electron embed allowlist (execute main-frame only) | Declaration and readiness binding to build digest; listing filter (grant holder, non-holder, guest); bridge refuses undeclared capability, off-table path, oversize body, execute from app frame; credentials are the viewer's (web cookie, Electron bearer); Web Mobile refusal; react-doctor | ~2,600 |
| 6 | `feat(gateway): install Matrix apps from a project repo` | `POST /api/apps/install-from-project` (owner-only: commit export with `git archive`, manifest check, `BuildOrchestrator` build, atomic swap, `.matrix-source.json`), staging sweeper, `matrix app install --project` CLI, source repo and commit in the directory projection and Builds approval sheet, generated `fleet-admin.v1.schema.json` plus its contract test, `docs/dev/fleet-admin.md` (roles, bootstrap, install, build approval, flags, caps, reconciler) | Path and commit validation, working-tree changes ignored, symlink and traversal refusal, failed build leaves the previous app intact, concurrent install on one slug, staging TTL cleanup, schema snapshot test | ~2,000 |

**Outside this stack: the app repo.** Its first PR goes to
`FinnaAI/matrix-fleet-admin` (repo creation needs Hamed's approval), linked to
ENG-623 and this stack:

- the app: overview, VM list and detail, hosts, audit, team and builds,
  action forms;
- the vendored schema with its sha256 CI check;
- a test that the app makes no `MatrixOS.db` or `writeData` writes;
- react-doctor and Greptile.

**Outside this stack: public docs.** A separate PR in `FinnaAI/matrix-os-site`
under `content/docs/`, as the constitution requires (documentation-driven
development), linked to ENG-623. It documents the generic, public-safe parts:

- installing an app into Matrix from a git repo (the repo contract and the
  `matrix app install --project` flow);
- declaring `platformCapabilities` in a shared app's `matrix.json`;
- how a shared app's platform requests run with each viewer's own access.

It contains no fleet admin routes, roles, caps, operator bootstrap or other
private operator detail; those stay in `docs/dev/fleet-admin.md` and the
private runbook. It merges after layer 6 ships.

Live two-account evidence (owner and staff viewer) on Web Desktop, Web Canvas
and Electron Desktop is collected after layer 6 lands.

Layers 2 and 3 depend only on 1. Layer 5 depends on 1 (contracts and
app-context verifier). Layer 6 depends on 5. The app repo's first release
needs layers 1 to 6 deployed. The stack has six layers, each under 3,000
lines.

## 16. Risks

- **The shell origin is served by each staff member's own VPS.** Step-up
  (§8.4), the shell-rendered confirmation, caps, masked emails and PII-read
  logging bound what a compromised staff computer can do. Reads remain
  exposed to such a computer.
- **Owner availability.** The shared panel depends on Hamed's computer being
  online (2689 FR-012). Hamed confirmed his computer is always on.
- **A malicious or buggy app build.** Exact-digest approval by an owner, PR
  review in `FinnaAI/matrix-fleet-admin`, install from a fixed commit, the app's lack of access to execute, and the
  no-owner-db-writes test limit what an app build can do with a staff
  viewer's session.
- **2689 contract change.** Adding `platformCapabilities` is the first
  extension of the frozen v1 declaration. It is optional, so every existing
  build and readiness result keeps its behavior. PR 5 must keep the 2689
  qualification journeys green.
- **Clerk `fva` may not be available** with our token verification. The
  fallback is a platform re-auth page on the platform-owned auth shell that
  sets a 10-minute step-up claim.
- **PostHog distinct id.** PR 3 confirms that it equals the Clerk id for
  shell events.

## 17. Decisions (Hamed, 2026-11-30)

1. **Q1. Roles:** a platform `fleet_admin_grants` table gated by non-guest
   internal-org membership. Decided as recommended.
2. **Q2. Add a month:** a Stripe customer balance credit of one period's price
   for live subscribers, a 30-day comp override of the last paid plan for
   lapsed paid owners, and not offered to free metal owners. Decided as
   recommended.
3. **Q3. Step-up:** required for money, destroy, ban, grant and build-approval
   actions, with Clerk reverification at most 10 minutes old. In v1, Electron
   hands these off to the browser. Decided as recommended.
4. **Q4. Distribution:** an app Hamed owns on his Matrix computer, shared to
   the org through 2689. Decided by Hamed, overriding the first-party
   recommendation. §8.1 designs the viewer-identity path and the missing 2689
   pieces.
5. **Q5. Refund caps:** $500 per action and $1,000 per actor per rolling 24 h.
   Decided as recommended.
6. **Q6. Destroy:** soft only, using the existing soft delete and teardown.
   Decided as recommended.
7. **Q7. Ban and unban:** in v1, owner only, with step-up. Decided as
   recommended.
8. **Q8. PostHog key:** a new personal key restricted to `query:read` on
   project 127225 (`POSTHOG_FLEET_QUERY_KEY`). Decided as recommended.

9. **O1. Source:** a separate private repo in the FinnaAI org (proposed
   `FinnaAI/matrix-fleet-admin`), installed from git onto Hamed's computer. It
   is the first instance of installing React apps from a repo (§8.1). Decided
   by Hamed. Creating the repo needs his approval.
10. **O2. Build approval:** manual owner approval of every build digest.
    Decided as recommended.
11. **O3. Hamed's computer:** already always on, so no sleep change is needed.
    Decided by Hamed.
12. **Mobile:** desktop only in v1, with "Open on desktop" on Web Mobile and
    Native Mobile. Approved by Hamed.

### Still open

- Confirm the repo name `FinnaAI/matrix-fleet-admin` when approving its
  creation.

## 18. Deferred scope

These are not built in v1, and each needs its own spec and ticket:

- A **generic app importer**:
  - Next.js apps (static export or `runtime: "node"` with `serve`);
  - other UI frameworks;
  - monorepos and subdirectory apps;
  - repos from other hosts;
  - a desktop "Install from GitHub" UI.
- **Automatic updates** (webhooks, polling, or tracking a branch), and
  automatic build approval.
- Installing a repo app for **someone other than its owner**, and catalog or
  App Gallery listing.
- A **mobile fleet admin** client.
- Additional **platform capabilities** beyond `fleet_admin.v1`.
