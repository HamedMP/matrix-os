# 2712: Preview VPSes on bare-metal VMs

- Ticket: [ENG-629](https://linear.app/matrix-os/issue/ENG-629) (related: [ENG-520](https://linear.app/matrix-os/issue/ENG-520) free tier on metal, [ENG-615](https://linear.app/matrix-os/issue/ENG-615) preview disk)
- Builds on: [2691 runtime substrates](../2691-runtime-substrates-free-tier/spec.md), [093 preview environments](../093-preview-environments/), [docs/dev/preview-environments.md](../../docs/dev/preview-environments.md)
- Status: draft

Customer metal release updates now follow [spec 2797](../2797-metal-host-bundle-updates/spec.md). This spec records the original preview rollout.

## Goal

A `preview-vps` PR preview runs as a VM on a Matrix-operated metal host instead of
a new Hetzner server. The PR author sees no difference: the preview is still
`pr-<N>`, still opens at `https://app.matrix-os.com/vm/pr-<N>`, still runs the
PR's exact bundle after every push, and is still deleted when the PR closes.
Hetzner remains the fallback when metal has no room.

Why: each preview today is a `cx23` Hetzner server for up to 72 hours. The metal
host (one Scaleway EM-I620E, 576 GB RAM, 2 x 3.84 TB NVMe) runs three free users
and is almost entirely idle, so previews there cost nothing extra.

## Scope

In scope:

- `POST /vps/preview/provision` places a preview on metal when asked.
- Exact-version deploy (`POST /vps/deploy` with `handle` + `version`) reaches a
  metal preview.
- Fleet health and runtime version for metal previews.
- Bounded Preview AI and speech activation for metal previews.
- An operator-only relay so the workflow can run its bounded host checks on a VM
  that has no public IPv4.
- The `preview-vps` workflow defaults to metal and falls back to Hetzner.

Out of scope (stay on Hetzner, unchanged):

- Collaboration previews (`preview-collaboration` label) and
  `connect_share_preview`: their connect jobs rewrite `host.env` through a
  public-IPv4 route artifact and a dead-man systemd guard. Moving them is a
  follow-up once the relay below has proven itself.
- Private Previews (`matrix preview start`, spec 537): separate provisioning,
  registration hook and owner-eligibility path. Follow-up ticket.
- Collaboration preview pairs (`pair-*` handles).
- Golden-snapshot test provisioning (`testSnapshotId`): Hetzner-only by design.
- Spec 530 per-PR hostnames.

## Decisions

| Topic | Decision | Why |
|---|---|---|
| Substrate selection | New optional request field `substrate: "metal" \| "hetzner"` on `/vps/preview/provision`. API default `hetzner`, so an older workflow keeps today's behavior. The workflow sends `metal` only when the repository variable `PREVIEW_VPS_SUBSTRATE=metal` is set (unset means `hetzner`), and always `hetzner` when the PR has the `preview-hetzner`, `preview-collaboration`, `user-systemd-production-acceptance` or `scope-runtime-production-acceptance` label (both acceptance workflows reach the guest on its public IPv4, and fail fast with this fix if their preview is on metal). The variable is the switch the rollout flips (see Rollout): until the isolated-execution pin runs a workflow that knows metal, metal stays off. No dispatch input: the isolated-execution router re-dispatches to a pinned workflow that would reject an unknown input. | Platform ships first without behavior change; the workflow owns the default and its visible fallback. |
| Fallback | If metal answers `503` with `code: "metal_capacity"` or `code: "metal_unavailable"` for a preview that does not exist yet, the workflow retries once with `substrate: "hetzner"` and says so in the PR comment. No other error falls back. | Capacity is the only expected refusal; silently moving on other errors would hide bugs. |
| Stickiness | A preview keeps the substrate it was created on until teardown. A request naming the other substrate for an existing `pr-<N>` returns the existing machine (idempotent, as today) and the response carries its `substrate`. | No live migration. `teardown_preview` + rerun moves it. A failed Hetzner preview is retried on Hetzner; a failed metal preview is rebuilt on metal (previews hold no owner data, so one that ran may be rebuilt). |
| VM size | Boot 4 GiB, ceiling 12 GiB (virtio-mem, grows under memory pressure, never shrinks), 60 GiB thin disk. Sent to hostd as tier `paid`. | 4 GiB matches today's `cx23` preview, so a preview behaves like the Hetzner one. The free shape (2 GiB) is tuned for one idle user and would make preview failures look like product bugs while reviewers run builds, agent CLIs and Browser. 12 GiB covers `pnpm` builds. 60 GiB holds golden (~17 GB) + two unpacked releases (~5.1 GB each) + update headroom, which fixes ENG-615 for metal previews. Thin disk costs only used blocks. hostd tier `paid` needs no hostd change or host upgrade (its `free` tier pins 2 GiB / 40 GiB). |
| Capacity | At most `METAL_PREVIEW_MAX_ACTIVE` (default 8, range 0 to 32; 0 turns metal previews off) active metal previews across the platform, and a host takes a preview only if the reserve `METAL_PREVIEW_HEADROOM_RESERVE_MIB` (default 131072 = 128 GiB) is still left after the 12 GiB ceiling, checked twice: against hostd's free memory at placement, and, under the capacity advisory lock in the claim transaction, against the host's admission ceiling minus the committed ceilings of every active metal row on it (hostd reports physical free memory, which does not show ceilings of VMs not yet grown or still being created). An admitted preview is not moved to another host if hostd then refuses it; it answers `metal_capacity`. Any refusal answers `metal_capacity`. | hostd reserves each VM's ceiling. 8 x 12 GiB = 96 GiB worst case, and the reserve keeps room for free-tier growth, so previews can never crowd out free users. |
| Sleep | Metal previews never idle-sleep. | Reviewers open previews irregularly and expect them ready; the deploy, health and activation paths assume a running VM; at 4 GiB boot and the cap above, sleeping saves little. The sleeper already selects only the `primary` slot of free owners, so this is the existing behavior; this spec pins it with a test. |
| Exact-version deploy | The VM boots from the golden disk (fast clone, about a minute), registers, and then the workflow deploys the PR bundle through `/vps/deploy` exactly as on Hetzner. Platform reaches the VM through its substrate upstream (host ingress, verified TLS, handle Host) instead of `publicIPv4`. | Same update path and guest updater as Hetzner; only the transport changes. Booting the PR bundle directly would skip the golden fast path and add a full install. |
| Fleet deploys | Fleet-wide and channel deploys continue to skip every metal row. Only an explicit `handle` + `version` deploy to a `preview`-class metal row is sent. | Preserves the 2691 rule that free VMs install only the bundle they were created with. Today metal rows are skipped by accident ("no IP"); this makes it explicit. |
| Teardown | Unchanged API: `DELETE /vps/:machineId` already soft-deletes a metal row and queues its VM teardown in one transaction; the metal maintenance worker destroys the VM. PR close, `teardown_preview`, and the daily reaper (closed PR or older than 72 h) all use it. | No new teardown path to get wrong. |
| Free-tier isolation | Previews never touch invites, free entitlements or the free-owner count. `readFreeTierCapacity().running` additionally filters `provisioning_class = 'customer'`. A preview provision refuses an owner who holds a `free` entitlement (`409`), so a preview can never be billed or counted as free. | The free cap counts free owners; the preview owner is an operator account. The extra filters make that structural, not a convention. |
| Routing | Unchanged: `app.matrix-os.com/vm/pr-<N>` resolves the machine and calls `substrates.resolveUpstream`, which already handles metal. Preview access lists and terminal access proofs are substrate-independent. | Verified in the validation run; no routing code changes expected. |

## User journey

1. Author labels a same-repo PR `preview-vps`.
2. Workflow builds and registers the bundle (unchanged), then calls
   `/vps/preview/provision` with `substrate: "metal"`.
3. Platform places a 4 GiB VM on the metal host with the most headroom, writes
   the `user_machines` row (`substrate = metal`, `provisioning_class = preview`,
   `runtime_slot = handle = pr-<N>`, access list) before calling hostd, and
   answers `202 { machineId, status: "provisioning", substrate: "metal" }`.
4. The guest boots from golden and registers. The workflow waits on `/vps/fleet`
   (now probed through the ingress for metal rows).
5. Workflow deploys the PR version; platform triggers the guest updater through
   the ingress. The workflow then runs its bounded checks (active bundle version,
   15-minute gateway stability) through the operator relay.
6. Bounded Preview AI and speech activate through the same substrate channel.
7. The PR comment shows the URL and "on metal" (or "on Hetzner (metal full)").
8. Every push repeats 5 to 7. PR close deletes the VM.

## API changes

`POST /vps/preview/provision` (existing; platform bearer):

- Request adds `substrate?: "metal" | "hetzner"` (default `hetzner`).
  `substrate: "metal"` with `testSnapshotId` is rejected `400`.
- `202` response adds `substrate: "metal" | "hetzner"`.
- New refusals (body `{ error, code }`): `503 metal_capacity` (no host has room,
  or the preview cap is reached), `503 metal_unavailable` (metal not configured,
  no reachable host, or the golden bundle is not pinned), `409 invalid_state`
  (owner holds a free entitlement).

`POST /vps/deploy` (existing): unchanged contract. A targeted metal preview is
sent through the substrate channel; per-machine `error` values stay generic
(`unreachable`, `HTTP <status>`), never ingress details.

`GET /vps/fleet` (existing): each machine adds `substrate`. Metal `running`
rows are probed through the substrate channel; a probe never wakes a VM.

`POST /vps/preview/runtime/terminal-run` (new; platform bearer):

- Body (strict, 64 KiB `bodyLimit`): `{ handle, machineId, command: string[1..16],
  timeoutMs: 1000..60000 }`. Each command argument at most 4096 characters, as
  the guest terminal-run API already enforces.
- Allowed only for an active `preview`-class row whose `handle` and
  `runtime_slot` match `pr-<N>`, whose `machineId` matches, with
  `substrate = metal` and `status = running`. Anything else answers a generic
  `404`.
- Platform forwards the body to the VM's `/api/terminal/run` with the same
  handle-derived platform verification bearer the workflow uses on Hetzner
  today, through the substrate upstream, 75 s timeout, `redirect: "error"`.
- Returns the guest's status and JSON body, read with a 1 MiB cap; a larger or
  non-JSON answer becomes `502 { error: "Runtime unavailable" }`.

Rationale: the workflow already holds `PLATFORM_SECRET`, from which the runtime
bearer for any handle is derived, so the relay adds reachability, not authority.
Restricting it to metal preview rows keeps customer and free VMs out of reach.

## Security architecture

### Auth matrix

| Route | Caller | Auth | Scope check |
|---|---|---|---|
| `POST /vps/preview/provision` | Preview workflow | Platform bearer (`snapshot_operator` only with `testSnapshotId`, unchanged) | Owner must not hold a free entitlement; handle = slot = `pr-<N>` |
| `POST /vps/deploy` | Preview workflow, release tooling | Platform bearer | Metal rows only when `handle` targets a `preview`-class row |
| `GET /vps/fleet` | Workflow, operators | Platform bearer | None (operator view, unchanged) |
| `POST /vps/preview/runtime/terminal-run` | Preview workflow | Platform bearer | Active metal `preview` row, exact handle + machineId |
| `DELETE /vps/:machineId` | Workflow teardown, reaper | Platform bearer | Unchanged; add `bodyLimit` (mutating route, currently missing) |
| Platform -> hostd create/destroy | Platform | hostd API token over pinned CA (unchanged) | hostd validates shape |
| Platform -> VM via ingress | Platform | Ingress credential header + handle-derived platform bearer (unchanged) | Ingress routes by handle Host; only `preview`-class metal rows are probed or relayed to, so free VMs are never kept awake by fleet polling |
| Browser -> `/vm/pr-<N>` | Owner and allowlisted collaborators | Clerk session (unchanged) | `canClerkUserAccessMachine` |

### Input validation

- All request bodies parsed with strict Zod schemas at the route boundary;
  `substrate` is an enum; handles use `PreviewRuntimeSlotSchema`; `machineId`
  is a UUID; relay `command` is a bounded string array; `timeoutMs` bounded.
- The relay never takes a URL, path or host from input: the upstream comes from
  the platform row via `substrates.resolveUpstream`, and the path is fixed.
- Preview VM shape comes from a constant, never from the request.

### Error policy

- Clients get `{ error, code }` with fixed strings. No hostd codes, host names,
  addresses, ingress errors or Postgres errors reach the workflow; they are
  logged server-side with `machineId` and a coarse code.
- The relay returns the guest's own terminal-run JSON (exit code, bounded
  stdout/stderr) because that is its purpose; the workflow's scripts already
  print only sanitized fields.

### Credentials

- No new secrets. hostd token, ingress credential and `PLATFORM_SECRET` stay in
  Secret Manager / env. The relay derives the runtime bearer server-side and
  never returns it. The workflow masks every derived token (unchanged).

## Integration wiring

- `metal-runtime.ts` already builds one `MetalProvisioner` when metal is
  configured. `main.ts` passes it (optional) into `createCustomerVpsService`
  deps as `metalPreviews`; absent means metal requests answer
  `metal_unavailable`.
- `provisionPreview` branches on `substrate`: `hetzner` is today's path
  unchanged; `metal` calls a new `provisioner.provisionPreview(...)` that reuses
  placement, claim, create, record and failure handling with a `preview` shape,
  `provisioning_class = 'preview'`, the access list, the preview cap and the
  headroom reserve. The existing per-owner `previewProvisioningLimit` still
  counts previews on both substrates.
- An existing preview row is reconciled the same way on both substrates: access
  list updated in the claim transaction, existing machine returned.
- One substrate-aware host channel helper (extracted from
  `managed-feature-activation.ts`, reused, not copied) serves deploy, fleet
  probe, preview runtime activation, speech activation for a single preview,
  and the relay.
- Workflow: provision step chooses the substrate and handles fallback; deploy
  step branches on the fleet row's `substrate` for host checks (metal uses the
  relay; Hetzner keeps `--resolve` to `publicIPv4`); the route artifact is
  written only for Hetzner previews (its only consumer is the Hetzner-only share
  connect).

## Failure modes

| Failure | Behavior |
|---|---|
| No host has room / cap reached | `503 metal_capacity`, no row written; workflow falls back to Hetzner once. |
| Metal not configured, hosts unreachable, golden unpinned | `503 metal_unavailable`, no row; workflow falls back. |
| hostd create fails | Existing `failCreate`: row failed + teardown queued in one transaction; rerun rebuilds (attempt ceiling applies). |
| Guest never registers | Existing `reconcileStale` fails the row and queues teardown after the registration window; workflow wait times out and the rerun rebuilds. |
| Two workflow runs for one PR | Workflow concurrency group plus `lockUserMachineProvisioning` and `ON CONFLICT DO NOTHING` on the active unique scope: the second returns the first's machine. |
| Concurrent previews race the cap | The cap count and insert run in the claim transaction under a platform-wide advisory lock (`matrix:metal-preview:capacity`), so the cap cannot be exceeded. |
| Deploy cannot reach the VM | Per-machine `failed` with a generic error; workflow retries once (unchanged) and then fails with diagnostics through the relay. |
| Update runs out of disk | 60 GiB disk; guest updater reports `insufficient_disk_space` as today and the workflow surfaces it. |
| VM unexpectedly suspended | Deploy, probe and relay treat an ingress `runtime_asleep` answer as unreachable and never wake the VM; workflow fails visibly. |
| PR closed while provisioning | `DELETE` claims the row and queues teardown; a later `recordCreated` sees the row gone and queues the new VM's teardown (existing `provision_superseded`). |
| Platform restarts mid-provision | Row exists before hostd call; stale reconciliation handles it (existing). |
| Teardown fails | Queued deletion is durable and retried by the maintenance worker (existing); the reaper keeps failing visibly while any `pr-*` row survives. |

Timeouts: hostd capacity 5 s and create (existing constants); ingress requests 10 s
for probes and activation, 30 s for deploy trigger, 75 s for the relay. All use
`AbortSignal.timeout`.

## Resource management

- Memory: at most 8 metal previews x 12 GiB ceiling reserved; 128 GiB headroom
  reserve kept per host for free users.
- Disk: 60 GiB thin LV per preview, freed by hostd destroy on teardown. The
  placement pool checks (85% data / 80% metadata) apply unchanged.
- Lifetime: 72 h maximum through the daily reaper (unchanged), plus PR close.
- In-memory state: no new maps. The relay holds no state. The verified
  dispatcher LRU (32) and provision throttle map (10k) are existing and bounded.
- Third parties: none new. Hetzner is called only on fallback.

## Acceptance checks

Automated (TDD, written first; real producer/consumer boundaries per
`docs/dev/testing-effectiveness.md`):

1. `provisionPreview({ substrate: "metal" })` against the platform test DB and a
   fake hostd writes a `metal` + `preview` row with the access list before
   `createVm`, sends the preview shape, and is idempotent on rerun.
2. Cap and headroom refusals answer `metal_capacity` and write nothing; two
   concurrent requests at cap minus one admit exactly one.
3. A free-entitled owner is refused; `readFreeTierCapacity` ignores preview rows.
4. `deploy({ handle, version })` reaches a metal preview through the substrate
   channel; a fleet-wide deploy still skips metal rows (free VM untouched).
5. Fleet probe returns `runtimeVersion` for a running metal row without waking it.
6. Relay rejects non-preview, non-metal, mismatched `machineId`, oversized body
   and bad commands with generic errors; forwards the fixed path only.
7. `DELETE` of a metal preview queues exactly one VM teardown.
8. The sleeper never selects a `preview` row.
9. Workflow: shell tests for substrate choice, fallback-on-capacity only, and the
   metal branch of the host checks.

10. Parity with today's Hetzner previews, pinned by a provisioner test on the
    rendered user data: a metal preview boots with `MATRIX_PREVIEW_RUNTIME=true`
    (local test mode on, never treated as a customer computer) and with Claude
    Code and Codex in `MATRIX_DEVELOPER_TOOLS`; a free VM gets neither change.

Live (validation, see Rollout): a throwaway PR labelled `preview-vps` gets a
metal VM at `/vm/pr-<N>` running its bundle; a second push updates it; closing
the PR deletes the VM; the three free users' VMs are untouched (same VM ids and
uptime before and after). On that VM, confirm everything a Hetzner preview has:
`MATRIX_PREVIEW_RUNTIME=true` in the gateway environment, the terminal runtime
(a Zellij workspace opens and `/ws/terminal/tab` attaches from `/vm/pr-<N>`),
and `claude` and `codex` on the PATH.

## Rollout

1. Platform layer merges and deploys with no behavior change (API default
   `hetzner`).
2. Workflow layer merges with `PREVIEW_VPS_SUBSTRATE` unset, so every preview
   still goes to Hetzner. Pull-request events already run the merged workflow.
3. Advance the isolated-execution pin. With `MATRIX_CI_ISOLATED_EXECUTION=true`,
   manual dispatches from `main` and the daily reaper run the workflow at
   `MATRIX_CI_CONTROLLER_SHA`, not `main`. An older pin provisions on Hetzner
   and fails its public-IPv4 check on a metal preview. Move the pin to a
   reviewed `main` commit that contains the workflow layer, following the pin
   update procedure in `docs/dev/preview-environments.md`.
4. Verify on the new pin: one `gh workflow run preview-vps.yml -f pr=<N>` for a
   throwaway same-repo PR, and one reaper dispatch, both green.
5. Enable metal: Hamed approves, then an operator sets
   `PREVIEW_VPS_SUBSTRATE=metal`; new previews go to metal from the next run.
   Agents never change repository variables or the pin themselves; they
   prepare steps 3 and 4 and report the evidence.
6. Kill switch: unset the variable (or set `hetzner`). New previews go to
   Hetzner; existing metal previews keep running until PR close. Hetzner
   requests omit the `substrate` field, so the kill switch also works after the
   platform is rolled back past this spec (the old strict schema rejects the
   field). Never move the pin back to a commit without the workflow layer while
   metal previews exist.

Validation before production: platform change on a tagged platform preview
revision; one throwaway PR exercises provision, second-push deploy and teardown.
This needs the preview revision to reach the metal host with the hostd token;
the operator approves that separately because it creates one VM on the
production host. No production deploy, no production DB writes, no change to
existing free VMs.

## Delivery

GitHub native stack, shared ticket ENG-629:

1. `docs(specs)`: this spec.
2. `feat(platform)`: metal preview provisioning, capacity, free-tier isolation,
   substrate-aware host channel for deploy/fleet/activation, relay, `DELETE`
   body limit.
3. `ci(preview)`: workflow substrate selection, fallback, metal host checks,
   docs update in `docs/dev/preview-environments.md`.

Public docs (constitution: documentation-driven development): a separate PR in
`FinnaAI/matrix-os-site` updates `content/docs/developer/preview-vps.mdx` to say
that a Preview runs on a Matrix-operated metal VM by default, falls back to a
Hetzner server when metal is full, and that the `preview-hetzner` label forces
Hetzner. It ships with layer 3 and is linked from that PR and ENG-629.

## Operational rule: no ad-hoc hostd VMs on production hosts

Platform capacity accounting (the preview cap, the free-tier count, placement
headroom per host) only knows VMs that have a `user_machines` row. A VM created
directly through hostd on a production metal host still consumes memory and
thin-pool space but is invisible to those checks, so it can push placement past
the free-user reserve. On production hosts (today `metal-ams-1`), every VM must
be created through the platform. A hand-built VM is either deleted through hostd
or reconciled before the next metal preview is placed: the operator lists hostd
VMs, compares them with active metal rows, and destroys or records any extra.
Experiments use a non-production host. A follow-up may make the maintenance
worker flag hostd VMs with no platform row.

## Risks

- One metal host is a single point of failure for all metal previews. Mitigated
  by the Hetzner fallback for new previews; existing ones fail until the host
  returns or `teardown_preview` + rerun moves them.
- Previews share a host with real free users. Mitigated by the cap, the headroom
  reserve, no sleep interaction, and fleet deploys that never touch metal
  customer rows.
- A preview runs unmerged code on the same host as customers. VM isolation
  (Cloud Hypervisor, separate LV, private network) is the same boundary free
  users already rely on from each other; the preview gets no host credential.
- The relay is a remote-exec path. It is limited to preview metal rows, uses the
  same authority the workflow already has, and is bounded in size and time.
